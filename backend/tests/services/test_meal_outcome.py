"""끼니 기록 반영 `apply_meal_outcome` 테스트 (스펙 3.5, 스펙 리뷰 Note 2).

시드 DB(D=2026-12-05) 복사본을 쓴다. NS01의 D0 발주는 아침·저녁 `ordered`(`not_recorded`),
점심 `npo`이고, 시드 판정은 D-7~D-1 `none`(`alert_NS01_<d>`, `<d>T23:59:59`)이다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from dataclasses import replace
from datetime import date, datetime
from pathlib import Path

import pytest

from app.nutrition.fake import FakeNutritionEngine
from app.nutrition.types import (
    AlertLevel,
    AlertResult,
    AlertRules,
    DailyIntake,
    Nutrient,
    RecordStatus,
)
from app.services.meal_outcome import MealOutcome, apply_meal_outcome
from app.storage.db import connect
from app.storage.pipeline import insert_alert, set_order_record
from app.storage.queries import get_latest_alert, list_alerts, list_daily_intakes
from tests.storage.demo import DEMO

PID = "NS01"
BREAKFAST = "NS01_2026-12-05_breakfast"
DINNER = "NS01_2026-12-05_dinner"
FIRST_ORDER_DAY = date(2026, 11, 28)
NOW = datetime(2026, 12, 5, 12, 30, 15, 123456)


class LevelEngine(FakeNutritionEngine):
    """`evaluate_alert`가 정한 수준을 돌려주고 받은 이력·날짜를 기록하는 테스트용 엔진."""

    def __init__(self, level: AlertLevel = AlertLevel.NONE) -> None:
        self.level = level
        self.calls: list[tuple[tuple[DailyIntake, ...], AlertRules, date]] = []

    def evaluate_alert(
        self, history: tuple[DailyIntake, ...], rules: AlertRules, on: date
    ) -> AlertResult:
        self.calls.append((history, rules, on))
        base = super().evaluate_alert(history, rules, on)
        nutrients = () if self.level == AlertLevel.NONE else (Nutrient.ENERGY,)
        return replace(base, level=self.level, nutrients=nutrients)


@pytest.fixture
def conn(service_db: Path) -> Iterator[sqlite3.Connection]:
    with connect(service_db) as connection:
        yield connection


def _record(conn: sqlite3.Connection, order_id: str, energy: float, protein: float) -> None:
    set_order_record(
        conn,
        order_id,
        record_status=RecordStatus.RECORDED,
        energy_kcal_est=energy,
        protein_g_est=protein,
        incomplete=False,
        staff_zero_reason=None,
    )


def _set_status(conn: sqlite3.Connection, order_id: str, status: RecordStatus) -> None:
    set_order_record(
        conn,
        order_id,
        record_status=status,
        energy_kcal_est=None,
        protein_g_est=None,
        incomplete=False,
        staff_zero_reason=None,
    )


def _d0_row(conn: sqlite3.Connection):
    rows = list_daily_intakes(conn, PID, DEMO, DEMO)
    assert len(rows) == 1
    return rows[0]


# 일별 섭취 upsert --------------------------------------------------------------


def test_apply_meal_outcome_upserts_daily_intake_then_updates_same_row(conn):
    engine = LevelEngine()
    _record(conn, BREAKFAST, 500.0, 20.0)
    apply_meal_outcome(conn, BREAKFAST, engine=engine, now=NOW)

    first = _d0_row(conn)
    assert first.energy_kcal == pytest.approx(500.0)
    assert first.recorded_meals == 1
    assert first.unrecorded_meals == 1  # 저녁 not_recorded
    assert first.npo_meals == 1

    _record(conn, DINNER, 400.0, 15.0)
    apply_meal_outcome(conn, DINNER, engine=engine, now=NOW)

    second = _d0_row(conn)
    assert second.energy_kcal == pytest.approx(900.0)
    assert second.protein_g == pytest.approx(35.0)
    assert second.recorded_meals == 2
    assert second.unrecorded_meals == 0


def test_apply_meal_outcome_excludes_pending_meal_from_aggregation(conn):
    """교체로 `pending`이 된 같은 날 끼니는 집계에서 빠진다(스펙 리뷰 Note 2)."""
    engine = LevelEngine()
    _record(conn, BREAKFAST, 500.0, 20.0)
    apply_meal_outcome(conn, BREAKFAST, engine=engine, now=NOW)
    _set_status(conn, BREAKFAST, RecordStatus.PENDING)  # 기준 사진 교체로 다시 분석 대기
    _record(conn, DINNER, 400.0, 15.0)

    apply_meal_outcome(conn, DINNER, engine=engine, now=NOW)

    row = _d0_row(conn)
    assert row.energy_kcal == pytest.approx(400.0)
    assert row.recorded_meals == 1
    assert row.unrecorded_meals == 0


def test_apply_meal_outcome_evaluates_with_daily_rows_history(conn):
    engine = LevelEngine()
    _record(conn, BREAKFAST, 500.0, 20.0)

    apply_meal_outcome(conn, BREAKFAST, engine=engine, now=NOW)

    history, rules, on = engine.calls[-1]
    assert on == DEMO
    assert rules == AlertRules()
    assert history[0].on == FIRST_ORDER_DAY
    assert history[-1].on == DEMO
    assert history[-1].energy_kcal == pytest.approx(500.0)  # 그날은 방금 저장한 행


# 판정 저장·상승 ----------------------------------------------------------------


def test_apply_meal_outcome_rose_when_level_goes_up(conn):
    _record(conn, BREAKFAST, 100.0, 5.0)

    result = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(AlertLevel.WARNING), now=NOW)

    outcome = result.value
    assert isinstance(outcome, MealOutcome)
    assert outcome.patient_id == PID
    assert outcome.day == DEMO
    assert outcome.level == AlertLevel.WARNING
    assert outcome.previous_level == AlertLevel.NONE  # 삽입 전 최신(시드 D-1) 수준
    assert outcome.rose is True
    latest = get_latest_alert(conn, PID, DEMO)
    assert latest is not None
    assert latest.alert_id == outcome.alert_id
    assert latest.level == AlertLevel.WARNING

    names = [event.name for event in result.events]
    assert names == ["intake.updated", "alert.changed"]
    intake_event, alert_event = result.events
    assert dict(intake_event.data) == {
        "patient_id": PID,
        "meal_order_id": BREAKFAST,
        "date": "2026-12-05",
        "at": latest.evaluated_at,
    }
    assert dict(alert_event.data) == {
        "patient_id": PID,
        "alert_id": outcome.alert_id,
        "level": "warning",
        "previous_level": "none",
        "at": latest.evaluated_at,
    }


def test_apply_meal_outcome_same_level_inserts_alert_without_alert_changed(conn):
    before = len(list_alerts(conn, PID, DEMO, DEMO))
    _record(conn, BREAKFAST, 500.0, 20.0)

    result = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(AlertLevel.NONE), now=NOW)

    assert len(list_alerts(conn, PID, DEMO, DEMO)) == before + 1
    assert result.value.rose is False
    assert result.value.previous_level == AlertLevel.NONE
    assert [event.name for event in result.events] == ["intake.updated"]


def test_apply_meal_outcome_level_drop_is_changed_but_not_rose(conn):
    _record(conn, BREAKFAST, 100.0, 5.0)
    apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(AlertLevel.WARNING), now=NOW)
    _record(conn, DINNER, 600.0, 25.0)

    result = apply_meal_outcome(conn, DINNER, engine=LevelEngine(AlertLevel.CAUTION), now=NOW)

    assert result.value.previous_level == AlertLevel.WARNING
    assert result.value.rose is False
    assert [event.name for event in result.events] == ["intake.updated", "alert.changed"]


def test_apply_meal_outcome_without_previous_alert_has_none_previous(conn):
    conn.execute("DELETE FROM alerts WHERE patient_id = ?", (PID,))
    _record(conn, BREAKFAST, 100.0, 5.0)

    result = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(AlertLevel.CAUTION), now=NOW)

    assert result.value.previous_level is None
    assert result.value.rose is True
    alert_event = result.events[-1]
    assert alert_event.name == "alert.changed"
    assert alert_event.data["previous_level"] is None


def test_apply_meal_outcome_first_none_alert_is_not_a_change(conn):
    """이전 판정이 없을 때 `None`은 `none`과 같은 순위라 `none` 판정은 상승·변화가 아니다."""
    conn.execute("DELETE FROM alerts WHERE patient_id = ?", (PID,))
    _record(conn, BREAKFAST, 500.0, 20.0)

    result = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(AlertLevel.NONE), now=NOW)

    assert result.value.previous_level is None
    assert result.value.rose is False
    assert [event.name for event in result.events] == ["intake.updated"]


def test_apply_meal_outcome_unknown_order_raises_lookup_error(conn):
    with pytest.raises(LookupError):
        apply_meal_outcome(conn, "NS01_2099-01-01_breakfast", engine=LevelEngine(), now=NOW)


# alert_id·evaluated_at -----------------------------------------------------------


def test_apply_meal_outcome_alert_ids_increase_and_skip_seed_ids(conn):
    engine = LevelEngine()
    _record(conn, BREAKFAST, 500.0, 20.0)
    first = apply_meal_outcome(conn, BREAKFAST, engine=engine, now=NOW).value
    _record(conn, DINNER, 400.0, 15.0)
    second = apply_meal_outcome(conn, DINNER, engine=engine, now=NOW).value

    assert first.alert_id == "alert_NS01_2026-12-05_000001"
    assert second.alert_id == "alert_NS01_2026-12-05_000002"
    latest = get_latest_alert(conn, PID, DEMO)
    assert latest is not None and latest.alert_id == second.alert_id


def test_apply_meal_outcome_evaluated_at_uses_day_with_app_time(conn):
    _record(conn, BREAKFAST, 500.0, 20.0)
    outcome = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(), now=NOW).value

    latest = get_latest_alert(conn, PID, DEMO)
    assert latest is not None and latest.alert_id == outcome.alert_id
    assert latest.evaluated_at == "2026-12-05T12:30:15.123456"


def test_apply_meal_outcome_after_seed_format_alert_on_same_day(conn):
    """같은 날 시드 형식 판정(`day`T23:59:59)이 있고 앱 시각이 더 이를 때."""
    seed_alert = LevelEngine().evaluate_alert((), AlertRules(), DEMO)
    insert_alert(conn, "alert_NS01_2026-12-05", PID, "2026-12-05T23:59:59", seed_alert)
    _record(conn, BREAKFAST, 500.0, 20.0)

    outcome = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(), now=NOW).value

    latest = get_latest_alert(conn, PID, DEMO)
    assert latest is not None and latest.alert_id == outcome.alert_id
    assert latest.evaluated_at == "2026-12-05T23:59:59.000001"
    assert outcome.alert_id == "alert_NS01_2026-12-05_000001"


def test_apply_meal_outcome_caps_evaluated_at_at_end_of_day(conn):
    """이전 판정이 `day`T23:59:59.999999면 시각을 고정하고 seq로 최신이 된다."""
    prior = LevelEngine().evaluate_alert((), AlertRules(), DEMO)
    insert_alert(conn, "alert_NS01_2026-12-05_000001", PID, "2026-12-05T23:59:59.999999", prior)
    _record(conn, BREAKFAST, 500.0, 20.0)

    outcome = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(), now=NOW).value

    assert outcome.alert_id == "alert_NS01_2026-12-05_000002"
    latest = get_latest_alert(conn, PID, DEMO)
    assert latest is not None and latest.alert_id == outcome.alert_id
    assert latest.evaluated_at == "2026-12-05T23:59:59.999999"


def test_apply_meal_outcome_when_app_clock_is_next_day(conn):
    """앱 시계가 자정을 넘겨도 판정일은 끼니 날짜다."""
    _record(conn, BREAKFAST, 500.0, 20.0)
    next_day = datetime(2026, 12, 6, 0, 0, 5, 42)

    outcome = apply_meal_outcome(conn, BREAKFAST, engine=LevelEngine(), now=next_day).value

    assert outcome.day == DEMO
    latest = get_latest_alert(conn, PID, DEMO)
    assert latest is not None and latest.alert_id == outcome.alert_id
    assert latest.evaluated_at == "2026-12-05T00:00:05.000042"
