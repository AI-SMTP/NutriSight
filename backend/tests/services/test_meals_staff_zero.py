"""전량 기록 `record_staff_zero` 테스트 (스펙 3.3 전량 기록, 3.5, 3.8).

시드 DB(D=2026-12-05) 복사본을 쓴다. D0 발주는 모두 `ordered`·`not_recorded`이고 NS01 점심만
`npo`다. 과거 날짜(D-7=2026-11-28) 발주는 기록돼 있다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import datetime
from pathlib import Path

import pytest

from app.nutrition.fake import FakeNutritionEngine
from app.nutrition.types import RecordStatus
from app.services.meal_actions import StaffZeroRecorded, record_staff_zero
from app.services.meal_outcome import ALERT_CHANGED_EVENT, INTAKE_UPDATED_EVENT, MealOutcome
from app.services.meals import (
    PHOTO_STATUS_CHANGED_EVENT,
    MealOrderNotFoundError,
    MealWriteConflictError,
)
from app.storage.db import connect
from app.storage.photos import new_photo_id
from app.storage.pipeline import get_photo, insert_photo, set_order_photo
from app.storage.queries import list_daily_intakes
from app.storage.records import PhotoInsert
from tests.storage.demo import DEMO

PLAN_ID = "2026-12-05_breakfast_general"
ORDER_NS01 = "NS01_2026-12-05_breakfast"
NOW = datetime(2026, 12, 5, 8, 30, 0, 0)
LATER = "2026-12-05T09:00:00.000000"


@pytest.fixture
def conn(service_db: Path) -> Iterator[sqlite3.Connection]:
    with connect(service_db) as connection:
        yield connection


def _order(conn: sqlite3.Connection, order_id: str) -> sqlite3.Row:
    return conn.execute(
        "SELECT record_status, post_photo_id, staff_zero_reason, energy_kcal_est, "
        "protein_g_est, incomplete FROM meal_orders WHERE meal_order_id = ?",
        (order_id,),
    ).fetchone()


def _slot_intakes(conn: sqlite3.Connection, order_id: str) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT slot_id, intake_fraction_est, status, quality_issues, estimate_basis "
        "FROM slot_intakes WHERE meal_order_id = ? ORDER BY slot_id",
        (order_id,),
    ).fetchall()


def _served_slot_ids(conn: sqlite3.Connection, plan_id: str) -> list[str]:
    rows = conn.execute(
        "SELECT slot_id FROM meal_plan_slots WHERE meal_plan_id = ? AND served_g > 0 "
        "ORDER BY slot_id",
        (plan_id,),
    ).fetchall()
    return [r[0] for r in rows]


def _attach_unknown_post(conn: sqlite3.Connection, order_id: str) -> str:
    """D0 아침 발주에 `not_determinable` 현재 식후 사진을 붙인다(재촬영 필요 상태)."""
    photo_id = new_photo_id()
    insert_photo(
        conn,
        PhotoInsert(
            photo_id=photo_id,
            kind="post",
            meal_plan_id=PLAN_ID,
            meal_order_id=order_id,
            uploader_role="caregiver",
            file_path=f"photos/{photo_id}.jpg",
            status="not_determinable",
            stage="intake",
            outcome=None,
            error=None,
            uploaded_at="2026-12-05T08:00:00.000000",
            updated_at=LATER,
            data_source="upload",
        ),
    )
    set_order_photo(
        conn, order_id, post_photo_id=photo_id, record_status=RecordStatus.NOT_DETERMINABLE
    )
    return photo_id


def test_record_staff_zero_writes_zero_rows_for_served_slots(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    served = _served_slot_ids(conn, PLAN_ID)
    assert served  # 시드 아침 계획에 배식 칸이 있다

    record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    rows = _slot_intakes(conn, ORDER_NS01)
    assert [r["slot_id"] for r in rows] == served
    for r in rows:
        assert r["intake_fraction_est"] == pytest.approx(0.0)
        assert (r["status"], r["quality_issues"], r["estimate_basis"]) == (
            "estimated",
            "[]",
            "staff",
        )


def test_record_staff_zero_skips_unserved_slot(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    conn.execute(
        "UPDATE meal_plan_slots SET served_g = 0, menu_name = NULL, energy_kcal = 0, "
        "protein_g = 0 WHERE meal_plan_id = ? AND slot_id = 'slot_6'",
        (PLAN_ID,),
    )

    record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    slot_ids = [r["slot_id"] for r in _slot_intakes(conn, ORDER_NS01)]
    assert slot_ids == _served_slot_ids(conn, PLAN_ID)
    assert "slot_6" not in slot_ids


def test_record_staff_zero_replaces_existing_slot_intakes(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    conn.execute(
        "INSERT INTO slot_intakes (meal_order_id, slot_id, intake_fraction_est, status, "
        "quality_issues, estimate_basis) VALUES (?, ?, ?, ?, ?, ?)",
        (ORDER_NS01, "slot_1", 0.7, "estimated", "[]", "mock"),
    )

    record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    assert {r["estimate_basis"] for r in _slot_intakes(conn, ORDER_NS01)} == {"staff"}


def test_record_staff_zero_records_order_and_returns_outcome(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    result = record_staff_zero(conn, ORDER_NS01, reason="not_eaten", engine=engine, now=NOW)

    value = result.value
    assert isinstance(value, StaffZeroRecorded)
    assert value.meal_order_id == ORDER_NS01
    assert value.record_status == RecordStatus.RECORDED
    assert value.staff_zero_reason == "not_eaten"
    assert isinstance(value.outcome, MealOutcome)
    assert (value.outcome.patient_id, value.outcome.day) == ("NS01", DEMO)
    order = _order(conn, ORDER_NS01)
    assert order["record_status"] == "recorded"
    assert order["staff_zero_reason"] == "not_eaten"
    assert order["energy_kcal_est"] == pytest.approx(0.0)
    assert order["protein_g_est"] == pytest.approx(0.0)
    assert order["incomplete"] == 0


def test_record_staff_zero_updates_daily_intakes(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    before = list_daily_intakes(conn, "NS01", DEMO, DEMO)

    record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    after = list_daily_intakes(conn, "NS01", DEMO, DEMO)
    assert len(after) == 1
    assert after[0].recorded_meals == 1
    assert after[0].energy_kcal == pytest.approx(0.0)
    assert after != before


def test_record_staff_zero_emits_intake_event_without_photo_event(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    result = record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    names = [event.name for event in result.events]
    assert names[0] == INTAKE_UPDATED_EVENT
    assert set(names) <= {INTAKE_UPDATED_EVENT, ALERT_CHANGED_EVENT}
    assert PHOTO_STATUS_CHANGED_EVENT not in names
    assert result.events[0].data["meal_order_id"] == ORDER_NS01


def test_record_staff_zero_from_not_determinable_detaches_photo(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    photo_id = _attach_unknown_post(conn, ORDER_NS01)

    result = record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    order = _order(conn, ORDER_NS01)
    assert order["post_photo_id"] is None
    assert order["record_status"] == "recorded"
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert (photo.status, photo.updated_at) == ("not_determinable", LATER)
    assert PHOTO_STATUS_CHANGED_EVENT not in [event.name for event in result.events]


def test_record_staff_zero_twice_raises_conflict(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)

    with pytest.raises(MealWriteConflictError):
        record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)


@pytest.mark.parametrize("record_status", [RecordStatus.PENDING, RecordStatus.FAILED])
def test_record_staff_zero_busy_or_failed_order_raises_conflict(
    conn: sqlite3.Connection, engine: FakeNutritionEngine, record_status: RecordStatus
) -> None:
    conn.execute(
        "UPDATE meal_orders SET record_status = ? WHERE meal_order_id = ?",
        (str(record_status), ORDER_NS01),
    )

    with pytest.raises(MealWriteConflictError):
        record_staff_zero(conn, ORDER_NS01, reason="refused", engine=engine, now=NOW)
    assert _slot_intakes(conn, ORDER_NS01) == []


def test_record_staff_zero_missing_order_raises_not_found(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    with pytest.raises(MealOrderNotFoundError):
        record_staff_zero(
            conn, "NS99_2026-12-05_breakfast", reason="refused", engine=engine, now=NOW
        )


def test_record_staff_zero_npo_order_raises_conflict(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    with pytest.raises(MealWriteConflictError):
        record_staff_zero(conn, "NS01_2026-12-05_lunch", reason="refused", engine=engine, now=NOW)


def test_record_staff_zero_past_date_raises_conflict(
    conn: sqlite3.Connection, engine: FakeNutritionEngine
) -> None:
    order_id = "NS02_2026-11-28_breakfast"
    conn.execute(
        "UPDATE meal_orders SET record_status = 'not_recorded' WHERE meal_order_id = ?",
        (order_id,),
    )

    with pytest.raises(MealWriteConflictError):
        record_staff_zero(conn, order_id, reason="refused", engine=engine, now=NOW)
