"""사진 파이프라인 저장소 SQL 테스트 (스펙 3.1 `storage/pipeline.py`).

시드 DB(D=2026-12-05)를 `tmp_path`로 복사해 쓴다. 상태 규칙 검사·커밋·발행은 서비스 몫이라
여기서는 SQL 결과만 확인한다.
"""

from __future__ import annotations

import shutil
import sqlite3
from collections.abc import Iterator
from datetime import date
from pathlib import Path

import pytest

from app.intake.types import QualityIssue, SlotStatus
from app.nutrition.types import (
    AlertLevel,
    AlertResult,
    DailyIntake,
    DailyTarget,
    MealType,
    Nutrient,
    NutrientEvidence,
    OrderStatus,
    RecordStatus,
    TargetSource,
)
from app.storage.db import connect
from app.storage.pipeline import (
    count_t3_alerts,
    detach_order_photo,
    first_order_date,
    get_order_patient_day,
    get_order_state,
    get_photo,
    get_plan_baseline_photo_id,
    insert_alert,
    insert_photo,
    list_current_post_photos,
    list_recovery_photos,
    max_evaluated_at_on,
    replace_slot_intakes,
    set_order_photo,
    set_order_record,
    set_order_record_status,
    update_photo_status,
    upsert_daily_intake,
)
from app.storage.queries import get_latest_alert, list_daily_intakes, list_meal_orders
from app.storage.records import (
    MealOrder,
    OrderStateRow,
    PhotoInsert,
    PhotoRow,
    SlotIntakeRow,
)
from tests.storage.demo import DEMO

PLAN_ID = "2026-12-05_breakfast_general"
ORDER_NS01 = "NS01_2026-12-05_breakfast"
ORDER_NS02 = "NS02_2026-12-05_breakfast"
RECORDED_ORDER = "NS01_2026-11-28_breakfast"
T1 = "2026-12-05T08:00:00.000000"
T2 = "2026-12-05T08:00:01.000000"
T3 = "2026-12-05T08:00:02.000000"


@pytest.fixture
def conn(seeded_db: Path, tmp_path: Path) -> Iterator[sqlite3.Connection]:
    path = tmp_path / "pipeline.db"
    shutil.copyfile(seeded_db, path)
    with connect(path) as connection:
        yield connection


def _post(
    photo_id: str,
    order_id: str = ORDER_NS01,
    *,
    status: str = "queued",
    uploaded_at: str = T1,
    stage: str | None = None,
) -> PhotoInsert:
    return PhotoInsert(
        photo_id=photo_id,
        kind="post",
        meal_plan_id=PLAN_ID,
        meal_order_id=order_id,
        uploader_role="caregiver",
        file_path=f"photos/{photo_id}.jpg",
        status=status,
        stage=stage,
        outcome=None,
        error=None,
        uploaded_at=uploaded_at,
        updated_at=uploaded_at,
        data_source="upload",
    )


def _attach(conn: sqlite3.Connection, photo: PhotoInsert) -> None:
    insert_photo(conn, photo)
    assert photo.meal_order_id is not None
    set_order_photo(
        conn, photo.meal_order_id, post_photo_id=photo.photo_id, record_status=RecordStatus.PENDING
    )


def _order(conn: sqlite3.Connection, patient_id: str, meal_order_id: str) -> MealOrder:
    orders = list_meal_orders(conn, patient_id, DEMO, DEMO)
    return next(o for o in orders if o.meal_order_id == meal_order_id)


# 사진 삽입·조회 -------------------------------------------------------------


def test_insert_photo_then_get_photo_returns_all_columns(conn):
    photo = _post("ph_1")
    insert_photo(conn, photo)

    assert get_photo(conn, "ph_1") == PhotoRow(
        photo_id="ph_1",
        kind="post",
        meal_plan_id=PLAN_ID,
        meal_order_id=ORDER_NS01,
        uploader_role="caregiver",
        file_path="photos/ph_1.jpg",
        status="queued",
        stage=None,
        outcome=None,
        error=None,
        uploaded_at=T1,
        updated_at=T1,
        data_source="upload",
    )


def test_get_photo_returns_none_when_missing(conn):
    assert get_photo(conn, "nope") is None


# 작업 토큰 조건부 갱신 ------------------------------------------------------


def test_update_photo_status_succeeds_when_token_matches(conn):
    insert_photo(conn, _post("ph_1"))

    changed = update_photo_status(
        conn,
        "ph_1",
        expected_status="queued",
        expected_updated_at=T1,
        status="analyzing",
        stage="intake",
        outcome=None,
        error=None,
        updated_at=T2,
    )

    assert changed is True
    row = get_photo(conn, "ph_1")
    assert row is not None
    assert (row.status, row.stage, row.updated_at) == ("analyzing", "intake", T2)


@pytest.mark.parametrize(
    ("expected_status", "expected_updated_at"),
    [("queued", T2), ("analyzing", T1)],
    ids=["stale_token", "wrong_status"],
)
def test_update_photo_status_returns_false_and_keeps_row_when_guard_differs(
    conn, expected_status, expected_updated_at
):
    insert_photo(conn, _post("ph_1"))
    before = get_photo(conn, "ph_1")

    changed = update_photo_status(
        conn,
        "ph_1",
        expected_status=expected_status,
        expected_updated_at=expected_updated_at,
        status="failed",
        stage="intake",
        outcome=None,
        error="intake: boom",
        updated_at=T3,
    )

    assert changed is False
    assert get_photo(conn, "ph_1") == before


# 발주 갱신 ------------------------------------------------------------------


def test_set_order_photo_and_detach_order_photo(conn):
    insert_photo(conn, _post("ph_1"))
    set_order_photo(conn, ORDER_NS01, post_photo_id="ph_1", record_status=RecordStatus.PENDING)

    order = _order(conn, "NS01", ORDER_NS01)
    assert (order.post_photo_id, order.record_status) == ("ph_1", RecordStatus.PENDING)

    detach_order_photo(conn, ORDER_NS01)
    assert _order(conn, "NS01", ORDER_NS01).post_photo_id is None


def test_set_order_record_writes_status_totals_and_flags(conn):
    set_order_record(
        conn,
        ORDER_NS01,
        record_status=RecordStatus.RECORDED,
        energy_kcal_est=0.0,
        protein_g_est=0.0,
        incomplete=True,
        staff_zero_reason="refused",
    )

    order = _order(conn, "NS01", ORDER_NS01)
    assert order.record_status == RecordStatus.RECORDED
    assert order.energy_kcal_est == pytest.approx(0.0)
    assert order.protein_g_est == pytest.approx(0.0)
    assert order.incomplete is True
    assert order.staff_zero_reason == "refused"


def test_set_order_record_status_changes_only_status(conn):
    set_order_record(
        conn,
        ORDER_NS01,
        record_status=RecordStatus.RECORDED,
        energy_kcal_est=300.0,
        protein_g_est=12.0,
        incomplete=True,
        staff_zero_reason=None,
    )

    set_order_record_status(conn, ORDER_NS01, RecordStatus.FAILED)

    order = _order(conn, "NS01", ORDER_NS01)
    assert order.record_status == RecordStatus.FAILED
    assert order.energy_kcal_est == pytest.approx(300.0)
    assert order.incomplete is True


def test_get_plan_baseline_photo_id_returns_current_baseline_or_none(conn):
    assert get_plan_baseline_photo_id(conn, PLAN_ID) is None
    assert get_plan_baseline_photo_id(conn, "no-such-plan") is None

    conn.execute(
        "INSERT INTO photos (photo_id, kind, meal_plan_id, meal_order_id, uploader_role, "
        "file_path, status, uploaded_at, updated_at, data_source) "
        "VALUES ('ph_b', 'baseline', ?, NULL, 'dietitian', 'photos/ph_b.jpg', 'done', ?, ?, "
        "'upload')",
        (PLAN_ID, T1, T1),
    )
    conn.execute(
        "UPDATE meal_plans SET baseline_photo_id = 'ph_b' WHERE meal_plan_id = ?", (PLAN_ID,)
    )

    assert get_plan_baseline_photo_id(conn, PLAN_ID) == "ph_b"


# 현재 식후 사진 조회 --------------------------------------------------------


def test_list_current_post_photos_excludes_replaced_photo_and_orders_by_patient(conn):
    _attach(conn, _post("ph_old_2", ORDER_NS02, status="not_determinable"))
    _attach(conn, _post("ph_new_2", ORDER_NS02, uploaded_at=T2))  # 재촬영으로 교체
    _attach(conn, _post("ph_1", ORDER_NS01))

    rows = list_current_post_photos(conn, PLAN_ID)

    assert [(r.photo_id, r.patient_id) for r in rows] == [("ph_1", "NS01"), ("ph_new_2", "NS02")]
    first = rows[0]
    assert first.meal_order_id == ORDER_NS01
    assert first.display_name  # 환자 표시 이름 포함
    assert (first.status, first.uploaded_at, first.updated_at) == ("queued", T1, T1)


def test_list_current_post_photos_excludes_detached_photo(conn):
    _attach(conn, _post("ph_1", ORDER_NS01))
    detach_order_photo(conn, ORDER_NS01)

    assert list_current_post_photos(conn, PLAN_ID) == ()


def test_list_recovery_photos_returns_current_in_progress_photos_by_uploaded_at(conn):
    _attach(conn, _post("ph_2", ORDER_NS02, status="analyzing", stage="intake", uploaded_at=T2))
    _attach(conn, _post("ph_1", ORDER_NS01, status="uploaded", uploaded_at=T1))
    # 교체된 이전 사진(현재 아님)과 끝난 사진은 대상이 아니다.
    insert_photo(conn, _post("ph_stale", ORDER_NS01, status="queued", uploaded_at=T1))
    _attach(conn, _post("ph_3", "NS03_2026-12-05_breakfast", status="done", uploaded_at=T3))
    _attach(conn, _post("ph_4", "NS04_2026-12-05_breakfast", status="queued", uploaded_at=T3))

    rows = list_recovery_photos(conn)

    assert [(r.photo_id, r.status, r.stage) for r in rows] == [
        ("ph_1", "uploaded", None),
        ("ph_2", "analyzing", "intake"),
        ("ph_4", "queued", None),
    ]


# 칸별 섭취 교체 -------------------------------------------------------------


def test_replace_slot_intakes_deletes_then_inserts_rows(conn):
    rows = (
        SlotIntakeRow(
            slot_id="slot_1",
            intake_fraction_est=0.5,
            status=SlotStatus.ESTIMATED,
            quality_issues=(),
            estimate_basis="vlm:fake",
        ),
        SlotIntakeRow(
            slot_id="slot_2",
            intake_fraction_est=None,
            status=SlotStatus.NOT_DETERMINABLE,
            quality_issues=(QualityIssue.BLUR,),
            estimate_basis="vlm:fake",
        ),
    )

    replace_slot_intakes(conn, RECORDED_ORDER, rows)

    stored = conn.execute(
        "SELECT slot_id, intake_fraction_est, status, quality_issues FROM slot_intakes "
        "WHERE meal_order_id = ? ORDER BY slot_id",
        (RECORDED_ORDER,),
    ).fetchall()
    assert len(stored) == 2
    assert stored[1]["status"] == "not_determinable"
    assert stored[1]["quality_issues"] == '["blur"]'

    replace_slot_intakes(conn, RECORDED_ORDER, ())
    count = conn.execute(
        "SELECT COUNT(*) FROM slot_intakes WHERE meal_order_id = ?", (RECORDED_ORDER,)
    ).fetchone()[0]
    assert count == 0


# 일별 섭취 upsert -----------------------------------------------------------


def _intake(energy_kcal: float | None, recorded_meals: int) -> DailyIntake:
    return DailyIntake(
        on=DEMO,
        energy_kcal=energy_kcal,
        protein_g=None if energy_kcal is None else 20.0,
        energy_pct=None if energy_kcal is None else 30.0,
        protein_pct=None if energy_kcal is None else 25.0,
        recorded_meals=recorded_meals,
        unrecorded_meals=3 - recorded_meals,
        npo_meals=0,
        target=DailyTarget(energy_kcal=1500.0, protein_g=60.0, source=TargetSource.KDRI),
    )


def test_upsert_daily_intake_twice_keeps_one_row_with_latest_values(conn):
    upsert_daily_intake(conn, "NS01", DEMO, _intake(None, 0))
    upsert_daily_intake(conn, "NS01", DEMO, _intake(450.0, 1))

    rows = list_daily_intakes(conn, "NS01", DEMO, DEMO)
    assert len(rows) == 1
    assert rows[0].energy_kcal == pytest.approx(450.0)
    assert (rows[0].recorded_meals, rows[0].unrecorded_meals) == (1, 2)


# 판정 삽입·조회 -------------------------------------------------------------


def _alert(level: AlertLevel) -> AlertResult:
    return AlertResult(
        level=level,
        nutrients=(Nutrient.ENERGY,),
        period_start=date(2026, 11, 29),
        period_end=DEMO,
        evidence=(NutrientEvidence(nutrient=Nutrient.ENERGY, avg_pct=60.0, low_days_streak=2),),
        unrecorded_meals=1,
    )


def test_insert_alert_becomes_latest_alert(conn):
    alert_id = "alert_NS01_2026-12-05_000001"
    insert_alert(conn, alert_id, "NS01", "2026-12-05T09:00:00.000000", _alert(AlertLevel.CAUTION))

    latest = get_latest_alert(conn, "NS01", DEMO)
    assert latest is not None
    assert (latest.alert_id, latest.level, latest.basis_period) == (
        alert_id,
        AlertLevel.CAUTION,
        "2026-11-29~2026-12-05",
    )


def test_count_t3_alerts_counts_only_t3_ids_of_that_day(conn):
    seed_id = "alert_NS01_2026-12-05"
    assert conn.execute("SELECT 1 FROM alerts WHERE alert_id = ?", (seed_id,)).fetchone() is None
    insert_alert(conn, seed_id, "NS01", "2026-12-05T23:59:59", _alert(AlertLevel.NONE))
    assert count_t3_alerts(conn, "NS01", DEMO) == 0

    insert_alert(conn, "alert_NS01_2026-12-05_000001", "NS01", T1, _alert(AlertLevel.CAUTION))
    insert_alert(conn, "alert_NS01_2026-12-05_000002", "NS01", T2, _alert(AlertLevel.CAUTION))
    insert_alert(conn, "alert_NS02_2026-12-05_000001", "NS02", T1, _alert(AlertLevel.CAUTION))

    assert count_t3_alerts(conn, "NS01", DEMO) == 2
    assert count_t3_alerts(conn, "NS01", date(2026, 12, 4)) == 0


def test_max_evaluated_at_on_returns_max_of_that_day_or_none(conn):
    assert max_evaluated_at_on(conn, "NS01", DEMO) is None
    assert max_evaluated_at_on(conn, "NS01", date(2026, 12, 4)) == "2026-12-04T23:59:59"

    insert_alert(conn, "alert_NS01_2026-12-05_000001", "NS01", T2, _alert(AlertLevel.NONE))
    insert_alert(conn, "alert_NS01_2026-12-05_000002", "NS01", T1, _alert(AlertLevel.NONE))

    assert max_evaluated_at_on(conn, "NS01", DEMO) == T2


def test_get_order_patient_day_returns_patient_and_plan_date_or_none(conn):
    assert get_order_patient_day(conn, ORDER_NS01) == ("NS01", DEMO)
    assert get_order_patient_day(conn, RECORDED_ORDER) == ("NS01", date(2026, 11, 28))
    assert get_order_patient_day(conn, "missing") is None


def test_get_order_state_returns_plan_and_status_or_none(conn):
    assert get_order_state(conn, ORDER_NS01) == OrderStateRow(
        meal_order_id=ORDER_NS01,
        patient_id="NS01",
        meal_plan_id=PLAN_ID,
        on=DEMO,
        meal=MealType.BREAKFAST,
        order_status=OrderStatus.ORDERED,
        record_status=RecordStatus.NOT_RECORDED,
        post_photo_id=None,
    )
    assert get_order_state(conn, "missing") is None


def test_first_order_date_returns_earliest_plan_date_or_none(conn):
    assert first_order_date(conn, "NS01") == date(2026, 11, 28)
    assert first_order_date(conn, "missing") is None
