"""전량 기록·재시도·사진 목록 서비스 (스펙 3.2 사진 상태 전이, 3.3 서비스 규칙).

`meals.py`와 같은 계층 규칙을 따른다: 열린 연결을 받는 동기 함수이고, 쓰기 함수는 커밋·발행하지
않고 `WriteResult`로 결과와 이벤트를 돌려준다. 대기열 등록·상승 훅 띄우기는 3.3a 쓰기 흐름 몫이다.
시연일 검사는 쓰기에만 적용하고 조회는 모든 날짜를 허용한다.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import date, datetime

from app.intake.types import SlotStatus
from app.nutrition.types import (
    MealType,
    NutritionEngine,
    RecordStatus,
    SlotIntake,
    SlotNutrition,
)
from app.services.meal_outcome import MealOutcome, apply_meal_outcome
from app.services.meals import (
    MealOrderNotFoundError,
    MealWriteConflictError,
    PhotoNotFoundError,
    check_order_writable,
    photo_status_event,
    requeue_photo,
    require_demo_day,
    require_meal_plan,
)
from app.services.unit_of_work import WriteResult
from app.storage import pipeline
from app.storage.queries import list_plan_slots
from app.storage.records import MealPlanSlot, OrderStateRow, PhotoStatusRow, SlotIntakeRow
from app.storage.seed_models import StaffZeroReason

__all__ = [
    "STAFF_ESTIMATE_BASIS",
    "PhotoRetried",
    "StaffZeroReason",
    "StaffZeroRecorded",
    "list_photos",
    "record_staff_zero",
    "retry_photo",
]

STAFF_ESTIMATE_BASIS = "staff"


@dataclass(frozen=True)
class StaffZeroRecorded:
    """전량 기록 결과. `outcome.rose`가 참이면 커밋 뒤 상승 훅을 띄운다(3.3a)."""

    meal_order_id: str
    record_status: RecordStatus
    staff_zero_reason: StaffZeroReason
    outcome: MealOutcome


@dataclass(frozen=True)
class PhotoRetried:
    """재시도 결과. 커밋 뒤 `photo_id`를 대기열에 넣는다."""

    photo_id: str
    status: str


# 전량 기록 -----------------------------------------------------------------


def record_staff_zero(
    conn: sqlite3.Connection,
    meal_order_id: str,
    *,
    reason: StaffZeroReason,
    engine: NutritionEngine,
    now: datetime,
) -> WriteResult[StaffZeroRecorded]:
    """배식 칸마다 섭취 0 행을 넣고 끼니를 `recorded`로 기록한 뒤 `apply_meal_outcome`을 돈다.

    발주 없음은 404, 시연일 아님·쓰기 불가 상태는 409 예외다. 재촬영 필요(`not_determinable`)
    상태에서 기록하면 현재 식후 사진 연결을 끊는다(사진 행은 그대로). 사진 이벤트는 만들지 않는다.
    """
    order = pipeline.get_order_state(conn, meal_order_id)
    if order is None:
        raise MealOrderNotFoundError(f"발주가 없다: {meal_order_id}")
    require_demo_day(conn, order.on)
    check_order_writable(order.order_status, order.record_status)

    served = tuple(slot for slot in list_plan_slots(conn, order.meal_plan_id) if slot.served_g > 0)
    rows = tuple(_staff_zero_row(slot) for slot in served)
    pipeline.replace_slot_intakes(conn, meal_order_id, rows)
    totals = engine.meal_nutrients(
        tuple(SlotIntake(r.slot_id, r.intake_fraction_est, r.status) for r in rows),
        tuple(SlotNutrition(s.slot_id, s.energy_kcal, s.protein_g) for s in served),
    )
    pipeline.set_order_record(
        conn,
        meal_order_id,
        record_status=RecordStatus.RECORDED,
        energy_kcal_est=totals.energy_kcal_est,
        protein_g_est=totals.protein_g_est,
        incomplete=totals.incomplete,
        staff_zero_reason=reason,
    )
    if order.record_status == RecordStatus.NOT_DETERMINABLE:
        pipeline.detach_order_photo(conn, meal_order_id)

    applied = apply_meal_outcome(conn, meal_order_id, engine=engine, now=now)
    value = StaffZeroRecorded(meal_order_id, RecordStatus.RECORDED, reason, applied.value)
    return WriteResult(value, applied.events)


def _staff_zero_row(slot: MealPlanSlot) -> SlotIntakeRow:
    return SlotIntakeRow(
        slot_id=slot.slot_id,
        intake_fraction_est=0.0,
        status=SlotStatus.ESTIMATED,
        quality_issues=(),
        estimate_basis=STAFF_ESTIMATE_BASIS,
    )


# 재시도 --------------------------------------------------------------------


def retry_photo(
    conn: sqlite3.Connection, photo_id: str, *, now: datetime
) -> WriteResult[PhotoRetried]:
    """`failed` 현재 식후 사진을 `queued`로 되돌리고 발주를 `pending`으로 둔다.

    사진 없음은 404, 기준 사진·현재 식후 사진 아님·`failed` 아님·시연일 아님은 409 예외다.
    """
    photo = pipeline.get_photo(conn, photo_id)
    if photo is None:
        raise PhotoNotFoundError(f"사진이 없다: {photo_id}")
    order = _current_order(conn, photo_id, photo.meal_order_id)
    if photo.status != "failed":
        raise MealWriteConflictError(f"failed 사진만 재시도할 수 있다: {photo.status}")
    require_demo_day(conn, order.on)

    queued = requeue_photo(conn, photo_id, photo.status, photo.updated_at, now)
    pipeline.set_order_photo(
        conn, order.meal_order_id, post_photo_id=photo_id, record_status=RecordStatus.PENDING
    )
    event = photo_status_event(queued, patient_id=order.patient_id, at=queued.updated_at)
    return WriteResult(PhotoRetried(photo_id, queued.status), (event,))


def _current_order(
    conn: sqlite3.Connection, photo_id: str, meal_order_id: str | None
) -> OrderStateRow:
    """사진이 현재 식후 사진으로 연결된 발주. 기준 사진이거나 현재 사진이 아니면 409."""
    order = None if meal_order_id is None else pipeline.get_order_state(conn, meal_order_id)
    if order is None or order.post_photo_id != photo_id:
        raise MealWriteConflictError(f"현재 식후 사진이 아니다: {photo_id}")
    return order


# 사진 목록 -----------------------------------------------------------------


def list_photos(conn: sqlite3.Connection, on: date, meal: MealType) -> tuple[PhotoStatusRow, ...]:
    """그 끼니 계획의 현재 식후 사진, `patient_id` 순. 계획이 없으면 `MealPlanNotFoundError`."""
    plan = require_meal_plan(conn, on, meal)
    return pipeline.list_current_post_photos(conn, plan.meal_plan_id)
