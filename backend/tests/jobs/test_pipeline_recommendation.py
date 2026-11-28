"""사진 처리 단계의 추천 단계 테스트 (스펙 3.6 6단계, 경고 상승 훅 호출 위치, G5).

판정이 오르는 테스트용 엔진(`warning`)으로 판단 가능 사진을 처리한다. NS01의 시드 최신 판정은
D-1 `none`이라 첫 T3 판정(`alert_NS01_2026-12-05_000001`)이 상승 판정이다.
"""

from __future__ import annotations

import asyncio
import logging
from functools import partial
from pathlib import Path

import pytest

from app.jobs.pipeline import process_photo
from app.nutrition.types import AlertLevel, MealType
from app.recommender.generator_types import GenerationError
from app.services.meals import register_baseline
from app.storage.db import connect
from app.storage.photos import new_photo_id
from tests.jobs.support import (
    PID,
    ROSE_ALERT_ID,
    TIMEOUT,
    LevelEngine,
    PipelineEnvs,
    add_post_photo,
    card_rows,
    order_record,
    photo_state,
    wait_set,
)
from tests.services.generation import RecordingLocks, ScriptedGenerator
from tests.storage.demo import DEMO
from tests.storage.rows import insert_alert

ANALYZING = ("analyzing", "intake", None)
WAITING = ("analyzing", "recommendation", None)
DONE = ("done", "recommendation", "warning_raised")
DROP_ALERT_ID = "alert_NS01_2026-12-05_000099"


def _rising_env(envs: PipelineEnvs, **kwargs: object):
    return envs(engine=LevelEngine(AlertLevel.WARNING), **kwargs)  # type: ignore[arg-type]


def _insert_drop_alert(db: Path) -> None:
    """상승 판정보다 늦은 `none` 판정(하락)을 직접 넣는다."""
    with connect(db) as conn:
        insert_alert(
            conn,
            alert_id=DROP_ALERT_ID,
            patient_id=PID,
            evaluated_at="2026-12-05T23:00:00.000000",
            level="none",
            basis_period="2026-11-29~2026-12-05",
            nutrients="[]",
        )


async def test_rise_waits_for_hook_then_finishes_done(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    generator = ScriptedGenerator()
    env = _rising_env(envs, generator=generator)

    await asyncio.wait_for(process_photo(photo_id, deps=env.deps), TIMEOUT)

    assert env.photo_states(photo_id) == [ANALYZING, WAITING, DONE]
    assert photo_state(service_db, photo_id) == ("done", "recommendation", "warning_raised", None)
    assert order_record(service_db)["record_status"] == "recorded"
    cards = card_rows(service_db)
    assert len(cards) == 1
    assert cards[0][1:] == (ROSE_ALERT_ID, "active")
    assert len(generator.calls) == 1


async def test_rise_record_is_recorded_while_waiting_for_hook(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    env = _rising_env(envs, generator=generator)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(generator.entered)

    assert photo_state(service_db, photo_id) == ("analyzing", "recommendation", None, None)
    assert order_record(service_db)["record_status"] == "recorded"
    gate.set()
    await asyncio.wait_for(task, TIMEOUT)
    assert photo_state(service_db, photo_id)[0] == "done"


async def test_generator_failure_saves_failed_card_and_photo_done(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    env = _rising_env(envs, generator=ScriptedGenerator(error=GenerationError("llm down")))

    await asyncio.wait_for(process_photo(photo_id, deps=env.deps), TIMEOUT)

    assert env.photo_states(photo_id)[-1] == DONE
    assert [card[2] for card in card_rows(service_db)] == ["failed"]


async def test_hook_exception_logs_error_and_photo_done(
    envs: PipelineEnvs, service_db: Path, caplog: pytest.LogCaptureFixture
) -> None:
    photo_id = add_post_photo(service_db)
    env = _rising_env(envs, generator=ScriptedGenerator(error=RuntimeError("hook broke")))

    with caplog.at_level(logging.ERROR):
        await asyncio.wait_for(process_photo(photo_id, deps=env.deps), TIMEOUT)

    assert photo_state(service_db, photo_id) == ("done", "recommendation", "warning_raised", None)
    assert card_rows(service_db) == []
    assert any(r.levelno == logging.ERROR and photo_id in r.getMessage() for r in caplog.records)


# 경고 상승 경합 ---------------------------------------------------------------


async def test_drop_saved_while_hook_waits_links_card_to_drop(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    locks = RecordingLocks()
    env = _rising_env(envs, locks=locks)

    lock = locks.get(PID)  # 훅의 생성 서비스가 잠금 앞에서 기다리게 한다
    await lock.acquire()
    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(locks.second_request)
    _insert_drop_alert(service_db)
    lock.release()
    await asyncio.wait_for(task, TIMEOUT)

    cards = card_rows(service_db)
    assert len(cards) == 1
    assert cards[0][1] == DROP_ALERT_ID
    assert photo_state(service_db, photo_id)[:3] == DONE


async def test_drop_saved_while_generator_waits_links_card_to_read_alert(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    env = _rising_env(envs, generator=generator)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(generator.entered)
    _insert_drop_alert(service_db)
    gate.set()
    await asyncio.wait_for(task, TIMEOUT)

    cards = card_rows(service_db)
    assert len(cards) == 1
    assert cards[0][1] == ROSE_ALERT_ID
    assert photo_state(service_db, photo_id)[:3] == DONE


# 작업 토큰 -------------------------------------------------------------------


async def test_baseline_swap_while_hook_waits_leaves_photo_queued(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    env = _rising_env(envs, generator=generator)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(generator.entered)
    fn = partial(
        register_baseline,
        on=DEMO,
        meal=MealType.BREAKFAST,
        photo_id=new_photo_id(),
        now=env.runtime.clock.now(),
    )
    await env.runtime.writer.run_write(fn)
    gate.set()
    await asyncio.wait_for(task, TIMEOUT)

    assert photo_state(service_db, photo_id) == ("queued", None, None, None)
    assert env.photo_states(photo_id)[-1] == ("queued", None, None)
    assert len(card_rows(service_db)) == 1  # 이미 커밋된 상승의 카드는 생긴다
