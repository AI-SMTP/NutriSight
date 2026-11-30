"""사진 처리 단계의 쓰기 함수 (스펙 3.6 claim·기록 반영·실패 처리·추천 단계 종료).

모두 열린 쓰기 연결을 받는 동기 함수이고 커밋·발행하지 않고 `WriteResult`를 돌려준다(쓰기 실행기
몫). claim 뒤 모든 쓰기는 작업 토큰(`photos.updated_at`) 조건이다. 토큰이 맞지 않으면(기준 사진
교체로 다시 `queued`가 됐거나 다른 워커가 잡음) 아무것도 쓰지 않고 `WriteResult(None)`을 돌려준다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime

from app.events.bus import Event
from app.intake.types import EstimationResult, SlotSpec, SlotStatus
from app.nutrition.types import (
    AlertLevel,
    NutritionEngine,
    RecordStatus,
    SlotIntake,
    SlotNutrition,
)
from app.services.clock import next_timestamp
from app.services.meal_outcome import MealOutcome, apply_meal_outcome
from app.services.meals import photo_status_event
from app.services.unit_of_work import WriteResult
from app.storage import pipeline
from app.storage.queries import list_plan_slots
from app.storage.records import SlotIntakeRow

STAGE_INTAKE = "intake"
STAGE_NUTRITION = "nutrition"
STAGE_ALERT = "alert"
STAGE_RECOMMENDATION = "recommendation"
OUTCOME_NO_CHANGE = "no_change"
OUTCOME_ALERT_CHANGED = "alert_changed"
OUTCOME_WARNING_RAISED = "warning_raised"
MAX_ERROR_CHARS = 300
_ANALYZING = "analyzing"


class StageError(Exception):
    """기록 반영 트랜잭션 안의 단계 오류. 트랜잭션은 롤백되고 실패 처리로 간다."""

    def __init__(self, stage: str, reason: str) -> None:
        super().__init__(f"{stage}: {reason}")
        self.stage = stage
        self.reason = reason


class OutcomeError(Exception):
    """실패 처리 쓰기 안의 `apply_meal_outcome` 예외. 호출자는 그것 없이 상태만 다시 쓴다."""


@dataclass(frozen=True)
class JobContext:
    """claim이 돌려주는 작업 맥락. 사진 경로는 `VAR_DIR` 기준 상대 경로다."""

    photo_id: str
    meal_order_id: str
    meal_plan_id: str
    patient_id: str
    day: date
    post_file_path: str
    baseline_file_path: str
    slots: tuple[SlotSpec, ...]  # 배식 칸(`served_g > 0`)만, `slot_id` 순


@dataclass(frozen=True)
class Claimed:
    """claim 결과: 작업 맥락과 첫 작업 토큰."""

    context: JobContext
    token: str


@dataclass(frozen=True)
class Recorded:
    """기록 반영 결과. `photo_status`는 `not_determinable`·`done`·`analyzing`(추천 대기)."""

    token: str
    photo_status: str
    outcome: MealOutcome


@dataclass(frozen=True)
class Failed:
    """실패 처리 결과. 끼니 기록 반영 없이 상태만 썼으면 `outcome`은 None."""

    outcome: MealOutcome | None


# 공통 -----------------------------------------------------------------------


def _transition(
    conn: sqlite3.Connection,
    photo_id: str,
    *,
    expected_status: str,
    token: str,
    status: str,
    stage: str | None,
    outcome: str | None = None,
    error: str | None = None,
    patient_id: str,
    now: datetime,
) -> tuple[str, Event] | None:
    """토큰 조건으로 사진 상태를 바꾸고 새 토큰과 `photo.status_changed`를 돌려준다.

    조건이 맞지 않으면 None.
    """
    _, new_token = next_timestamp(now, token)
    changed = pipeline.update_photo_status(
        conn,
        photo_id,
        expected_status=expected_status,
        expected_updated_at=token,
        status=status,
        stage=stage,
        outcome=outcome,
        error=error,
        updated_at=new_token,
    )
    photo = pipeline.get_photo(conn, photo_id) if changed else None
    if photo is None:
        return None
    return new_token, photo_status_event(photo, patient_id=patient_id, at=new_token)


def _token_matches(conn: sqlite3.Connection, photo_id: str, token: str) -> bool:
    photo = pipeline.get_photo(conn, photo_id)
    return photo is not None and photo.status == _ANALYZING and photo.updated_at == token


def _require(changed: tuple[str, Event] | None, photo_id: str) -> tuple[str, Event]:
    if changed is None:
        # 같은 트랜잭션 안에서 토큰을 먼저 확인했으므로 일어나지 않는다.
        raise RuntimeError(f"사진 상태를 바꾸지 못했다: {photo_id}")
    return changed


@contextmanager
def _stage(stage: str) -> Iterator[None]:
    """블록 안 예외를 단계 이름을 붙인 `StageError`로 바꾼다."""
    try:
        yield
    except Exception as err:
        raise StageError(stage, f"{type(err).__name__}: {err}") from err


# claim ----------------------------------------------------------------------


def claim_photo(
    conn: sqlite3.Connection, photo_id: str, *, now: datetime
) -> WriteResult[Claimed | None]:
    """현재 식후 사진이고 `queued`일 때만 `analyzing`(`intake`)으로 바꾸고 맥락을 돌려준다.

    기준 사진이 없으면 `waiting_baseline`으로 바꾸고 None. 조건에 맞지 않으면 아무것도 하지 않는다.
    """
    photo = pipeline.get_photo(conn, photo_id)
    if photo is None or photo.kind != "post" or photo.status != "queued":
        return WriteResult(None)
    order = (
        None if photo.meal_order_id is None else pipeline.get_order_state(conn, photo.meal_order_id)
    )
    if order is None or order.post_photo_id != photo_id:
        return WriteResult(None)

    baseline_id = pipeline.get_plan_baseline_photo_id(conn, photo.meal_plan_id)
    baseline = None if baseline_id is None else pipeline.get_photo(conn, baseline_id)
    status, stage = ("waiting_baseline", None) if baseline is None else (_ANALYZING, STAGE_INTAKE)
    token, event = _require(
        _transition(
            conn,
            photo_id,
            expected_status="queued",
            token=photo.updated_at,
            status=status,
            stage=stage,
            patient_id=order.patient_id,
            now=now,
        ),
        photo_id,
    )
    if baseline is None:
        return WriteResult(None, (event,))

    context = JobContext(
        photo_id=photo_id,
        meal_order_id=order.meal_order_id,
        meal_plan_id=photo.meal_plan_id,
        patient_id=order.patient_id,
        day=order.on,
        post_file_path=photo.file_path,
        baseline_file_path=baseline.file_path,
        slots=_served_slot_specs(conn, photo.meal_plan_id),
    )
    return WriteResult(Claimed(context, token), (event,))


def _served_slot_specs(conn: sqlite3.Connection, meal_plan_id: str) -> tuple[SlotSpec, ...]:
    """배식 칸(`served_g > 0`)의 `SlotSpec`, `slot_id` 순."""
    return tuple(
        SlotSpec(slot.slot_id, slot.menu_name or "", slot.served_g, slot.position)
        for slot in list_plan_slots(conn, meal_plan_id)
        if slot.served_g > 0
    )


# 기록 반영 -------------------------------------------------------------------


def record_estimate(
    conn: sqlite3.Connection,
    claimed: Claimed,
    result: EstimationResult,
    *,
    engine: NutritionEngine,
    now: datetime,
) -> WriteResult[Recorded | None]:
    """검증된 추정 결과를 칸별 섭취·끼니 합계·기록 상태에 반영하고 `apply_meal_outcome`을 돈다.

    단계 오류는 `StageError`(`nutrition`·`alert`)로 올려 트랜잭션을 롤백한다.
    """
    ctx = claimed.context
    if not _token_matches(conn, ctx.photo_id, claimed.token):
        return WriteResult(None)

    determinable = result.image_status is not SlotStatus.NOT_DETERMINABLE
    with _stage(STAGE_NUTRITION):
        if determinable:
            _write_estimate(conn, ctx, result, engine)
        else:
            _write_not_determinable(conn, ctx)
    with _stage(STAGE_ALERT):
        applied = apply_meal_outcome(conn, ctx.meal_order_id, engine=engine, now=now)

    meal = applied.value
    if not determinable:
        status, stage, outcome = "not_determinable", STAGE_INTAKE, None
    elif meal.rose:
        status, stage, outcome = _ANALYZING, STAGE_RECOMMENDATION, None
    else:
        changed = meal.level != (meal.previous_level or AlertLevel.NONE)
        status, stage = "done", STAGE_ALERT
        outcome = OUTCOME_ALERT_CHANGED if changed else OUTCOME_NO_CHANGE
    token, event = _require(
        _transition(
            conn,
            ctx.photo_id,
            expected_status=_ANALYZING,
            token=claimed.token,
            status=status,
            stage=stage,
            outcome=outcome,
            patient_id=ctx.patient_id,
            now=now,
        ),
        ctx.photo_id,
    )
    return WriteResult(Recorded(token, status, meal), (*applied.events, event))


def _write_estimate(
    conn: sqlite3.Connection, ctx: JobContext, result: EstimationResult, engine: NutritionEngine
) -> None:
    rows = tuple(
        SlotIntakeRow(
            slot_id=slot.slot_id,
            intake_fraction_est=slot.intake_fraction_est,
            status=slot.status,
            quality_issues=tuple(slot.quality_issues),
            estimate_basis=result.estimate_basis,
        )
        for slot in result.slots
    )
    pipeline.replace_slot_intakes(conn, ctx.meal_order_id, rows)
    served_ids = {spec.slot_id for spec in ctx.slots}
    plan_slots = tuple(
        SlotNutrition(slot.slot_id, slot.energy_kcal, slot.protein_g)
        for slot in list_plan_slots(conn, ctx.meal_plan_id)
        if slot.slot_id in served_ids
    )
    totals = engine.meal_nutrients(
        tuple(SlotIntake(r.slot_id, r.intake_fraction_est, r.status) for r in rows), plan_slots
    )
    pipeline.set_order_record(
        conn,
        ctx.meal_order_id,
        record_status=RecordStatus.RECORDED,
        energy_kcal_est=totals.energy_kcal_est,
        protein_g_est=totals.protein_g_est,
        incomplete=totals.incomplete,
        staff_zero_reason=None,
    )


def _write_not_determinable(conn: sqlite3.Connection, ctx: JobContext) -> None:
    pipeline.replace_slot_intakes(conn, ctx.meal_order_id, ())
    pipeline.set_order_record(
        conn,
        ctx.meal_order_id,
        record_status=RecordStatus.NOT_DETERMINABLE,
        energy_kcal_est=None,
        protein_g_est=None,
        incomplete=False,
        staff_zero_reason=None,
    )


# 실패 처리 -------------------------------------------------------------------


def record_failure(
    conn: sqlite3.Connection,
    claimed: Claimed,
    *,
    stage: str,
    reason: str,
    engine: NutritionEngine,
    now: datetime,
    with_outcome: bool,
) -> WriteResult[Failed | None]:
    """사진 `failed`(`error = "<stage>: <사유>"`, 300자), 기록 `failed`를 토큰 조건으로 쓴다.

    `with_outcome`이면 같은 트랜잭션에서 `apply_meal_outcome`을 돌고, 그것이 예외면
    `OutcomeError`로 올린다(트랜잭션 롤백).
    """
    ctx = claimed.context
    changed = _transition(
        conn,
        ctx.photo_id,
        expected_status=_ANALYZING,
        token=claimed.token,
        status="failed",
        stage=stage,
        error=f"{stage}: {reason}"[:MAX_ERROR_CHARS],
        patient_id=ctx.patient_id,
        now=now,
    )
    if changed is None:
        return WriteResult(None)
    _, event = changed
    pipeline.set_order_record_status(conn, ctx.meal_order_id, RecordStatus.FAILED)
    if not with_outcome:
        return WriteResult(Failed(None), (event,))
    try:
        applied = apply_meal_outcome(conn, ctx.meal_order_id, engine=engine, now=now)
    except Exception as err:
        raise OutcomeError(f"{type(err).__name__}: {err}") from err
    return WriteResult(Failed(applied.value), (*applied.events, event))


# 추천 단계 종료 ----------------------------------------------------------------


def finish_recommendation(
    conn: sqlite3.Connection, ctx: JobContext, token: str, *, now: datetime
) -> WriteResult[str | None]:
    """추천 대기 사진을 `done`(`recommendation`, `warning_raised`)으로 바꾼다. 새 토큰 또는 None."""
    changed = _transition(
        conn,
        ctx.photo_id,
        expected_status=_ANALYZING,
        token=token,
        status="done",
        stage=STAGE_RECOMMENDATION,
        outcome=OUTCOME_WARNING_RAISED,
        patient_id=ctx.patient_id,
        now=now,
    )
    if changed is None:
        return WriteResult(None)
    new_token, event = changed
    return WriteResult(new_token, (event,))
