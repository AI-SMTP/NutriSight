"""끼니 기록 반영 `apply_meal_outcome` (스펙 3.5).

끼니가 기록 상태(`recorded`·`not_determinable`·`failed`)로 바뀐 같은 트랜잭션에서 부른다.
그날 일별 섭취를 다시 계산해 upsert하고, 판정 이력으로 새 판정을 넣고, 상승 여부와 이벤트를
돌려준다. 커밋·발행은 호출자(쓰기 실행기)가 맡는다.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, time

from app.events.bus import Event
from app.nutrition.types import AlertLevel, AlertRules, NutritionEngine
from app.services.clock import bump_after, format_app_timestamp
from app.services.patients import compute_daily_intake, daily_rows
from app.services.unit_of_work import WriteResult
from app.storage import pipeline
from app.storage.queries import get_latest_alert

INTAKE_UPDATED_EVENT = "intake.updated"
ALERT_CHANGED_EVENT = "alert.changed"
_ALERT_SEQ_WIDTH = 6
_END_OF_DAY = time(23, 59, 59, 999999)
_LEVEL_RANK = {AlertLevel.NONE: 0, AlertLevel.CAUTION: 1, AlertLevel.WARNING: 2}


@dataclass(frozen=True)
class MealOutcome:
    """끼니 기록 반영 결과. `previous_level`은 새 판정을 넣기 전 최신 판정 수준(없으면 None)."""

    patient_id: str
    day: date
    alert_id: str
    level: AlertLevel
    previous_level: AlertLevel | None
    rose: bool


def apply_meal_outcome(
    conn: sqlite3.Connection, meal_order_id: str, *, engine: NutritionEngine, now: datetime
) -> WriteResult[MealOutcome]:
    """그날 일별 섭취 upsert → 판정 저장 → `MealOutcome`과 이벤트 (스펙 3.5).

    `now`는 앱 시계 현재 시각이다. 발주가 없으면 `LookupError`.
    """
    key = pipeline.get_order_patient_day(conn, meal_order_id)
    if key is None:
        raise LookupError(f"발주가 없다: {meal_order_id}")
    patient_id, day = key

    intake = compute_daily_intake(conn, engine, patient_id, day)
    pipeline.upsert_daily_intake(conn, patient_id, day, intake)

    start = pipeline.first_order_date(conn, patient_id) or day
    history = daily_rows(conn, engine, patient_id, start, day)
    alert = engine.evaluate_alert(history, AlertRules(), on=day)

    previous_row = get_latest_alert(conn, patient_id, day)
    previous_level = None if previous_row is None else previous_row.level
    seq = pipeline.count_t3_alerts(conn, patient_id, day) + 1
    alert_id = f"alert_{patient_id}_{day.isoformat()}_{seq:0{_ALERT_SEQ_WIDTH}d}"
    evaluated_at = _evaluated_at(day, now, pipeline.max_evaluated_at_on(conn, patient_id, day))
    pipeline.insert_alert(conn, alert_id, patient_id, evaluated_at, alert)

    outcome = MealOutcome(
        patient_id=patient_id,
        day=day,
        alert_id=alert_id,
        level=alert.level,
        previous_level=previous_level,
        rose=_rank(alert.level) > _rank(previous_level),
    )
    return WriteResult(outcome, _events(outcome, meal_order_id, evaluated_at))


def _rank(level: AlertLevel | None) -> int:
    """`none < caution < warning` 순위. `None`은 `none`과 같다."""
    return _LEVEL_RANK[level or AlertLevel.NONE]


def _evaluated_at(day: date, now: datetime, prior_text: str | None) -> str:
    """`day` + 앱 시각의 시:분:초.µs를 그날 최대 판정 시각 + 1µs 이상으로 보정, 상한은 그날 끝.

    `prior_text`는 시드 형식(`HH:MM:SS`)과 앱 형식(`HH:MM:SS.ffffff`)을 모두 받는다.
    """
    candidate = datetime.combine(day, now.time())
    prior = datetime.fromisoformat(prior_text) if prior_text is not None else None
    value = min(bump_after(candidate, prior), datetime.combine(day, _END_OF_DAY))
    return format_app_timestamp(value)


def _events(outcome: MealOutcome, meal_order_id: str, at: str) -> tuple[Event, ...]:
    """`intake.updated`, 수준이 바뀌었으면 `alert.changed`(스펙 3.8 표)."""
    intake_event = Event(
        INTAKE_UPDATED_EVENT,
        {
            "patient_id": outcome.patient_id,
            "meal_order_id": meal_order_id,
            "date": outcome.day.isoformat(),
            "at": at,
        },
    )
    if _rank(outcome.level) == _rank(outcome.previous_level):
        return (intake_event,)
    previous = None if outcome.previous_level is None else str(outcome.previous_level)
    alert_event = Event(
        ALERT_CHANGED_EVENT,
        {
            "patient_id": outcome.patient_id,
            "alert_id": outcome.alert_id,
            "level": str(outcome.level),
            "previous_level": previous,
            "at": at,
        },
    )
    return (intake_event, alert_event)
