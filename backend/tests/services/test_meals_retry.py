"""재시도 `retry_photo`와 사진 목록 `list_photos` 테스트 (스펙 3.2·3.3, G4).

시드 DB(D=2026-12-05) 복사본을 쓴다. 시드에는 사진과 기준 사진이 없다.
과거 날짜(D-7=2026-11-28) 발주는 기록돼 있다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import date, datetime
from pathlib import Path

import pytest

from app.events.bus import Event
from app.nutrition.types import MealType, RecordStatus
from app.services.meal_actions import PhotoRetried, list_photos, retry_photo
from app.services.meals import (
    PHOTO_STATUS_CHANGED_EVENT,
    MealPlanNotFoundError,
    MealWriteConflictError,
    PhotoNotFoundError,
    register_baseline,
)
from app.storage.db import connect
from app.storage.photos import new_photo_id
from app.storage.pipeline import get_photo, insert_photo, set_order_photo
from app.storage.records import PhotoInsert, PhotoStatusRow
from tests.storage.demo import DEMO

BREAKFAST = MealType.BREAKFAST
PLAN_ID = "2026-12-05_breakfast_general"
PAST_PLAN_ID = "2026-11-28_breakfast_general"
NOW = datetime(2026, 12, 5, 8, 30, 0, 0)
LATER = "2026-12-05T09:00:00.000000"  # NOW보다 늦은 기존 updated_at (보정 확인용)


@pytest.fixture
def conn(service_db: Path) -> Iterator[sqlite3.Connection]:
    with connect(service_db) as connection:
        yield connection


def _attach_post(
    conn: sqlite3.Connection,
    patient_id: str,
    status: str,
    record_status: RecordStatus,
    *,
    plan_id: str = PLAN_ID,
    stage: str | None = None,
    outcome: str | None = None,
    error: str | None = None,
    uploaded_at: str = "2026-12-05T08:00:00.000000",
) -> str:
    """그 계획의 환자 발주에 현재 식후 사진 한 장을 직접 붙이고 그 ID를 돌려준다."""
    photo_id = new_photo_id()
    on, meal, _ = plan_id.split("_")
    order_id = f"{patient_id}_{on}_{meal}"
    insert_photo(
        conn,
        PhotoInsert(
            photo_id=photo_id,
            kind="post",
            meal_plan_id=plan_id,
            meal_order_id=order_id,
            uploader_role="caregiver",
            file_path=f"photos/{photo_id}.jpg",
            status=status,
            stage=stage,
            outcome=outcome,
            error=error,
            uploaded_at=uploaded_at,
            updated_at=LATER,
            data_source="upload",
        ),
    )
    set_order_photo(conn, order_id, post_photo_id=photo_id, record_status=record_status)
    return photo_id


def _record_status(conn: sqlite3.Connection, order_id: str) -> str:
    return conn.execute(
        "SELECT record_status FROM meal_orders WHERE meal_order_id = ?", (order_id,)
    ).fetchone()[0]


# 재시도 --------------------------------------------------------------------


def test_retry_failed_current_photo_queues_it(conn: sqlite3.Connection) -> None:
    photo_id = _attach_post(
        conn, "NS02", "failed", RecordStatus.FAILED, stage="intake", error="intake: boom"
    )

    result = retry_photo(conn, photo_id, now=NOW)

    assert result.value == PhotoRetried(photo_id=photo_id, status="queued")
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert (photo.status, photo.stage, photo.outcome, photo.error) == ("queued", None, None, None)
    assert photo.updated_at > LATER
    assert _record_status(conn, "NS02_2026-12-05_breakfast") == "pending"
    assert result.events == (
        Event(
            PHOTO_STATUS_CHANGED_EVENT,
            {
                "photo_id": photo_id,
                "kind": "post",
                "patient_id": "NS02",
                "meal_plan_id": PLAN_ID,
                "meal_order_id": "NS02_2026-12-05_breakfast",
                "status": "queued",
                "stage": None,
                "outcome": None,
                "at": photo.updated_at,
            },
        ),
    )


def test_retry_missing_photo_raises_not_found(conn: sqlite3.Connection) -> None:
    with pytest.raises(PhotoNotFoundError):
        retry_photo(conn, new_photo_id(), now=NOW)


@pytest.mark.parametrize(
    ("status", "record_status"),
    [
        ("done", RecordStatus.RECORDED),
        ("queued", RecordStatus.PENDING),
        ("analyzing", RecordStatus.PENDING),
        ("not_determinable", RecordStatus.NOT_DETERMINABLE),
        ("waiting_baseline", RecordStatus.PENDING),
    ],
)
def test_retry_non_failed_photo_raises_conflict(
    conn: sqlite3.Connection, status: str, record_status: RecordStatus
) -> None:
    photo_id = _attach_post(conn, "NS03", status, record_status)

    with pytest.raises(MealWriteConflictError):
        retry_photo(conn, photo_id, now=NOW)
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert (photo.status, photo.updated_at) == (status, LATER)


def test_retry_baseline_photo_raises_conflict(conn: sqlite3.Connection) -> None:
    baseline = register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)

    with pytest.raises(MealWriteConflictError):
        retry_photo(conn, baseline.value.photo_id, now=NOW)


def test_retry_previous_photo_raises_conflict(conn: sqlite3.Connection) -> None:
    previous = _attach_post(conn, "NS04", "failed", RecordStatus.FAILED, error="intake: boom")
    _attach_post(conn, "NS04", "queued", RecordStatus.PENDING)

    with pytest.raises(MealWriteConflictError):
        retry_photo(conn, previous, now=NOW)
    photo = get_photo(conn, previous)
    assert photo is not None
    assert photo.status == "failed"


def test_retry_detached_photo_raises_conflict(conn: sqlite3.Connection) -> None:
    photo_id = _attach_post(conn, "NS05", "failed", RecordStatus.FAILED)
    conn.execute(
        "UPDATE meal_orders SET post_photo_id = NULL WHERE meal_order_id = ?",
        ("NS05_2026-12-05_breakfast",),
    )

    with pytest.raises(MealWriteConflictError):
        retry_photo(conn, photo_id, now=NOW)


def test_retry_past_date_photo_raises_conflict(conn: sqlite3.Connection) -> None:
    photo_id = _attach_post(
        conn,
        "NS06",
        "failed",
        RecordStatus.FAILED,
        plan_id=PAST_PLAN_ID,
        uploaded_at="2026-11-28T08:00:00.000000",
    )

    with pytest.raises(MealWriteConflictError):
        retry_photo(conn, photo_id, now=NOW)
    photo = get_photo(conn, photo_id)
    assert photo is not None
    assert photo.status == "failed"


# 사진 목록 -----------------------------------------------------------------


def test_list_photos_returns_current_post_photos_only(conn: sqlite3.Connection) -> None:
    register_baseline(conn, DEMO, BREAKFAST, photo_id=new_photo_id(), now=NOW)
    stale = _attach_post(conn, "NS03", "not_determinable", RecordStatus.NOT_DETERMINABLE)
    ns03 = _attach_post(conn, "NS03", "queued", RecordStatus.PENDING)
    ns01 = _attach_post(
        conn, "NS01", "failed", RecordStatus.FAILED, stage="intake", error="intake: boom"
    )
    detached = _attach_post(conn, "NS05", "not_determinable", RecordStatus.NOT_DETERMINABLE)
    conn.execute(
        "UPDATE meal_orders SET post_photo_id = NULL WHERE meal_order_id = ?",
        ("NS05_2026-12-05_breakfast",),
    )

    photos = list_photos(conn, DEMO, BREAKFAST)

    assert [p.photo_id for p in photos] == [ns01, ns03]
    assert stale not in [p.photo_id for p in photos]
    assert detached not in [p.photo_id for p in photos]
    first = photos[0]
    assert isinstance(first, PhotoStatusRow)
    assert (first.meal_order_id, first.patient_id) == ("NS01_2026-12-05_breakfast", "NS01")
    assert first.display_name
    assert (first.status, first.stage, first.outcome, first.error) == (
        "failed",
        "intake",
        None,
        "intake: boom",
    )
    assert (first.uploaded_at, first.updated_at) == ("2026-12-05T08:00:00.000000", LATER)


def test_list_photos_empty_when_no_photos(conn: sqlite3.Connection) -> None:
    assert list_photos(conn, DEMO, BREAKFAST) == ()


def test_list_photos_allows_past_date(conn: sqlite3.Connection) -> None:
    photo_id = _attach_post(conn, "NS02", "done", RecordStatus.RECORDED, plan_id=PAST_PLAN_ID)

    photos = list_photos(conn, date(2026, 11, 28), BREAKFAST)

    assert [p.photo_id for p in photos] == [photo_id]


def test_list_photos_missing_plan_raises_not_found(conn: sqlite3.Connection) -> None:
    with pytest.raises(MealPlanNotFoundError):
        list_photos(conn, date(2026, 12, 20), BREAKFAST)
