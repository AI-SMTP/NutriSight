"""끼니 조회와 기준·식후 사진 등록 서비스 테스트 (스펙 3.2·3.3, G3·G7).

시드 DB(D=2026-12-05) 복사본을 쓴다. D0 발주는 모두 `ordered`·`not_recorded`이고 NS01 점심만
`npo`다. 시드에는 사진과 기준 사진이 없다. 과거 날짜(D-7=2026-11-28) 발주는 기록돼 있다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import date, datetime
from pathlib import Path

import pytest

from app.events.bus import Event
from app.nutrition.types import MealType, OrderStatus, RecordStatus
from app.services.clock import format_app_timestamp
from app.services.meals import (
    PHOTO_STATUS_CHANGED_EVENT,
    BaselineRegistered,
    MealDetail,
    MealPlanNotFoundError,
    MealWriteConflictError,
    PatientNotFoundError,
    PostPhotoRef,
    PostPhotoRegistered,
    get_meal_detail,
    photo_status_event,
    register_baseline,
    register_post_photo,
)
from app.services.ports import PatientNotFoundError as PortPatientNotFoundError
from app.storage.db import connect
from app.storage.photos import new_photo_id
from app.storage.pipeline import get_photo, insert_photo, set_order_photo
from app.storage.records import PhotoInsert
from tests.storage.demo import DEMO
from tests.storage.rows import insert_alert, insert_patient, insert_row

BREAKFAST = MealType.BREAKFAST
PLAN_ID = "2026-12-05_breakfast_general"
ORDER_NS01 = "NS01_2026-12-05_breakfast"
NOW = datetime(2026, 12, 5, 8, 30, 0, 0)
NOW_TEXT = format_app_timestamp(NOW)
LATER = "2026-12-05T09:00:00.000000"  # NOW보다 늦은 기존 updated_at (보정 확인용)


@pytest.fixture
def conn(service_db: Path) -> Iterator[sqlite3.Connection]:
    with connect(service_db) as connection:
        yield connection


def _order_row(conn: sqlite3.Connection, order_id: str) -> sqlite3.Row:
    return conn.execute(
        "SELECT record_status, post_photo_id FROM meal_orders WHERE meal_order_id = ?",
        (order_id,),
    ).fetchone()


def _set_record_status(conn: sqlite3.Connection, order_id: str, status: RecordStatus) -> None:
    conn.execute(
        "UPDATE meal_orders SET record_status = ? WHERE meal_order_id = ?", (str(status), order_id)
    )


def _attach_post(
    conn: sqlite3.Connection,
    patient_id: str,
    status: str,
    record_status: RecordStatus,
    *,
    stage: str | None = None,
    outcome: str | None = None,
    error: str | None = None,
) -> str:
    """D0 아침 발주에 현재 식후 사진 한 장을 직접 붙이고 그 ID를 돌려준다."""
    photo_id = new_photo_id()
    order_id = f"{patient_id}_2026-12-05_breakfast"
    insert_photo(
        conn,
        PhotoInsert(
            photo_id=photo_id,
            kind="post",
            meal_plan_id=PLAN_ID,
            meal_order_id=order_id,
            uploader_role="caregiver",
            file_path=f"photos/{photo_id}.jpg",
            status=status,
            stage=stage,
            outcome=outcome,
            error=error,
            uploaded_at="2026-12-05T08:00:00.000000",
            updated_at=LATER,
            data_source="upload",
        ),
    )
    set_order_photo(conn, order_id, post_photo_id=photo_id, record_status=record_status)
    return photo_id


def _insert_demo_day_outcome(conn: sqlite3.Connection, patient_id: str) -> None:
    """시연일 일별 섭취·T3 판정 행을 하나씩 넣는다(기준 사진 교체가 건드리지 않는지 확인용)."""
    insert_row(
        conn,
        "daily_intakes",
        {
            "patient_id": patient_id,
            "date": "2026-12-05",
            "energy_kcal": 400.0,
            "protein_g": 15.0,
            "energy_pct": 25.0,
            "protein_pct": 30.0,
            "recorded_meals": 1,
            "unrecorded_meals": 2,
            "npo_meals": 0,
        },
    )
    insert_alert(
        conn,
        alert_id=f"alert_{patient_id}_2026-12-05_000001",
        patient_id=patient_id,
        evaluated_at="2026-12-05T08:10:00.000000",
        basis_period="2026-11-29~2026-12-05",
    )


def _snapshot(conn: sqlite3.Connection, table: str) -> list[tuple[object, ...]]:
    return [tuple(r) for r in conn.execute(f"SELECT * FROM {table} ORDER BY 1, 2").fetchall()]


# 끼니 조회 -----------------------------------------------------------------


def test_get_meal_detail_returns_plan_slots_and_orders(conn: sqlite3.Connection) -> None:
    detail = get_meal_detail(conn, DEMO, BREAKFAST)

    assert isinstance(detail, MealDetail)
    assert detail.meal_plan_id == PLAN_ID
    assert detail.on == DEMO
    assert detail.meal == BREAKFAST
    assert [s.slot_id for s in detail.slots] == sorted(s.slot_id for s in detail.slots)
    assert len(detail.slots) == 6
    assert detail.baseline_photo is None
    assert [o.patient_id for o in detail.orders] == [f"NS{n:02d}" for n in range(1, 11)]
    first = detail.orders[0]
    assert first.meal_order_id == ORDER_NS01
    assert first.display_name
    assert first.room == "301호"
    assert first.order_status == OrderStatus.ORDERED
    assert first.record_status == RecordStatus.NOT_RECORDED
    assert first.staff_zero_reason is None
    assert first.post_photo is None


def test_get_meal_detail_includes_current_photos(conn: sqlite3.Connection) -> None:
    baseline = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)
    post = register_post_photo(conn, DEMO, BREAKFAST, "NS02", photo_id=new_photo_id(), now=NOW)

    detail = get_meal_detail(conn, DEMO, BREAKFAST)

    assert detail.baseline_photo is not None
    assert detail.baseline_photo.photo_id == baseline.value.photo_id
    assert detail.baseline_photo.uploaded_at == NOW_TEXT
    ns02 = detail.orders[1]
    assert ns02.post_photo == PostPhotoRef(
        photo_id=post.value.photo_id, status="queued", stage=None
    )
    assert ns02.record_status == RecordStatus.PENDING


def test_get_meal_detail_allows_past_date(conn: sqlite3.Connection) -> None:
    detail = get_meal_detail(conn, date(2026, 11, 28), BREAKFAST)

    assert detail.meal_plan_id == "2026-11-28_breakfast_general"
    assert detail.orders


def test_get_meal_detail_missing_plan_raises_not_found(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealPlanNotFoundError):
        get_meal_detail(conn, date(2026, 12, 20), BREAKFAST)


# 공통 검사 -----------------------------------------------------------------


def test_patient_not_found_error_is_shared_with_ports() -> None:
    assert PatientNotFoundError is PortPatientNotFoundError


def test_register_baseline_missing_plan_raises_not_found(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealPlanNotFoundError):
        register_baseline(conn, date(2026, 12, 20), BREAKFAST, photo_id=new_photo_id(), now=NOW)


def test_register_baseline_not_demo_day_raises_conflict(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealWriteConflictError):
        register_baseline(conn, date(2026, 12, 4), MealType.LUNCH, photo_id=new_photo_id(), now=NOW)
    assert conn.execute("SELECT COUNT(*) FROM photos").fetchone()[0] == 0


def test_register_post_missing_plan_raises_not_found(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealPlanNotFoundError):
        register_post_photo(
            conn, date(2026, 12, 20), BREAKFAST, "NS01", photo_id=new_photo_id(), now=NOW
        )


def test_register_post_missing_patient_raises_patient_not_found(
    conn: sqlite3.Connection,
) -> None:
    with pytest.raises(PatientNotFoundError):
        register_post_photo(conn, DEMO, BREAKFAST, "NS99", photo_id=new_photo_id(), now=NOW)


def test_register_post_missing_patient_precedes_demo_day_check(
    conn: sqlite3.Connection,
) -> None:
    # 스펙 3.3 식후 사진 등록 1단계: 404(계획·환자)가 409(시연일·발주·상태)보다 먼저다.
    with pytest.raises(PatientNotFoundError):
        register_post_photo(
            conn, date(2026, 12, 4), BREAKFAST, "NS99", photo_id=new_photo_id(), now=NOW
        )


def test_register_post_patient_without_order_raises_conflict(conn: sqlite3.Connection) -> None:
    insert_patient(conn, patient_id="NS11", display_name="NS11")

    with pytest.raises(MealWriteConflictError):
        register_post_photo(conn, DEMO, BREAKFAST, "NS11", photo_id=new_photo_id(), now=NOW)


def test_register_post_not_demo_day_raises_conflict(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealWriteConflictError):
        register_post_photo(
            conn, date(2026, 12, 4), BREAKFAST, "NS01", photo_id=new_photo_id(), now=NOW
        )


def test_register_post_npo_order_raises_conflict(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealWriteConflictError):
        register_post_photo(conn, DEMO, MealType.LUNCH, "NS01", photo_id=new_photo_id(), now=NOW)


@pytest.mark.parametrize(
    "record_status", [RecordStatus.PENDING, RecordStatus.RECORDED, RecordStatus.FAILED]
)
def test_register_post_busy_or_finished_order_raises_conflict(
    conn: sqlite3.Connection, record_status: RecordStatus
) -> None:
    _set_record_status(conn, ORDER_NS01, record_status)

    with pytest.raises(MealWriteConflictError):
        register_post_photo(conn, DEMO, BREAKFAST, "NS01", photo_id=new_photo_id(), now=NOW)
    assert conn.execute("SELECT COUNT(*) FROM photos").fetchone()[0] == 0


# 식후 사진 등록 ------------------------------------------------------------


def test_register_post_without_baseline_waits(conn: sqlite3.Connection) -> None:
    photo_id = new_photo_id()

    result = register_post_photo(conn, DEMO, BREAKFAST, "NS01", photo_id=photo_id, now=NOW)

    assert result.value == PostPhotoRegistered(
        photo_id=photo_id, meal_order_id=ORDER_NS01, status="waiting_baseline"
    )
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert (photo.kind, photo.status, photo.stage, photo.outcome, photo.error) == (
        "post",
        "waiting_baseline",
        None,
        None,
        None,
    )
    assert photo.meal_order_id == ORDER_NS01
    assert photo.uploader_role == "caregiver"
    assert photo.data_source == "upload"
    assert photo.file_path == f"photos/{photo_id}.jpg"
    assert photo.uploaded_at == photo.updated_at == NOW_TEXT
    order = _order_row(conn, ORDER_NS01)
    assert (order["record_status"], order["post_photo_id"]) == ("pending", photo_id)
    assert result.events == (
        Event(
            PHOTO_STATUS_CHANGED_EVENT,
            {
                "photo_id": photo_id,
                "kind": "post",
                "patient_id": "NS01",
                "meal_plan_id": PLAN_ID,
                "meal_order_id": ORDER_NS01,
                "status": "waiting_baseline",
                "stage": None,
                "outcome": None,
                "at": NOW_TEXT,
            },
        ),
    )


def test_register_post_with_baseline_queues(conn: sqlite3.Connection) -> None:
    register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    result = register_post_photo(conn, DEMO, BREAKFAST, "NS01", photo_id=new_photo_id(), now=NOW)

    assert result.value.status == "queued"
    photo = get_photo(conn, result.value.photo_id)
    assert photo is not None
    assert photo.status == "queued"


def test_register_post_retake_keeps_previous_photo(conn: sqlite3.Connection) -> None:
    old_id = _attach_post(conn, "NS01", "not_determinable", RecordStatus.NOT_DETERMINABLE)

    result = register_post_photo(conn, DEMO, BREAKFAST, "NS01", photo_id=new_photo_id(), now=NOW)

    order = _order_row(conn, ORDER_NS01)
    assert order["post_photo_id"] == result.value.photo_id
    assert order["record_status"] == "pending"
    old = get_photo(conn, old_id)
    assert old is not None
    assert old.status == "not_determinable"


# 기준 사진 등록 ------------------------------------------------------------


def test_register_baseline_inserts_done_row_and_sets_plan(conn: sqlite3.Connection) -> None:
    photo_id = new_photo_id()

    result = register_baseline(conn, DEMO, BREAKFAST, photo_id=photo_id, now=NOW)

    assert result.value == BaselineRegistered(
        photo_id=photo_id, meal_plan_id=PLAN_ID, uploaded_at=NOW_TEXT, requeued_photo_ids=()
    )
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert (photo.kind, photo.status, photo.stage, photo.outcome, photo.error) == (
        "baseline",
        "done",
        None,
        None,
        None,
    )
    assert photo.meal_order_id is None
    assert photo.uploader_role == "dietitian"
    assert photo.data_source == "upload"
    assert photo.file_path == f"photos/{photo_id}.jpg"
    baseline_id = conn.execute(
        "SELECT baseline_photo_id FROM meal_plans WHERE meal_plan_id = ?", (PLAN_ID,)
    ).fetchone()[0]
    assert baseline_id == photo_id


def test_register_baseline_releases_waiting_photos(conn: sqlite3.Connection) -> None:
    waiting = register_post_photo(conn, DEMO, BREAKFAST, "NS01", photo_id=new_photo_id(), now=NOW)
    waiting_id = waiting.value.photo_id
    before = get_photo(conn, waiting_id)
    assert before is not None and before.status == "waiting_baseline"

    result = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    assert result.value.requeued_photo_ids == (waiting_id,)
    after = get_photo(conn, waiting_id)
    assert after is not None
    assert after.status == "queued"
    assert after.updated_at > before.updated_at
    assert _order_row(conn, ORDER_NS01)["record_status"] == "pending"


def test_register_baseline_replacement_requeues_current_photos(conn: sqlite3.Connection) -> None:
    register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)
    done = _attach_post(
        conn, "NS01", "done", RecordStatus.RECORDED, stage="alert", outcome="no_change"
    )
    failed = _attach_post(conn, "NS02", "failed", RecordStatus.FAILED, stage="intake", error="boom")
    unknown = _attach_post(conn, "NS03", "not_determinable", RecordStatus.NOT_DETERMINABLE)
    analyzing = _attach_post(conn, "NS04", "analyzing", RecordStatus.PENDING, stage="intake")
    # NS05: 재촬영으로 바뀐 이전 사진(현재 사진 아님)과 현재 사진
    stale = _attach_post(conn, "NS05", "not_determinable", RecordStatus.NOT_DETERMINABLE)
    current = _attach_post(conn, "NS05", "done", RecordStatus.RECORDED, stage="alert")
    _insert_demo_day_outcome(conn, "NS01")
    daily_before = _snapshot(conn, "daily_intakes")
    alerts_before = _snapshot(conn, "alerts")

    result = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    requeued = (done, failed, unknown, analyzing, current)
    assert result.value.requeued_photo_ids == requeued
    for photo_id in requeued:
        photo = get_photo(conn, photo_id)
        assert photo is not None
        assert (photo.status, photo.stage, photo.outcome, photo.error) == (
            "queued",
            None,
            None,
            None,
        )
        assert photo.updated_at > LATER
    for patient_id in ("NS01", "NS02", "NS03", "NS04", "NS05"):
        order = _order_row(conn, f"{patient_id}_2026-12-05_breakfast")
        assert order["record_status"] == "pending"
    old = get_photo(conn, stale)
    assert old is not None
    assert (old.status, old.updated_at) == ("not_determinable", LATER)
    assert _snapshot(conn, "daily_intakes") == daily_before
    assert _snapshot(conn, "alerts") == alerts_before


def test_register_baseline_keeps_previous_baseline_row(conn: sqlite3.Connection) -> None:
    first = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    old = get_photo(conn, first.value.photo_id)
    assert old is not None
    assert old.status == "done"


def test_register_baseline_events_in_order(conn: sqlite3.Connection) -> None:
    waiting = register_post_photo(conn, DEMO, BREAKFAST, "NS02", photo_id=new_photo_id(), now=NOW)
    baseline_id = new_photo_id()

    result = register_baseline(conn, DEMO, BREAKFAST, photo_id=baseline_id, now=NOW)

    requeued = get_photo(conn, waiting.value.photo_id)
    assert requeued is not None
    assert result.events == (
        Event(
            PHOTO_STATUS_CHANGED_EVENT,
            {
                "photo_id": baseline_id,
                "kind": "baseline",
                "patient_id": None,
                "meal_plan_id": PLAN_ID,
                "meal_order_id": None,
                "status": "done",
                "stage": None,
                "outcome": None,
                "at": NOW_TEXT,
            },
        ),
        Event(
            PHOTO_STATUS_CHANGED_EVENT,
            {
                "photo_id": waiting.value.photo_id,
                "kind": "post",
                "patient_id": "NS02",
                "meal_plan_id": PLAN_ID,
                "meal_order_id": "NS02_2026-12-05_breakfast",
                "status": "queued",
                "stage": None,
                "outcome": None,
                "at": requeued.updated_at,
            },
        ),
    )


# 이벤트 도우미 -------------------------------------------------------------


def test_photo_status_event_uses_photo_fields(conn: sqlite3.Connection) -> None:
    photo_id = _attach_post(
        conn, "NS03", "done", RecordStatus.RECORDED, stage="alert", outcome="alert_changed"
    )
    photo = get_photo(conn, photo_id)
    assert photo is not None

    event = photo_status_event(photo, patient_id="NS03", at="2026-12-05T10:00:00.000000")

    assert event == Event(
        PHOTO_STATUS_CHANGED_EVENT,
        {
            "photo_id": photo_id,
            "kind": "post",
            "patient_id": "NS03",
            "meal_plan_id": PLAN_ID,
            "meal_order_id": "NS03_2026-12-05_breakfast",
            "status": "done",
            "stage": "alert",
            "outcome": "alert_changed",
            "at": "2026-12-05T10:00:00.000000",
        },
    )


def test_register_baseline_skips_uploaded_photo(conn: sqlite3.Connection) -> None:
    uploaded = _attach_post(conn, "NS06", "uploaded", RecordStatus.PENDING)

    result = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    assert result.value.requeued_photo_ids == ()
    photo = get_photo(conn, uploaded)
    assert photo is not None
    assert (photo.status, photo.updated_at) == ("uploaded", LATER)


def test_register_baseline_requeues_recommendation_stage_photo(conn: sqlite3.Connection) -> None:
    # 스펙 3.2·3.3 3단계: `analyzing`은 단계와 무관하게 교체 대상이다.
    # 기록 반영(`daily_intakes`·`alerts`)은 남기고 사진은 다시 분석한다.
    # 진행 중 작업은 토큰 불일치로 무효가 된다(3.6).
    register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)
    photo_id = _attach_post(
        conn, "NS07", "analyzing", RecordStatus.RECORDED, stage="recommendation"
    )
    _insert_demo_day_outcome(conn, "NS07")
    alerts_before = _snapshot(conn, "alerts")
    daily_before = _snapshot(conn, "daily_intakes")

    result = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    assert result.value.requeued_photo_ids == (photo_id,)
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert (photo.status, photo.stage, photo.outcome) == ("queued", None, None)
    assert photo.updated_at > LATER
    assert _order_row(conn, "NS07_2026-12-05_breakfast")["record_status"] == "pending"
    assert _snapshot(conn, "alerts") == alerts_before
    assert _snapshot(conn, "daily_intakes") == daily_before
