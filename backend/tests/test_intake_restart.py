"""앱 시작 때 사진 복구·추천 누락 복구·워커 기동 통합 테스트 (스펙 3.1 `main.py`, 3.7·3.7a, G6).

시드 DB(D=2026-12-05)를 `VAR_DIR/app.db`로 복사하고, 추정기·엔진·생성기는 `wiring` 등록부에
테스트용 구현을 넣어 고른다. lifespan은 `app.router.lifespan_context`로 테스트 루프에서 직접
돌린다. 기다림은 모두 `TIMEOUT` 상한을 둔다.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from datetime import date
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from app import main as main_module
from app import wiring
from app.config import Settings
from app.jobs.runner import IntakeJobRunner
from app.main import create_app
from app.nutrition.fake import FakeNutritionEngine
from app.nutrition.types import AlertLevel, AlertResult, AlertRules, DailyIntake, MealType
from app.services.meals import register_baseline, register_post_photo
from app.storage.db import connect
from app.storage.photos import new_photo_id
from tests.app_lock import assert_lock_free
from tests.conftest import install_app_db
from tests.jobs.support import (
    DINNER_ID,
    ORDER_ID,
    PID,
    TIMEOUT,
    LevelEngine,
    ScriptedEstimator,
    add_post_photo,
    alert_rows,
    card_rows,
    daily_intake_rows,
    fetch_one,
    order_record,
    photo_state,
    slot_intakes,
    wait_set,
    write_photo_files,
)
from tests.services.generation import ScriptedGenerator
from tests.storage.demo import DEMO

SCRIPTED = "scripted"
WARNING_ENGINE = "warning"
FAILING_ENGINE = "alert-failing"
GATED = "gated"


class AlertFailingEngine(FakeNutritionEngine):
    """경고 판정에서 예외를 내는 엔진."""

    def evaluate_alert(
        self, history: tuple[DailyIntake, ...], rules: AlertRules, on: date
    ) -> AlertResult:
        raise RuntimeError("alert exploded")


@pytest.fixture
def app_db(monkeypatch: pytest.MonkeyPatch, isolated_var_dir: Path, seeded_db: Path) -> Path:
    """`DEMO_DATE`를 시연일로 고정하고 시드 DB를 `VAR_DIR/app.db`로 복사한다."""
    monkeypatch.setenv("DEMO_DATE", DEMO.isoformat())
    return install_app_db(isolated_var_dir, seeded_db)


@pytest.fixture
def register(monkeypatch: pytest.MonkeyPatch) -> Callable[[dict[str, Any], str, object], None]:
    """`wiring` 등록부에 테스트용 구현을 이름으로 넣는다(테스트 끝에 자동 복원)."""

    def _register(registry: dict[str, Any], name: str, instance: object) -> None:
        monkeypatch.setitem(registry, name, lambda settings: instance)

    return _register


def _lifespan(app: FastAPI) -> AbstractAsyncContextManager[None]:
    return app.router.lifespan_context(app)


def _runner(app: FastAPI) -> IntakeJobRunner:
    return app.state.intake_runner


def _mark_analyzing_intake(db: Path, photo_id: str) -> None:
    """현재 식후 사진을 처리 중(`analyzing`, `intake`)에 멈춘 상태로 만든다."""
    with connect(db) as conn:
        conn.execute(
            "UPDATE photos SET status = 'analyzing', stage = 'intake' WHERE photo_id = ?",
            (photo_id,),
        )


def _analyzing_intake_photo(db: Path, var_dir: Path) -> str:
    photo_id = add_post_photo(db)
    _mark_analyzing_intake(db, photo_id)
    write_photo_files(db, var_dir)
    return photo_id


async def _join(app: FastAPI) -> None:
    await asyncio.wait_for(_runner(app).join(), TIMEOUT)


async def _drain_hooks(app: FastAPI) -> None:
    """워커가 아닌 앱 소유 태스크(복구가 띄운 훅)가 끝나기를 기다린다."""
    hooks = app.state.runtime.tasks.tasks - set(_runner(app).workers)
    await asyncio.wait_for(asyncio.gather(*hooks, return_exceptions=True), TIMEOUT)


def _settings(*, nutrition_engine: str = "fake", recommender: str = "fake") -> Settings:
    return Settings(
        intake_adapter=SCRIPTED, nutrition_engine=nutrition_engine, recommender=recommender
    )


# ---- 생성: 실행기 ----


def test_create_app_sets_intake_runner_without_creating_files(isolated_var_dir: Path) -> None:
    app = create_app(Settings(intake_workers=3))

    runner = _runner(app)
    assert isinstance(runner, IntakeJobRunner)
    assert runner.workers == ()
    assert not isolated_var_dir.exists()


async def test_lifespan_starts_workers_and_runtime_close_cancels_them(app_db: Path) -> None:
    app = create_app(Settings(intake_workers=3))

    async with _lifespan(app):
        workers = _runner(app).workers
        assert len(workers) == 3
        assert all(not task.done() for task in workers)

    assert all(task.cancelled() for task in workers)
    assert app.state.runtime.tasks.tasks == frozenset()


async def test_recovery_failure_closes_runtime_releases_lock_and_starts_no_workers(
    app_db: Path, isolated_var_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo_id = _analyzing_intake_photo(app_db, isolated_var_dir)

    async def broken_recover_pending_rises(deps: object) -> None:
        raise RuntimeError("rise recovery exploded")

    monkeypatch.setattr(main_module, "recover_pending_rises", broken_recover_pending_rises)
    settings = Settings()
    app = create_app(settings)

    with pytest.raises(RuntimeError, match="rise recovery exploded"):
        async with _lifespan(app):
            pytest.fail("복구 실패 뒤에는 요청을 받지 않는다")

    assert_lock_free(settings)
    assert app.state.runtime.closed
    assert _runner(app).workers == ()
    assert app.state.runtime.tasks.tasks == frozenset()
    # 사진 복구는 커밋됐고 처리되지 않은 채 `queued`로 남아 다음 시작 때 다시 복구된다.
    assert photo_state(app_db, photo_id)[0] == "queued"


# ---- 재시작 복구 ----


async def test_restart_processes_analyzing_intake_photo_to_done(
    app_db: Path, isolated_var_dir: Path, register: Callable[..., None]
) -> None:
    photo_id = _analyzing_intake_photo(app_db, isolated_var_dir)
    estimator = ScriptedEstimator()
    register(wiring.INTAKE_ESTIMATORS, SCRIPTED, estimator)
    app = create_app(_settings())

    async with _lifespan(app):
        await _join(app)

        assert photo_state(app_db, photo_id)[0] == "done"
        assert len(estimator.calls) == 1
        assert order_record(app_db)["record_status"] == "recorded"


async def test_restart_finishes_recommendation_waiting_photo_without_reanalysis(
    app_db: Path, isolated_var_dir: Path, register: Callable[..., None]
) -> None:
    photo_id = _analyzing_intake_photo(app_db, isolated_var_dir)
    register(wiring.NUTRITION_ENGINES, WARNING_ENGINE, LevelEngine(AlertLevel.WARNING))
    gated = ScriptedGenerator(gate=asyncio.Event())
    register(wiring.RECOMMENDATION_GENERATORS, GATED, gated)
    register(wiring.INTAKE_ESTIMATORS, SCRIPTED, ScriptedEstimator())
    first = create_app(_settings(nutrition_engine=WARNING_ENGINE, recommender=GATED))

    # 첫 실행: 기록 반영 뒤 추천 생성 대기 중에 종료한다.
    async with _lifespan(first):
        await wait_set(gated.entered)
    assert photo_state(app_db, photo_id)[:2] == ("analyzing", "recommendation")
    intakes = slot_intakes(app_db)
    record = tuple(order_record(app_db))
    daily = daily_intake_rows(app_db)
    alerts = alert_rows(app_db)
    assert order_record(app_db)["record_status"] == "recorded"
    assert intakes
    assert card_rows(app_db) == []

    # 재시작: 다시 분석하지 않고 `done(warning_raised)`, 누락된 카드는 복구 훅이 만든다.
    estimator = ScriptedEstimator()
    register(wiring.INTAKE_ESTIMATORS, SCRIPTED, estimator)
    second = create_app(_settings(nutrition_engine=WARNING_ENGINE))

    async with _lifespan(second):
        await _drain_hooks(second)
        await _join(second)

        assert photo_state(app_db, photo_id) == ("done", "recommendation", "warning_raised", None)
        assert estimator.calls == []
        assert slot_intakes(app_db) == intakes
        assert tuple(order_record(app_db)) == record
        assert daily_intake_rows(app_db) == daily
        assert alert_rows(app_db) == alerts
        latest_alert = alerts[-1][0]
        assert [(a, s) for _, a, s in card_rows(app_db)] == [(latest_alert, "active")]

        # 같은 날 다른 끼니를 기록하면 앞 끼니(`recorded`)가 일별 섭취에 함께 집계된다.
        dinner_photo = await _register_dinner(second, app_db, isolated_var_dir)
        _runner(second).enqueue(dinner_photo)
        await _join(second)

        assert photo_state(app_db, dinner_photo)[0] == "done"
        breakfast = order_record(app_db)
        dinner = order_record(app_db, DINNER_ID)
        assert dinner["record_status"] == "recorded"
        today = fetch_one(
            app_db,
            "SELECT energy_kcal, recorded_meals FROM daily_intakes "
            "WHERE patient_id = ? AND date = ?",
            (PID, DEMO.isoformat()),
        )
        assert today["recorded_meals"] == 2
        assert today["energy_kcal"] == pytest.approx(
            breakfast["energy_kcal_est"] + dinner["energy_kcal_est"]
        )


async def _register_dinner(app: FastAPI, db: Path, var_dir: Path) -> str:
    """앱 쓰기 실행기로 D0 저녁 기준 사진과 NS01 식후 사진을 등록하고 식후 사진 ID를 돌려준다."""
    runtime = app.state.runtime
    await runtime.writer.run_write(
        partial(
            register_baseline,
            on=DEMO,
            meal=MealType.DINNER,
            photo_id=new_photo_id(),
            now=runtime.clock.now(),
        )
    )
    photo_id = new_photo_id()
    await runtime.writer.run_write(
        partial(
            register_post_photo,
            on=DEMO,
            meal=MealType.DINNER,
            patient_id=PID,
            photo_id=photo_id,
            now=runtime.clock.now(),
        )
    )
    write_photo_files(db, var_dir)
    return photo_id


async def test_alert_failed_photo_stays_failed_after_restart(
    app_db: Path, isolated_var_dir: Path, register: Callable[..., None]
) -> None:
    photo_id = _analyzing_intake_photo(app_db, isolated_var_dir)
    daily_before = daily_intake_rows(app_db)
    alerts_before = alert_rows(app_db)
    register(wiring.NUTRITION_ENGINES, FAILING_ENGINE, AlertFailingEngine())
    register(wiring.INTAKE_ESTIMATORS, SCRIPTED, ScriptedEstimator())
    first = create_app(_settings(nutrition_engine=FAILING_ENGINE))

    async with _lifespan(first):
        await _join(first)
    failed = photo_state(app_db, photo_id)
    assert failed[:2] == ("failed", "alert")
    assert daily_intake_rows(app_db) == daily_before
    assert alert_rows(app_db) == alerts_before

    estimator = ScriptedEstimator()
    register(wiring.INTAKE_ESTIMATORS, SCRIPTED, estimator)
    register(wiring.NUTRITION_ENGINES, WARNING_ENGINE, LevelEngine(AlertLevel.WARNING))
    second = create_app(_settings(nutrition_engine=WARNING_ENGINE))

    async with _lifespan(second):
        await _drain_hooks(second)
        await _join(second)

        assert photo_state(app_db, photo_id) == failed
        assert estimator.calls == []
        assert daily_intake_rows(app_db) == daily_before
        assert alert_rows(app_db) == alerts_before
        assert order_record(app_db, ORDER_ID)["record_status"] == "failed"
