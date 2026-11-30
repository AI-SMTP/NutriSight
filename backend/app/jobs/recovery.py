"""추천 누락 복구 `recover_pending_rises` (스펙 3.7a).

판정 커밋과 경고 상승 훅 사이에 서버가 꺼지거나 훅이 예외로 끝나면 다음 판정의 이전 수준이 이미
올라가 있어 훅이 다시 불리지 않는다. 스키마를 바꾸지 않고 판정·추천 행으로 그 상태를 찾아 훅을
다시 부른다. lifespan이 사진 복구 뒤, 워커 시작 전에 한 번 부른다(요청·워커·훅 태스크와 경합
없음).

- **T3 판정**: `alert_id`가 `alert_<patient_id>_<YYYY-MM-DD>_<6자리>`인 판정. 시드 판정은 대상이
  아니다.
- 판정 순서는 `(evaluated_at, alert_id)` 오름차순이고 시연일 이하 판정만 본다.
- 가장 최근 T3 상승 판정 `R`에 대해, `R` 또는 그 뒤 판정을 가리키는 카드(상태 무관)가 있으면
  처리된 것이다. 없으면 `on_alert_evaluated(patient_id, P.level, R.alert_id)`를 앱 소유 태스크로
  띄운다(`P`는 `R` 바로 앞 판정, 없으면 `None`). 이후 하락 판정이 있어도 다시 부른다.
"""

from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

from app.nutrition.types import AlertLevel, is_rise
from app.services.generation import RecommendationDeps, on_alert_evaluated
from app.services.unit_of_work import run_in_db
from app.storage import pipeline, queries
from app.storage.records import AlertRow

logger = logging.getLogger(__name__)

__all__ = ["PendingRise", "find_pending_rises", "is_t3_alert_id", "recover_pending_rises"]

# `\d`는 유니코드 숫자도 받으므로 `count_t3_alerts`의 GLOB `[0-9]`와 같게 ASCII 숫자만 쓴다.
_T3_SUFFIX = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{6}")


@dataclass(frozen=True)
class PendingRise:
    """훅을 다시 불러야 하는 상승 판정 `R`과 바로 앞 판정의 수준."""

    patient_id: str
    previous_level: AlertLevel | None  # `R` 바로 앞 판정의 수준. 앞 판정이 없으면 None
    alert_id: str  # `R`


def is_t3_alert_id(alert_id: str, patient_id: str) -> bool:
    """`alert_id`가 그 환자의 T3 판정 ID(`alert_<patient_id>_<YYYY-MM-DD>_<6자리>`)인가."""
    prefix = f"alert_{patient_id}_"
    if not alert_id.startswith(prefix):
        return False
    return _T3_SUFFIX.fullmatch(alert_id, len(prefix)) is not None


def _latest_t3_rise(patient_id: str, alerts: Sequence[AlertRow]) -> PendingRise | None:
    """판정 순서로 정렬된 `alerts`에서 가장 최근 T3 상승 판정 `R`과 바로 앞 판정의 수준."""
    for index in range(len(alerts) - 1, -1, -1):
        current = alerts[index]
        previous_level = alerts[index - 1].level if index > 0 else None
        if is_rise(previous_level, current.level) and is_t3_alert_id(current.alert_id, patient_id):
            return PendingRise(patient_id, previous_level, current.alert_id)
    return None


def find_pending_rises(conn: sqlite3.Connection, on: date) -> tuple[PendingRise, ...]:
    """시연일 `on` 이하 판정 기준으로 처리되지 않은 상승 판정을 환자 순으로 찾는다.

    `mode="snapshot"` 연결에서 불러야 판정·카드 읽기가 서로 일치한다.
    """
    found: list[PendingRise] = []
    for patient in queries.list_patients(conn):
        pid = patient.patient_id
        rise = _latest_t3_rise(pid, queries.list_alerts(conn, pid, date.min, on))
        if rise is not None and not pipeline.has_card_since_alert(conn, pid, rise.alert_id):
            found.append(rise)
    return tuple(found)


def _find_with_demo_date(conn: sqlite3.Connection) -> tuple[PendingRise, ...]:
    return find_pending_rises(conn, queries.get_demo_date(conn))


async def _run_hook(rise: PendingRise, deps: RecommendationDeps) -> None:
    """훅을 부른다. 예외는 ERROR 로그로 남기고 올리지 않는다(다음 시작 때 다시 시도한다)."""
    try:
        await on_alert_evaluated(rise.patient_id, rise.previous_level, rise.alert_id, deps=deps)
    except Exception:
        logger.exception("추천 누락 복구 훅이 실패했다: %s (%s)", rise.patient_id, rise.alert_id)


async def recover_pending_rises(deps: RecommendationDeps) -> tuple[PendingRise, ...]:
    """처리되지 않은 T3 상승 판정마다 경고 상승 훅을 앱 소유 태스크로 띄우고 그 목록을 돌려준다.

    훅 태스크의 시작·완료를 기다리지 않는다. 런타임이 닫혔으면 `RuntimeClosedError`를 올린다.
    """
    pending = await asyncio.to_thread(
        run_in_db, deps.db_path, _find_with_demo_date, mode="snapshot"
    )
    for rise in pending:
        deps.runtime.tasks.spawn(_run_hook(rise, deps))
    if pending:
        logger.info("추천 누락 복구: 훅 %d개를 다시 띄웠다", len(pending))
    return pending
