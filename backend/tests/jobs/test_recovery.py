"""추천 누락 복구 `recover_pending_rises` 테스트 (스펙 3.7a 검증 표).

판정·추천 행은 시드 DB 복사본에 직접 넣고, 복구가 띄운 훅 태스크는 `env.drain()`으로 기다린다.
NS01의 시드 판정은 모두 `none`이고 시드에는 추천 카드가 없다.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import pytest

from app.jobs.recovery import PendingRise, is_t3_alert_id, recover_pending_rises
from app.jobs.runner import IntakeJobRunner
from app.nutrition.types import AlertLevel
from app.storage.db import connect
from tests.jobs.support import (
    PID,
    TIMEOUT,
    LevelEngine,
    PipelineEnv,
    PipelineEnvs,
    add_post_photo,
    card_rows,
    fetch_all,
    photo_state,
    wait_set,
)
from tests.services.generation import ScriptedGenerator
from tests.storage.rows import insert_alert, insert_recommendation

SEED_LATEST = "alert_NS01_2026-12-04"
RISE = "alert_NS01_2026-12-05_000001"
SECOND = "alert_NS01_2026-12-05_000002"
THIRD = "alert_NS01_2026-12-05_000003"


def _add_alert(db: Path, alert_id: str, evaluated_at: str, level: str) -> None:
    with connect(db) as conn:
        insert_alert(
            conn,
            alert_id=alert_id,
            patient_id=PID,
            evaluated_at=evaluated_at,
            level=level,
            nutrients="[]" if level == "none" else '["energy"]',
        )


def _add_card(db: Path, alert_id: str | None, *, status: str, modified_by: str = "agent") -> None:
    with connect(db) as conn:
        insert_recommendation(
            conn,
            recommendation_id=f"rec_test_{status}",
            patient_id=PID,
            alert_id=alert_id,
            last_modified_by=modified_by,
            created_at="2026-12-05T09:30:00.000000",
            updated_at="2026-12-05T09:30:00.000000",
            status=status,
        )


def _all_cards(db: Path) -> list[tuple[object, ...]]:
    return fetch_all(db, "SELECT patient_id, alert_id, status FROM recommendations")


async def _recover(env: PipelineEnv) -> tuple[PendingRise, ...]:
    """복구를 실행하고 띄운 훅 태스크가 끝나기를 기다린다."""
    pending = await asyncio.wait_for(recover_pending_rises(env.deps.recommendation_deps), TIMEOUT)
    await env.drain()
    return pending


# 스펙 3.7a 검증 표 -------------------------------------------------------------


async def test_rise_without_hook_creates_card_for_latest_alert(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, AlertLevel.NONE, RISE),)
    cards = card_rows(service_db)
    assert [(alert_id, status) for _, alert_id, status in cards] == [(RISE, "active")]


async def test_rise_then_same_level_alert_links_card_to_later_alert(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    _add_alert(service_db, SECOND, "2026-12-05T10:00:00", "warning")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, AlertLevel.NONE, RISE),)
    assert [(a, s) for _, a, s in card_rows(service_db)] == [(SECOND, "active")]


async def test_rerun_after_card_created_creates_no_new_card(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    _add_alert(service_db, SECOND, "2026-12-05T10:00:00", "warning")
    first = envs()
    await _recover(first)
    cards = card_rows(service_db)
    assert len(cards) == 1
    generator = ScriptedGenerator()
    second = envs(generator=generator)

    pending = await _recover(second)

    assert pending == ()
    assert card_rows(service_db) == cards
    assert generator.calls == []


async def test_rise_then_drop_creates_card_for_dropped_alert(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    _add_alert(service_db, SECOND, "2026-12-05T10:00:00", "none")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, AlertLevel.NONE, RISE),)
    assert [(a, s) for _, a, s in card_rows(service_db)] == [(SECOND, "active")]


@pytest.mark.parametrize("linked", [RISE, SECOND])
async def test_confirmed_manual_card_after_rise_counts_as_handled(
    envs: PipelineEnvs, service_db: Path, linked: str
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    _add_alert(service_db, SECOND, "2026-12-05T10:00:00", "warning")
    _add_card(service_db, linked, status="confirmed", modified_by="doctor")
    before = card_rows(service_db)
    generator = ScriptedGenerator()
    env = envs(generator=generator)

    pending = await _recover(env)

    assert pending == ()
    assert card_rows(service_db) == before
    assert generator.calls == []


async def test_hook_failure_is_retried_on_next_run(
    envs: PipelineEnvs, service_db: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    broken = envs(generator=ScriptedGenerator(error=RuntimeError("generator exploded")))

    with caplog.at_level(logging.ERROR, logger="app.jobs.recovery"):
        first = await _recover(broken)

    assert first == (PendingRise(PID, AlertLevel.NONE, RISE),)
    assert card_rows(service_db) == []
    assert any(
        r.levelno == logging.ERROR and RISE in r.getMessage() and r.exc_info for r in caplog.records
    )

    healthy = envs()
    second = await _recover(healthy)

    assert second == first
    assert [(a, s) for _, a, s in card_rows(service_db)] == [(RISE, "active")]


async def test_seed_alerts_only_create_no_card_even_with_seed_rise(
    envs: PipelineEnvs, service_db: Path
) -> None:
    with connect(service_db) as conn:
        conn.execute(
            "UPDATE alerts SET level = 'warning', nutrients = '[\"energy\"]' WHERE alert_id = ?",
            (SEED_LATEST,),
        )
    generator = ScriptedGenerator()
    env = envs(generator=generator)

    pending = await _recover(env)

    assert pending == ()
    assert _all_cards(service_db) == []
    assert generator.calls == []


# 판별 규칙 세부 ---------------------------------------------------------------


async def test_failed_card_for_rise_counts_as_handled(envs: PipelineEnvs, service_db: Path) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    _add_card(service_db, RISE, status="failed")
    env = envs()

    assert await _recover(env) == ()


async def test_card_linked_to_earlier_alert_does_not_count_as_handled(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "caution")
    _add_card(service_db, SEED_LATEST, status="superseded")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, AlertLevel.NONE, RISE),)
    assert sorted(a for _, a, s in card_rows(service_db) if s == "active") == [RISE]


async def test_uses_most_recent_t3_rise_and_its_previous_level(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "caution")
    _add_card(service_db, RISE, status="active")
    _add_alert(service_db, SECOND, "2026-12-05T10:00:00", "warning")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, AlertLevel.CAUTION, SECOND),)
    assert sorted(a for _, a, s in card_rows(service_db) if s == "active") == [SECOND]


async def test_ties_on_evaluated_at_are_ordered_by_alert_id(
    envs: PipelineEnvs, service_db: Path
) -> None:
    # 같은 시각이면 alert_id 순서다: RISE(caution) → SECOND(warning) → 상승은 SECOND.
    _add_alert(service_db, SECOND, "2026-12-05T09:00:00", "warning")
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "caution")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, AlertLevel.CAUTION, SECOND),)


async def test_rise_without_previous_alert_passes_none(
    envs: PipelineEnvs, service_db: Path
) -> None:
    with connect(service_db) as conn:
        conn.execute("DELETE FROM alerts WHERE patient_id = ?", (PID,))
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "caution")
    env = envs()

    pending = await _recover(env)

    assert pending == (PendingRise(PID, None, RISE),)
    assert [(a, s) for _, a, s in card_rows(service_db)] == [(RISE, "active")]


async def test_alerts_after_demo_date_are_ignored(envs: PipelineEnvs, service_db: Path) -> None:
    _add_alert(service_db, "alert_NS01_2026-12-06_000001", "2026-12-06T09:00:00", "warning")
    env = envs()

    assert await _recover(env) == ()
    assert card_rows(service_db) == []


async def test_non_rising_t3_alert_is_not_recovered(envs: PipelineEnvs, service_db: Path) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "none")
    env = envs()

    assert await _recover(env) == ()


async def test_recover_does_not_wait_for_hooks_to_start(
    envs: PipelineEnvs, service_db: Path
) -> None:
    _add_alert(service_db, RISE, "2026-12-05T09:00:00", "warning")
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    env = envs(generator=generator)

    pending = await asyncio.wait_for(recover_pending_rises(env.deps.recommendation_deps), TIMEOUT)

    assert pending == (PendingRise(PID, AlertLevel.NONE, RISE),)
    assert generator.calls == []
    assert len(env.runtime.tasks.tasks) == 1
    gate.set()
    await env.drain()
    assert len(card_rows(service_db)) == 1


@pytest.mark.parametrize(
    ("alert_id", "expected"),
    [
        ("alert_NS01_2026-12-05_000001", True),
        ("alert_NS01_2026-12-05_123456", True),
        ("alert_NS01_2026-12-05", False),
        ("alert_NS01_2026-12-05_00001", False),
        ("alert_NS01_2026-12-05_0000012", False),
        ("alert_NS01_2026-12-05_00000a", False),
        ("alert_NS01_2026-12-05_00000\u0661", False),
        ("alert_NS02_2026-12-05_000001", False),
        ("alert_NS01_20261205_000001", False),
        ("alert_NS010_2026-12-05_000001", False),
    ],
)
def test_is_t3_alert_id(alert_id: str, expected: bool) -> None:
    assert is_t3_alert_id(alert_id, PID) is expected


# 사진 복구와 이어지는 시나리오 ---------------------------------------------------


async def test_shutdown_during_recommendation_then_recovery_creates_card(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    first = envs(engine=LevelEngine(AlertLevel.WARNING), generator=generator)
    first_runner = IntakeJobRunner(first.deps, workers=1)
    first_runner.start()
    first_runner.enqueue(photo_id)
    await wait_set(generator.entered)
    await asyncio.wait_for(first.runtime.aclose(), TIMEOUT)
    assert card_rows(service_db) == []

    second = envs()
    await asyncio.wait_for(IntakeJobRunner(second.deps, workers=1).recover(), TIMEOUT)
    pending = await _recover(second)

    assert pending == (PendingRise(PID, AlertLevel.NONE, RISE),)
    assert photo_state(service_db, photo_id) == ("done", "recommendation", "warning_raised", None)
    assert [(a, s) for _, a, s in card_rows(service_db)] == [(RISE, "active")]
