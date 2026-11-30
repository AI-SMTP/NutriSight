"""사진 처리 단계 테스트가 함께 쓰는 런타임·추정기·엔진·DB 준비 도우미.

시드 DB(D=2026-12-05) 복사본을 쓴다. 기본 대상은 NS01의 D0 아침 발주(`ordered`,
`not_recorded`)이고, NS01의 시드 최신 판정은 D-1 `none`이다. 기다림은 모두 `TIMEOUT` 상한을
두고, 결과가 실제 시간 경과(sleep)에 기대지 않는다.
"""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from pathlib import Path
from typing import Any

from app.events.bus import Event
from app.intake.fake import DEFAULT_FRACTIONS
from app.intake.types import (
    EstimationRequest,
    EstimationResult,
    QualityIssue,
    SlotEstimate,
    SlotStatus,
)
from app.jobs.pipeline import PipelineDeps
from app.nutrition.fake import FakeNutritionEngine
from app.nutrition.types import (
    AlertLevel,
    AlertResult,
    AlertRules,
    DailyIntake,
    MealRecord,
    MealType,
    Nutrient,
    NutritionEngine,
    RecordStatus,
)
from app.services.generation import PatientLocks, RecommendationDeps
from app.services.meals import PHOTO_STATUS_CHANGED_EVENT, register_baseline, register_post_photo
from app.services.runtime import AppRuntime
from app.storage.db import connect
from app.storage.photos import new_photo_id
from app.storage.pipeline import insert_photo, set_order_photo
from app.storage.records import PhotoInsert
from tests.services.generation import FakeNow, ScriptedGenerator
from tests.storage.demo import DEMO

TIMEOUT = 5.0
PID = "NS01"
ORDER_ID = "NS01_2026-12-05_breakfast"
DINNER_ID = "NS01_2026-12-05_dinner"
PLAN_ID = "2026-12-05_breakfast_general"
SETUP_NOW = datetime(2026, 12, 5, 8, 0, 0)
APP_NOW = datetime(2026, 12, 5, 9, 0, 0)
ROSE_ALERT_ID = "alert_NS01_2026-12-05_000001"

Outcome = BaseException | Callable[[EstimationRequest], object]


# 추정 결과 -------------------------------------------------------------------


def success(request: EstimationRequest) -> EstimationResult:
    """칸 순서대로 `DEFAULT_FRACTIONS`를 쓰는 판단 가능 결과."""
    slots = tuple(
        SlotEstimate(
            slot_id=spec.slot_id,
            intake_fraction_est=DEFAULT_FRACTIONS[index % len(DEFAULT_FRACTIONS)],
            status=SlotStatus.ESTIMATED,
        )
        for index, spec in enumerate(request.slots)
    )
    return _result(request, slots, SlotStatus.ESTIMATED, (), "success")


def image_not_determinable(request: EstimationRequest) -> EstimationResult:
    """사진 전체 판단 불가(`blur`). 칸 목록은 비어 있다."""
    return _result(request, (), SlotStatus.NOT_DETERMINABLE, (QualityIssue.BLUR,), "blurry")


def bad_fraction(request: EstimationRequest) -> EstimationResult:
    """첫 칸 비율이 0.25인(0.1 단위가 아닌) 결과."""
    result = success(request)
    first = replace(result.slots[0], intake_fraction_est=0.25)
    return replace(result, slots=(first, *result.slots[1:]), raw_response="bad-fraction")


def _result(
    request: EstimationRequest,
    slots: tuple[SlotEstimate, ...],
    image_status: SlotStatus,
    image_issues: tuple[QualityIssue, ...],
    raw: str,
) -> EstimationResult:
    return EstimationResult(
        meal_order_id=request.meal_order_id,
        slots=slots,
        image_status=image_status,
        image_issues=image_issues,
        estimate_basis="vlm:fake",
        model_id="fake",
        latency_ms=0,
        raw_response=raw,
    )


class ScriptedEstimator:
    """호출을 기록하고, `gate`가 있으면 풀릴 때까지 기다린 뒤 정해진 결과를 내는 추정기.

    `outcomes`의 n번째 값을 n번째 호출에 쓴다(넘치면 마지막 값). 예외면 던지고, 함수면 요청으로
    결과를 만든다. 기본은 성공 결과다.
    """

    name = "fake"

    def __init__(
        self, outcomes: list[Outcome] | None = None, *, gate: asyncio.Event | None = None
    ) -> None:
        self._outcomes: list[Outcome] = outcomes or [success]
        self._gate = gate
        self.calls: list[EstimationRequest] = []
        self.entered = asyncio.Event()

    async def estimate(self, request: EstimationRequest) -> Any:
        self.calls.append(request)
        outcome = self._outcomes[min(len(self.calls), len(self._outcomes)) - 1]
        self.entered.set()
        if self._gate is not None:
            await self._gate.wait()
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome(request)


# 엔진 -----------------------------------------------------------------------


class LevelEngine(FakeNutritionEngine):
    """`evaluate_alert`가 정한 수준을 돌려주는 테스트용 엔진."""

    def __init__(self, level: AlertLevel = AlertLevel.NONE) -> None:
        self.level = level

    def evaluate_alert(
        self, history: tuple[DailyIntake, ...], rules: AlertRules, on: date
    ) -> AlertResult:
        base = super().evaluate_alert(history, rules, on)
        nutrients = () if self.level == AlertLevel.NONE else (Nutrient.ENERGY,)
        return replace(base, level=self.level, nutrients=nutrients)


class DailyIntakeFailingEngine(FakeNutritionEngine):
    """일별 섭취 계산에서 예외를 내는 엔진."""

    def daily_intake(self, on: date, meals: tuple[MealRecord, ...], target: Any) -> DailyIntake:
        raise RuntimeError("daily intake exploded")


class MealNutrientsFailingEngine(FakeNutritionEngine):
    """끼니 합계 계산에서 예외를 내는 엔진."""

    def meal_nutrients(self, slot_intakes: Any, plan_slots: Any) -> Any:
        raise RuntimeError("meal nutrients exploded")


# 런타임 ---------------------------------------------------------------------


@dataclass
class PipelineEnv:
    """테스트 하나의 런타임·의존성·발행 기록."""

    db: Path
    runtime: AppRuntime
    deps: PipelineDeps
    events: list[Event] = field(default_factory=list)

    def photo_states(self, photo_id: str) -> list[tuple[str, str | None, str | None]]:
        """그 사진의 `photo.status_changed` 이벤트 `(status, stage, outcome)`, 발행 순서."""
        return [
            (str(e.data["status"]), _opt(e.data["stage"]), _opt(e.data["outcome"]))
            for e in self.events
            if e.name == PHOTO_STATUS_CHANGED_EVENT and e.data["photo_id"] == photo_id
        ]

    async def drain(self) -> None:
        """남은 앱 소유 태스크가 끝나기를 기다린다."""
        pending = tuple(self.runtime.tasks.tasks)
        await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), TIMEOUT)

    async def close(self) -> None:
        await self.runtime.tasks.cancel_all()
        await asyncio.to_thread(self.runtime.writer.shutdown)


def _opt(value: object) -> str | None:
    return None if value is None else str(value)


class PipelineEnvs:
    """`PipelineEnv` 공장. fixture가 테스트 끝에 `close_all`로 모든 런타임을 정리한다."""

    def __init__(self, db: Path, var_dir: Path) -> None:
        self._db = db
        self._var_dir = var_dir
        self._envs: list[PipelineEnv] = []

    async def close_all(self) -> None:
        for env in self._envs:
            await env.close()

    def __call__(
        self,
        *,
        estimator: object | None = None,
        engine: NutritionEngine | None = None,
        generator: object | None = None,
        locks: PatientLocks | None = None,
        timeout_s: float = TIMEOUT,
        auto_retries: int = 1,
        retry_delay_s: float = 0.0,
        intake_log: Path | None = None,
    ) -> PipelineEnv:
        fake_now = FakeNow(APP_NOW)
        runtime = AppRuntime.create(self._db, now_fn=fake_now)
        runtime.clock.anchor(DEMO, DEMO)
        runtime.bus.bind_loop(asyncio.get_running_loop())
        rec_deps = RecommendationDeps(
            generator=generator if generator is not None else ScriptedGenerator(),  # type: ignore[arg-type]
            runtime=runtime,
            db_path=self._db,
            engine=FakeNutritionEngine(),
            locks=locks if locks is not None else PatientLocks(),
            timeout_s=TIMEOUT,
        )
        deps = PipelineDeps(
            runtime=runtime,
            db_path=self._db,
            photos_dir=self._var_dir / "photos",
            var_dir=self._var_dir,
            intake_log=intake_log or self._var_dir / "logs" / "intake.jsonl",
            estimator=estimator if estimator is not None else ScriptedEstimator(),  # type: ignore[arg-type]
            engine=engine if engine is not None else FakeNutritionEngine(),
            recommendation_deps=rec_deps,
            timeout_s=timeout_s,
            auto_retries=auto_retries,
            retry_delay_s=retry_delay_s,
        )
        write_photo_files(self._db, self._var_dir)
        env = PipelineEnv(db=self._db, runtime=runtime, deps=deps)
        real_publish = runtime.bus.publish

        def recording_publish(event: Event) -> None:
            env.events.append(event)
            real_publish(event)

        runtime.bus.publish = recording_publish  # type: ignore[method-assign]
        self._envs.append(env)
        return env


# DB 준비·조회 ------------------------------------------------------------------


def write_photo_files(db: Path, var_dir: Path) -> None:
    """DB의 사진 중 파일이 없는 것에 빈 자리표시 파일을 `var_dir` 기준 경로로 쓴다."""
    with connect(db) as conn:
        paths = [row[0] for row in conn.execute("SELECT file_path FROM photos").fetchall()]
    for file_path in paths:
        target = var_dir / file_path
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"placeholder")


def add_baseline(db: Path, now: datetime = SETUP_NOW) -> str:
    """D0 아침 계획에 기준 사진을 등록하고 그 ID를 돌려준다."""
    photo_id = new_photo_id()
    with connect(db) as conn:
        register_baseline(conn, DEMO, MealType.BREAKFAST, photo_id=photo_id, now=now)
    return photo_id


def add_post_photo(db: Path, *, baseline: bool = True) -> str:
    """(기준 사진을 먼저 등록하고) NS01 D0 아침 식후 사진을 등록해 그 ID를 돌려준다."""
    if baseline:
        add_baseline(db)
    photo_id = new_photo_id()
    with connect(db) as conn:
        register_post_photo(conn, DEMO, MealType.BREAKFAST, PID, photo_id=photo_id, now=SETUP_NOW)
    return photo_id


def add_queued_photo_without_baseline(db: Path) -> str:
    """기준 사진 없이 `queued`인 현재 식후 사진(교체 경합 상태)을 직접 만든다."""
    photo_id = new_photo_id()
    at = "2026-12-05T08:00:00.000000"
    with connect(db) as conn:
        insert_photo(
            conn,
            PhotoInsert(
                photo_id=photo_id,
                kind="post",
                meal_plan_id=PLAN_ID,
                meal_order_id=ORDER_ID,
                uploader_role="caregiver",
                file_path=f"photos/{photo_id}.jpg",
                status="queued",
                stage=None,
                outcome=None,
                error=None,
                uploaded_at=at,
                updated_at=at,
                data_source="upload",
            ),
        )
        set_order_photo(conn, ORDER_ID, post_photo_id=photo_id, record_status=RecordStatus.PENDING)
    return photo_id


def fetch_one(db: Path, sql: str, params: tuple[object, ...] = ()) -> sqlite3.Row:
    with connect(db) as conn:
        return conn.execute(sql, params).fetchone()


def fetch_all(db: Path, sql: str, params: tuple[object, ...] = ()) -> list[tuple[Any, ...]]:
    with connect(db) as conn:
        return [tuple(row) for row in conn.execute(sql, params).fetchall()]


def photo_state(db: Path, photo_id: str) -> tuple[str, str | None, str | None, str | None]:
    row = fetch_one(
        db, "SELECT status, stage, outcome, error FROM photos WHERE photo_id = ?", (photo_id,)
    )
    return (row["status"], row["stage"], row["outcome"], row["error"])


def order_record(db: Path, order_id: str = ORDER_ID) -> sqlite3.Row:
    return fetch_one(
        db,
        "SELECT record_status, energy_kcal_est, protein_g_est, incomplete "
        "FROM meal_orders WHERE meal_order_id = ?",
        (order_id,),
    )


def slot_intakes(db: Path, order_id: str = ORDER_ID) -> list[tuple[Any, ...]]:
    return fetch_all(
        db,
        "SELECT slot_id, intake_fraction_est, status, estimate_basis FROM slot_intakes "
        "WHERE meal_order_id = ? ORDER BY slot_id",
        (order_id,),
    )


def daily_intake_rows(db: Path, patient_id: str = PID) -> list[tuple[Any, ...]]:
    return fetch_all(
        db, "SELECT * FROM daily_intakes WHERE patient_id = ? ORDER BY date", (patient_id,)
    )


def alert_rows(db: Path, patient_id: str = PID) -> list[tuple[Any, ...]]:
    return fetch_all(
        db, "SELECT * FROM alerts WHERE patient_id = ? ORDER BY alert_id", (patient_id,)
    )


def card_rows(db: Path, patient_id: str = PID) -> list[tuple[Any, ...]]:
    return fetch_all(
        db,
        "SELECT recommendation_id, alert_id, status FROM recommendations WHERE patient_id = ?",
        (patient_id,),
    )


async def wait_set(event: asyncio.Event) -> None:
    await asyncio.wait_for(event.wait(), TIMEOUT)
