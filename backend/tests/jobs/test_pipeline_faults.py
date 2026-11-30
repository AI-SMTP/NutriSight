"""처리 단계의 예상 밖 예외와 고장 주입 테스트 (스펙 3.6 예상 밖 예외, 고장 주입 표, G4·G5).

`envs(...)`가 런타임을 만들 때 DB의 사진마다 빈 자리표시 파일을 쓰므로, 파일 누락·경로 이탈은
런타임을 만든 뒤 주입한다.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from functools import partial
from pathlib import Path

import pytest

from app.jobs import pipeline as pipeline_module
from app.jobs.pipeline import process_photo
from app.nutrition.types import AlertLevel, MealType
from app.services.meal_actions import retry_photo
from app.services.meals import register_baseline
from app.storage.db import connect
from app.storage.photos import new_photo_id
from tests.jobs.support import (
    TIMEOUT,
    LevelEngine,
    PipelineEnv,
    PipelineEnvs,
    ScriptedEstimator,
    add_post_photo,
    fetch_one,
    order_record,
    photo_state,
)
from tests.storage.demo import DEMO


async def _run(photo_id: str, env: PipelineEnv) -> None:
    await asyncio.wait_for(process_photo(photo_id, deps=env.deps), TIMEOUT)


def _file_path(db: Path, photo_id: str) -> str:
    return fetch_one(db, "SELECT file_path FROM photos WHERE photo_id = ?", (photo_id,))[0]


def _baseline_id(db: Path, photo_id: str) -> str:
    row = fetch_one(
        db,
        "SELECT mp.baseline_photo_id FROM photos p "
        "JOIN meal_plans mp ON mp.meal_plan_id = p.meal_plan_id WHERE p.photo_id = ?",
        (photo_id,),
    )
    return row[0]


def _set_file_path(db: Path, photo_id: str, file_path: str) -> None:
    with connect(db) as conn:
        conn.execute("UPDATE photos SET file_path = ? WHERE photo_id = ?", (file_path, photo_id))


# 파일 누락 --------------------------------------------------------------------


async def test_missing_post_file_fails_intake_then_retry_after_restore_finishes_done(
    envs: PipelineEnvs, service_db: Path, isolated_var_dir: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)
    post_file = isolated_var_dir / _file_path(service_db, photo_id)
    content = post_file.read_bytes()
    post_file.unlink()

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error is not None and error.startswith("intake: ")
    assert order_record(service_db)["record_status"] == "failed"
    assert estimator.calls == []

    post_file.write_bytes(content)
    with connect(service_db) as conn:
        retry_photo(conn, photo_id, now=env.runtime.clock.now())
    await _run(photo_id, env)

    assert photo_state(service_db, photo_id) == ("done", "alert", "no_change", None)
    assert order_record(service_db)["record_status"] == "recorded"
    assert len(estimator.calls) == 1


async def test_missing_baseline_file_fails_intake_without_estimating(
    envs: PipelineEnvs, service_db: Path, isolated_var_dir: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)
    baseline_id = _baseline_id(service_db, photo_id)
    (isolated_var_dir / _file_path(service_db, baseline_id)).unlink()

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error is not None and error.startswith("intake: ")
    assert estimator.calls == []


# 경로 이탈 --------------------------------------------------------------------


@pytest.mark.parametrize("which", ["post", "baseline"])
async def test_file_path_outside_photos_dir_fails_intake_without_access(
    envs: PipelineEnvs, service_db: Path, isolated_var_dir: Path, which: str
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)
    # 실제로 있는 파일이라도 `photos_dir` 밖이면 실패해야 한다.
    outside = isolated_var_dir / "outside.jpg"
    outside.write_bytes(b"secret")
    target_id = photo_id if which == "post" else _baseline_id(service_db, photo_id)
    _set_file_path(service_db, target_id, "photos/../outside.jpg")

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error is not None and error.startswith("intake: ")
    assert estimator.calls == []


@pytest.mark.parametrize("kind", ["symlink", "absolute"])
async def test_post_path_escaping_via_symlink_or_absolute_path_fails_intake(
    envs: PipelineEnvs, service_db: Path, isolated_var_dir: Path, kind: str
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)
    outside = isolated_var_dir.parent / "outside.jpg"
    outside.write_bytes(b"secret")
    if kind == "symlink":
        # `photos_dir` 안의 링크라도 가리키는 곳이 밖이면 실패해야 한다.
        link = isolated_var_dir / _file_path(service_db, photo_id)
        link.unlink()
        link.symlink_to(outside)
    else:
        _set_file_path(service_db, photo_id, str(outside))

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error is not None and "outside photos dir" in error
    assert estimator.calls == []


# 추정기의 예상 밖 예외 ------------------------------------------------------------


async def test_estimator_runtime_error_fails_intake_without_auto_retry(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([RuntimeError("boom")])
    env = envs(estimator=estimator, auto_retries=1)

    await _run(photo_id, env)

    assert photo_state(service_db, photo_id) == (
        "failed",
        "intake",
        None,
        "intake: RuntimeError: boom",
    )
    assert order_record(service_db)["record_status"] == "failed"
    assert len(estimator.calls) == 1


async def test_cancellation_is_not_caught_and_photo_stays_analyzing(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    estimator = ScriptedEstimator(gate=gate)
    env = envs(estimator=estimator)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await asyncio.wait_for(estimator.entered.wait(), TIMEOUT)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, TIMEOUT)

    assert photo_state(service_db, photo_id) == ("analyzing", "intake", None, None)


async def test_unexpected_error_finishing_recommendation_fails_recommendation_stage(
    envs: PipelineEnvs, service_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo_id = add_post_photo(service_db)
    env = envs(engine=LevelEngine(AlertLevel.WARNING))

    def broken_finish(*args: object, **kwargs: object) -> object:
        raise RuntimeError("finish exploded")

    monkeypatch.setattr(pipeline_module, "finish_recommendation", broken_finish)

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "recommendation")
    assert error == "recommendation: RuntimeError: finish exploded"


async def test_baseline_swap_then_unexpected_estimator_error_writes_nothing(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    estimator = ScriptedEstimator([RuntimeError("late boom")], gate=gate)
    env = envs(estimator=estimator)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await asyncio.wait_for(estimator.entered.wait(), TIMEOUT)
    swap = partial(
        register_baseline,
        on=DEMO,
        meal=MealType.BREAKFAST,
        photo_id=new_photo_id(),
        now=env.runtime.clock.now(),
    )
    await env.runtime.writer.run_write(swap)
    gate.set()
    await asyncio.wait_for(task, TIMEOUT)

    assert photo_state(service_db, photo_id) == ("queued", None, None, None)
    assert order_record(service_db)["record_status"] == "pending"


# 실패 처리 쓰기의 실패 ------------------------------------------------------------


async def test_failure_write_failure_logs_error_and_leaves_photo_analyzing(
    envs: PipelineEnvs,
    service_db: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    photo_id = add_post_photo(service_db)
    env = envs(estimator=ScriptedEstimator([RuntimeError("boom")]))

    def broken_failure(*args: object, **kwargs: object) -> object:
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(pipeline_module, "record_failure", broken_failure)

    with caplog.at_level(logging.ERROR, logger="app.jobs.pipeline"):
        await _run(photo_id, env)

    assert photo_state(service_db, photo_id) == ("analyzing", "intake", None, None)
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert any(photo_id in r.getMessage() for r in errors)
