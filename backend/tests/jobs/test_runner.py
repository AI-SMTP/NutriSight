"""분석 작업 실행기와 재기동 사진 복구 테스트 (스펙 3.6 대기열과 워커, 3.7).

기다림은 `asyncio.Event`와 `TIMEOUT` 상한으로 하고 실제 시간 경과(sleep)에 기대지 않는다.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

import pytest

from app.intake.types import EstimationRequest
from app.jobs import runner as runner_module
from app.jobs.pipeline import process_photo
from app.jobs.runner import IntakeJobRunner
from app.nutrition.types import AlertLevel, MealType, RecordStatus
from app.services.meals import register_post_photo
from app.storage.db import connect
from app.storage.photos import new_photo_id
from app.storage.pipeline import insert_photo, set_order_photo
from app.storage.records import PhotoInsert
from tests.jobs.support import (
    ORDER_ID,
    PLAN_ID,
    SETUP_NOW,
    TIMEOUT,
    LevelEngine,
    PipelineEnv,
    PipelineEnvs,
    ScriptedEstimator,
    add_baseline,
    add_post_photo,
    alert_rows,
    daily_intake_rows,
    fetch_one,
    order_record,
    photo_state,
    slot_intakes,
    wait_set,
)
from tests.services.generation import ScriptedGenerator
from tests.storage.demo import DEMO

LUNCH_PLAN_ID = "2026-12-05_lunch_general"


def _order_id(patient_id: str, meal: str = "breakfast") -> str:
    return f"{patient_id}_2026-12-05_{meal}"


def _register_post(db: Path, patient_id: str) -> str:
    """기준 사진이 있는 D0 아침 계획에 그 환자의 식후 사진(`queued`)을 등록한다."""
    photo_id = new_photo_id()
    with connect(db) as conn:
        register_post_photo(
            conn, DEMO, MealType.BREAKFAST, patient_id, photo_id=photo_id, now=SETUP_NOW
        )
    return photo_id


def _insert_post(
    db: Path,
    order_id: str,
    *,
    status: str,
    stage: str | None = None,
    uploaded_at: str,
    plan_id: str = PLAN_ID,
    current: bool = True,
    record_status: RecordStatus = RecordStatus.PENDING,
) -> str:
    """식후 사진 행을 직접 넣는다. `current`면 발주의 현재 식후 사진으로 연결한다."""
    photo_id = new_photo_id()
    with connect(db) as conn:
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
                outcome=None,
                error="intake: old" if status == "analyzing" else None,
                uploaded_at=uploaded_at,
                updated_at=uploaded_at,
                data_source="upload",
            ),
        )
        if current:
            set_order_photo(conn, order_id, post_photo_id=photo_id, record_status=record_status)
    return photo_id


def _record_status(db: Path, order_id: str) -> str:
    return fetch_one(
        db, "SELECT record_status FROM meal_orders WHERE meal_order_id = ?", (order_id,)
    )[0]


def _updated_at(db: Path, photo_id: str) -> str:
    return fetch_one(db, "SELECT updated_at FROM photos WHERE photo_id = ?", (photo_id,))[0]


def _photo_row(db: Path, photo_id: str) -> tuple[Any, ...]:
    return tuple(fetch_one(db, "SELECT * FROM photos WHERE photo_id = ?", (photo_id,)))


async def _join(runner: IntakeJobRunner) -> None:
    await asyncio.wait_for(runner.join(), TIMEOUT)


def _runner(env: PipelineEnv, workers: int = 2) -> IntakeJobRunner:
    return IntakeJobRunner(env.deps, workers=workers)


class CountingEstimator(ScriptedEstimator):
    """동시에 실행 중인 추정 호출 수와 그 최댓값을 센다. `reached`는 `target`개가 겹치면 켜진다."""

    def __init__(self, *, gate: asyncio.Event, target: int) -> None:
        super().__init__(gate=gate)
        self.active = 0
        self.max_active = 0
        self.reached = asyncio.Event()
        self._target = target

    async def estimate(self, request: EstimationRequest) -> Any:
        self.active += 1
        self.max_active = max(self.max_active, self.active)
        if self.active >= self._target:
            self.reached.set()
        try:
            return await super().estimate(request)
        finally:
            self.active -= 1


# 대기열과 워커 -------------------------------------------------------------------


async def test_duplicate_enqueue_calls_estimator_once(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)
    runner = _runner(env, workers=2)
    runner.start()

    runner.enqueue(photo_id)
    runner.enqueue(photo_id)
    await _join(runner)

    assert len(estimator.calls) == 1
    assert photo_state(service_db, photo_id)[0] == "done"


async def test_two_workers_run_at_most_two_estimates_concurrently(
    envs: PipelineEnvs, service_db: Path
) -> None:
    add_baseline(service_db)
    photo_ids = [_register_post(service_db, pid) for pid in ("NS01", "NS02", "NS03")]
    gate = asyncio.Event()
    estimator = CountingEstimator(gate=gate, target=2)
    env = envs(estimator=estimator)
    runner = _runner(env, workers=2)
    runner.start()

    for photo_id in photo_ids:
        runner.enqueue(photo_id)
    await wait_set(estimator.reached)
    for _ in range(20):
        await asyncio.sleep(0)
    assert len(estimator.calls) == 2

    gate.set()
    await _join(runner)

    assert estimator.max_active == 2
    assert len(estimator.calls) == 3
    assert [photo_state(service_db, p)[0] for p in photo_ids] == ["done", "done", "done"]


async def test_worker_continues_after_unexpected_exception(
    envs: PipelineEnvs,
    service_db: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    add_baseline(service_db)
    broken_id = _register_post(service_db, "NS01")
    next_id = _register_post(service_db, "NS02")
    env = envs()

    async def flaky_process_photo(photo_id: str, *, deps: Any) -> None:
        if photo_id == broken_id:
            raise RuntimeError("worker boom")
        await process_photo(photo_id, deps=deps)

    monkeypatch.setattr(runner_module, "process_photo", flaky_process_photo)
    runner = _runner(env, workers=1)
    runner.start()

    with caplog.at_level(logging.ERROR, logger=runner_module.__name__):
        runner.enqueue(broken_id)
        runner.enqueue(next_id)
        await _join(runner)

    assert photo_state(service_db, next_id)[0] == "done"
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert any(broken_id in r.getMessage() for r in errors)
    assert all(not task.done() for task in runner.workers)


async def test_runtime_aclose_cancels_workers_and_leaves_photo_analyzing(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator(gate=asyncio.Event())
    env = envs(estimator=estimator)
    runner = _runner(env, workers=2)
    runner.start()
    workers = runner.workers
    assert len(workers) == 2

    runner.enqueue(photo_id)
    await wait_set(estimator.entered)
    await asyncio.wait_for(env.runtime.aclose(), TIMEOUT)

    assert all(task.cancelled() for task in workers)
    assert env.runtime.tasks.tasks == frozenset()
    assert photo_state(service_db, photo_id)[:2] == ("analyzing", "intake")


async def test_start_twice_raises(envs: PipelineEnvs) -> None:
    runner = _runner(envs(), workers=1)
    runner.start()

    with pytest.raises(RuntimeError):
        runner.start()


async def test_zero_workers_rejected(envs: PipelineEnvs) -> None:
    with pytest.raises(ValueError):
        IntakeJobRunner(envs().deps, workers=0)


# 재기동 복구 ----------------------------------------------------------------------


async def test_recover_requeues_in_progress_photos_in_uploaded_order(
    envs: PipelineEnvs, service_db: Path
) -> None:
    add_baseline(service_db)
    # 환자 순서와 다른 `uploaded_at` 순서: NS03 → NS01 → NS04 → NS02
    by_order = {
        "NS01": _insert_post(
            service_db,
            _order_id("NS01"),
            status="analyzing",
            stage=None,
            uploaded_at="2026-12-05T08:01:00.000000",
        ),
        "NS02": _insert_post(
            service_db,
            _order_id("NS02"),
            status="queued",
            uploaded_at="2026-12-05T08:03:00.000000",
        ),
        "NS03": _insert_post(
            service_db,
            _order_id("NS03"),
            status="analyzing",
            stage="intake",
            uploaded_at="2026-12-05T08:00:00.000000",
            record_status=RecordStatus.FAILED,
        ),
        "NS04": _insert_post(
            service_db,
            _order_id("NS04"),
            status="uploaded",
            uploaded_at="2026-12-05T08:02:00.000000",
        ),
    }
    tokens_before = {p: _updated_at(service_db, p) for p in by_order.values()}
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)
    runner = _runner(env, workers=1)

    queued = await asyncio.wait_for(runner.recover(), TIMEOUT)

    expected = (by_order["NS03"], by_order["NS01"], by_order["NS04"], by_order["NS02"])
    assert queued == expected
    for patient_id, photo_id in by_order.items():
        assert photo_state(service_db, photo_id) == ("queued", None, None, None)
        assert _record_status(service_db, _order_id(patient_id)) == "pending"
        assert _updated_at(service_db, photo_id) > tokens_before[photo_id]
    assert env.events == []

    runner.start()
    await _join(runner)
    called = [request.meal_order_id for request in estimator.calls]
    assert called == [_order_id(pid) for pid in ("NS03", "NS01", "NS04", "NS02")]


async def test_recover_without_baseline_sets_waiting_baseline(
    envs: PipelineEnvs, service_db: Path
) -> None:
    order_id = _order_id("NS02", "lunch")
    photo_id = _insert_post(
        service_db,
        order_id,
        status="analyzing",
        stage="intake",
        uploaded_at="2026-12-05T11:00:00.000000",
        plan_id=LUNCH_PLAN_ID,
    )
    env = envs()
    runner = _runner(env)

    queued = await asyncio.wait_for(runner.recover(), TIMEOUT)

    assert queued == ()
    assert photo_state(service_db, photo_id) == ("waiting_baseline", None, None, None)
    assert _record_status(service_db, order_id) == "pending"
    assert env.events == []


async def test_recover_finishes_recommendation_waiting_photo_without_reanalysis(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    first = envs(engine=LevelEngine(AlertLevel.WARNING), generator=generator)
    first_runner = _runner(first, workers=1)
    first_runner.start()
    first_runner.enqueue(photo_id)
    await wait_set(generator.entered)
    await asyncio.wait_for(first.runtime.aclose(), TIMEOUT)
    assert photo_state(service_db, photo_id)[:2] == ("analyzing", "recommendation")
    intakes = slot_intakes(service_db)
    record = tuple(order_record(service_db))
    daily = daily_intake_rows(service_db)
    alerts = alert_rows(service_db)
    assert record[0] == "recorded" and intakes
    token_before = _updated_at(service_db, photo_id)

    estimator = ScriptedEstimator()
    second = envs(estimator=estimator)
    runner = _runner(second, workers=1)
    queued = await asyncio.wait_for(runner.recover(), TIMEOUT)

    assert queued == ()
    assert photo_state(service_db, photo_id) == ("done", "recommendation", "warning_raised", None)
    assert _updated_at(service_db, photo_id) > token_before
    assert slot_intakes(service_db) == intakes
    assert tuple(order_record(service_db)) == record
    assert daily_intake_rows(service_db) == daily
    assert alert_rows(service_db) == alerts
    assert second.events == []
    assert estimator.calls == []


async def test_recover_leaves_non_current_photos_untouched(
    envs: PipelineEnvs, service_db: Path
) -> None:
    add_baseline(service_db)
    stale_ids = [
        _insert_post(
            service_db,
            ORDER_ID,
            status=status,
            stage=stage,
            uploaded_at="2026-12-05T08:00:00.000000",
            current=False,
        )
        for status, stage in (
            ("analyzing", "intake"),
            ("analyzing", "recommendation"),
            ("queued", None),
            ("uploaded", None),
        )
    ]
    before = [_photo_row(service_db, p) for p in stale_ids]
    order_before = tuple(order_record(service_db))
    env = envs()
    runner = _runner(env)

    queued = await asyncio.wait_for(runner.recover(), TIMEOUT)

    assert queued == ()
    assert [_photo_row(service_db, p) for p in stale_ids] == before
    assert tuple(order_record(service_db)) == order_before
    assert env.events == []
