"""사진 처리 단계 `process_photo` 테스트 (스펙 3.6 1~5단계, 작업 토큰, 실패 처리, G2·G4·G5·G7).

추천 단계(수준이 오른 판단 가능 사진)는 `test_pipeline_recommendation.py`에서 본다.
"""

from __future__ import annotations

import asyncio
import json
import logging
from functools import partial
from pathlib import Path

import pytest

from app.intake.fake import DEFAULT_FRACTIONS
from app.intake.types import EstimationError, EstimationResponseError, SlotStatus
from app.jobs import pipeline as pipeline_module
from app.jobs.pipeline import process_photo
from app.nutrition.types import AlertLevel, MealType
from app.services.meals import register_baseline
from app.storage.db import connect
from app.storage.photos import new_photo_id
from app.storage.pipeline import replace_slot_intakes
from app.storage.queries import list_plan_slots
from app.storage.records import SlotIntakeRow
from tests.jobs.support import (
    ORDER_ID,
    PLAN_ID,
    TIMEOUT,
    DailyIntakeFailingEngine,
    LevelEngine,
    MealNutrientsFailingEngine,
    PipelineEnvs,
    ScriptedEstimator,
    add_post_photo,
    add_queued_photo_without_baseline,
    alert_rows,
    bad_fraction,
    card_rows,
    daily_intake_rows,
    image_not_determinable,
    order_record,
    photo_state,
    slot_intakes,
    success,
    wait_set,
)
from tests.services.generation import ScriptedGenerator
from tests.storage.demo import DEMO
from tests.storage.rows import insert_alert

ANALYZING = ("analyzing", "intake", None)


async def _run(photo_id: str, env) -> None:
    await asyncio.wait_for(process_photo(photo_id, deps=env.deps), TIMEOUT)


# 성공 경로 -------------------------------------------------------------------


async def test_success_emits_analyzing_then_done_and_records_meal(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    assert env.photo_states(photo_id) == [ANALYZING, ("done", "alert", "no_change")]
    assert photo_state(service_db, photo_id) == ("done", "alert", "no_change", None)
    assert len(estimator.calls) == 1
    request = estimator.calls[0]
    assert request.meal_order_id == ORDER_ID
    assert [s.slot_id for s in request.slots] == [f"slot_{i}" for i in range(1, 7)]

    rows = slot_intakes(service_db)
    assert [r[0] for r in rows] == [f"slot_{i}" for i in range(1, 7)]
    assert [r[1] for r in rows] == pytest.approx(list(DEFAULT_FRACTIONS))
    assert {r[2] for r in rows} == {"estimated"}
    assert {r[3] for r in rows} == {"vlm:fake"}

    with connect(service_db) as conn:
        plan_slots = list_plan_slots(conn, PLAN_ID)
    expected_kcal = sum(
        f * s.energy_kcal for f, s in zip(DEFAULT_FRACTIONS, plan_slots, strict=True)
    )
    record = order_record(service_db)
    assert record["record_status"] == "recorded"
    assert record["energy_kcal_est"] == pytest.approx(expected_kcal)
    assert record["incomplete"] == 0
    assert any(row[1] == DEMO.isoformat() for row in daily_intake_rows(service_db))


async def test_success_passes_image_paths_under_var_dir(
    envs: PipelineEnvs, service_db: Path, isolated_var_dir: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    request = estimator.calls[0]
    assert request.post_image == isolated_var_dir / "photos" / f"{photo_id}.jpg"
    assert request.baseline_image.parent == isolated_var_dir / "photos"


async def test_success_appends_intake_log_line(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    env = envs()

    await _run(photo_id, env)

    lines = env.deps.intake_log.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    record = json.loads(lines[0])
    assert record["photo_id"] == photo_id
    assert record["estimator"] == "fake"


# claim ----------------------------------------------------------------------


async def test_claim_without_baseline_sets_waiting_baseline(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_queued_photo_without_baseline(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    assert env.photo_states(photo_id) == [("waiting_baseline", None, None)]
    assert photo_state(service_db, photo_id) == ("waiting_baseline", None, None, None)
    assert estimator.calls == []
    assert order_record(service_db)["record_status"] == "pending"


async def test_claim_ignores_photo_not_queued(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db, baseline=False)  # waiting_baseline
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    assert env.photo_states(photo_id) == []
    assert photo_state(service_db, photo_id)[0] == "waiting_baseline"
    assert estimator.calls == []


async def test_claim_ignores_photo_that_is_not_current(
    envs: PipelineEnvs, service_db: Path
) -> None:
    old_photo = add_post_photo(service_db)
    with connect(service_db) as conn:
        conn.execute(
            "UPDATE meal_orders SET post_photo_id = NULL WHERE meal_order_id = ?", (ORDER_ID,)
        )
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(old_photo, env)

    assert photo_state(service_db, old_photo)[0] == "queued"
    assert estimator.calls == []


async def test_claim_ignores_unknown_and_baseline_photo(
    envs: PipelineEnvs, service_db: Path
) -> None:
    add_post_photo(service_db)
    baseline_id = _plan_baseline_id(service_db)
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(new_photo_id(), env)
    await _run(baseline_id, env)

    assert estimator.calls == []
    assert env.events == []


def _plan_baseline_id(db: Path) -> str:
    with connect(db) as conn:
        row = conn.execute(
            "SELECT baseline_photo_id FROM meal_plans WHERE meal_plan_id = ?", (PLAN_ID,)
        ).fetchone()
    return row[0]


# 추정 실패·자동 재시도 ----------------------------------------------------------


@pytest.mark.parametrize(("auto_retries", "expected_calls"), [(0, 1), (1, 2), (2, 3)])
async def test_estimation_error_retries_then_fails(
    envs: PipelineEnvs, service_db: Path, auto_retries: int, expected_calls: int
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([EstimationError("upstream down")])
    env = envs(estimator=estimator, auto_retries=auto_retries)

    await _run(photo_id, env)

    assert len(estimator.calls) == expected_calls
    status, stage, outcome, error = photo_state(service_db, photo_id)
    assert (status, stage, outcome) == ("failed", "intake", None)
    assert error is not None and error.startswith("intake: ")
    assert "upstream down" in error
    assert env.photo_states(photo_id) == [ANALYZING, ("failed", "intake", None)]
    assert order_record(service_db)["record_status"] == "failed"
    d0 = [row for row in daily_intake_rows(service_db) if row[1] == DEMO.isoformat()]
    assert len(d0) == 1  # failed는 미기록으로 세어 그날 값이 갱신된다


async def test_estimation_error_then_success_finishes_done(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([EstimationError("flaky"), success])
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    assert len(estimator.calls) == 2
    assert photo_state(service_db, photo_id)[0] == "done"


async def test_timeout_retries_then_fails(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator(gate=asyncio.Event())  # 풀리지 않는다
    env = envs(estimator=estimator, timeout_s=0.05)

    await _run(photo_id, env)

    assert len(estimator.calls) == 2
    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error is not None and error.startswith("intake: ")
    assert order_record(service_db)["record_status"] == "failed"


async def test_failure_error_is_truncated_to_300_chars(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    env = envs(estimator=ScriptedEstimator([EstimationError("x" * 1000)]))

    await _run(photo_id, env)

    error = photo_state(service_db, photo_id)[3]
    assert error is not None and len(error) == 300


def _rejected(raw: str = "{broken") -> EstimationResponseError:
    return EstimationResponseError(
        "slot IDs do not match", model_id="mock-model", latency_ms=7, raw_response=raw
    )


@pytest.fixture
def retry_sleeps(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """재시도 전 대기를 실제로 기다리지 않고 기록만 한다."""
    sleeps: list[float] = []

    async def record(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(pipeline_module, "_retry_sleep", record)
    return sleeps


async def test_retry_waits_delay_before_each_retry(
    envs: PipelineEnvs, service_db: Path, retry_sleeps: list[float]
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([EstimationError("overloaded")])
    env = envs(estimator=estimator, auto_retries=2, retry_delay_s=1.5)

    await _run(photo_id, env)

    assert len(estimator.calls) == 3
    assert retry_sleeps == [1.5, 1.5]  # 마지막 실패 뒤에는 기다리지 않는다


async def test_retry_after_timeout_also_waits(
    envs: PipelineEnvs, service_db: Path, retry_sleeps: list[float]
) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator(gate=asyncio.Event())  # 풀리지 않는다
    env = envs(estimator=estimator, timeout_s=0.05, retry_delay_s=0.5)

    await _run(photo_id, env)

    assert retry_sleeps == [0.5]


@pytest.mark.parametrize(
    ("outcomes", "retry_delay_s"),
    [
        pytest.param([EstimationError("down")], 0.0, id="zero-delay"),
        pytest.param([success], 1.0, id="success"),
        pytest.param([_rejected()], 1.0, id="rejected-response"),
    ],
)
async def test_retry_delay_is_skipped_without_retry(
    envs: PipelineEnvs,
    service_db: Path,
    retry_sleeps: list[float],
    outcomes: list,
    retry_delay_s: float,
) -> None:
    photo_id = add_post_photo(service_db)
    env = envs(estimator=ScriptedEstimator(outcomes), retry_delay_s=retry_delay_s)

    await _run(photo_id, env)

    assert retry_sleeps == []


# 결과 검증 -------------------------------------------------------------------


async def test_invalid_response_fails_and_is_logged(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([bad_fraction])
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error is not None and error.startswith("intake: invalid response")
    assert len(estimator.calls) == 1  # 검증 실패는 자동 재시도하지 않는다
    assert order_record(service_db)["record_status"] == "failed"
    assert slot_intakes(service_db) == []
    lines = env.deps.intake_log.read_text(encoding="utf-8").splitlines()
    assert [json.loads(line)["raw_response"] for line in lines] == ["bad-fraction"]


@pytest.mark.parametrize("auto_retries", [0, 1, 2])
async def test_rejected_response_fails_without_retry(
    envs: PipelineEnvs, service_db: Path, auto_retries: int
) -> None:
    """형식 오류 응답은 자동 재시도 설정과 상관없이 한 번만 부르고 `failed`가 된다."""
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([_rejected(), success])
    env = envs(estimator=estimator, auto_retries=auto_retries)

    await _run(photo_id, env)

    assert len(estimator.calls) == 1
    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error == "intake: invalid response: slot IDs do not match"
    assert order_record(service_db)["record_status"] == "failed"
    assert slot_intakes(service_db) == []


async def test_rejected_response_raw_is_logged_with_photo_id(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    env = envs(estimator=ScriptedEstimator([_rejected('{"slots": [')]))

    await _run(photo_id, env)

    lines = env.deps.intake_log.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    record = json.loads(lines[0])
    assert record["photo_id"] == photo_id
    assert record["meal_order_id"] == ORDER_ID
    assert record["estimator"] == "fake"
    assert record["model_id"] == "mock-model"
    assert record["raw_response"] == '{"slots": ['
    assert record["error"] == "slot IDs do not match"


async def test_rejected_response_after_retryable_error_stops_retrying(
    envs: PipelineEnvs, service_db: Path
) -> None:
    """재시도 중 형식 오류가 나면 남은 재시도를 쓰지 않는다."""
    photo_id = add_post_photo(service_db)
    estimator = ScriptedEstimator([EstimationError("flaky"), _rejected(), success])
    env = envs(estimator=estimator, auto_retries=2)

    await _run(photo_id, env)

    assert len(estimator.calls) == 2
    error = photo_state(service_db, photo_id)[3]
    assert error == "intake: invalid response: slot IDs do not match"


async def test_estimation_error_is_not_logged(envs: PipelineEnvs, service_db: Path) -> None:
    """응답이 없는 외부 실패는 분석 로그에 남길 원문이 없다."""
    photo_id = add_post_photo(service_db)
    env = envs(estimator=ScriptedEstimator([EstimationError("down")]), auto_retries=0)

    await _run(photo_id, env)

    assert not env.deps.intake_log.exists()


# 사진 전체 판단 불가 -------------------------------------------------------------


async def test_image_not_determinable_marks_photo_and_record(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    with connect(service_db) as conn:  # 이전 분석의 칸별 섭취가 남아 있던 상황
        replace_slot_intakes(conn, ORDER_ID, [_old_row()])
    env = envs(estimator=ScriptedEstimator([image_not_determinable]))

    await _run(photo_id, env)

    assert photo_state(service_db, photo_id) == ("not_determinable", "intake", None, None)
    assert env.photo_states(photo_id) == [ANALYZING, ("not_determinable", "intake", None)]
    record = order_record(service_db)
    assert record["record_status"] == "not_determinable"
    assert record["energy_kcal_est"] is None
    assert record["protein_g_est"] is None
    assert record["incomplete"] == 0
    assert slot_intakes(service_db) == []
    assert any(row[1] == DEMO.isoformat() for row in daily_intake_rows(service_db))


def _old_row() -> SlotIntakeRow:
    return SlotIntakeRow("slot_1", 0.5, SlotStatus.ESTIMATED, (), "vlm:fake")


# 기록 반영 단계 오류 --------------------------------------------------------------


async def test_daily_intake_error_fails_alert_stage_and_keeps_day_values(
    envs: PipelineEnvs, service_db: Path, caplog: pytest.LogCaptureFixture
) -> None:
    photo_id = add_post_photo(service_db)
    daily_before = daily_intake_rows(service_db)
    alerts_before = alert_rows(service_db)
    env = envs(engine=DailyIntakeFailingEngine())

    with caplog.at_level(logging.WARNING):
        await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "alert")
    assert error is not None and error.startswith("alert: ")
    assert order_record(service_db)["record_status"] == "failed"
    assert slot_intakes(service_db) == []  # 기록 반영 트랜잭션은 롤백됐다
    assert daily_intake_rows(service_db) == daily_before
    assert alert_rows(service_db) == alerts_before
    assert any(r.levelno == logging.WARNING and photo_id in r.getMessage() for r in caplog.records)
    assert env.photo_states(photo_id) == [ANALYZING, ("failed", "alert", None)]


async def test_meal_nutrients_error_fails_nutrition_stage(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    env = envs(engine=MealNutrientsFailingEngine())

    await _run(photo_id, env)

    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "nutrition")
    assert error is not None and error.startswith("nutrition: ")
    assert slot_intakes(service_db) == []
    assert order_record(service_db)["record_status"] == "failed"


# 작업 토큰 -------------------------------------------------------------------


async def _swap_baseline(env) -> None:
    fn = partial(
        register_baseline,
        on=DEMO,
        meal=MealType.BREAKFAST,
        photo_id=new_photo_id(),
        now=env.runtime.clock.now(),
    )
    await env.runtime.writer.run_write(fn)


async def test_baseline_swap_during_estimate_discards_result(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    estimator = ScriptedEstimator(gate=gate)
    env = envs(estimator=estimator)
    alerts_before = alert_rows(service_db)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(estimator.entered)
    await _swap_baseline(env)
    gate.set()
    await asyncio.wait_for(task, TIMEOUT)

    assert photo_state(service_db, photo_id) == ("queued", None, None, None)
    assert slot_intakes(service_db) == []
    assert order_record(service_db)["record_status"] == "pending"
    assert alert_rows(service_db) == alerts_before
    assert env.photo_states(photo_id) == [ANALYZING, ("queued", None, None)]


async def test_baseline_swap_then_estimator_error_writes_nothing(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    estimator = ScriptedEstimator([EstimationError("late failure")], gate=gate)
    env = envs(estimator=estimator)
    daily_before = daily_intake_rows(service_db)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(estimator.entered)
    await _swap_baseline(env)
    gate.set()
    await asyncio.wait_for(task, TIMEOUT)

    assert photo_state(service_db, photo_id) == ("queued", None, None, None)
    assert order_record(service_db)["record_status"] == "pending"
    assert daily_intake_rows(service_db) == daily_before


# 판단 불가·실패 경로의 상승 훅 ----------------------------------------------------


async def test_not_determinable_rise_spawns_hook_without_waiting(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    env = envs(
        estimator=ScriptedEstimator([image_not_determinable]),
        engine=LevelEngine(AlertLevel.WARNING),
        generator=generator,
    )

    await _run(photo_id, env)  # 생성기가 막혀 있어도 끝난다

    assert photo_state(service_db, photo_id)[0] == "not_determinable"
    assert env.runtime.tasks.tasks  # 훅 태스크가 떠 있다
    gate.set()
    await env.drain()
    assert len(generator.calls) == 1
    assert len(card_rows(service_db)) == 1


async def test_failed_rise_spawns_hook(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    generator = ScriptedGenerator()
    env = envs(
        estimator=ScriptedEstimator([EstimationError("down")]),
        engine=LevelEngine(AlertLevel.WARNING),
        generator=generator,
    )

    await _run(photo_id, env)
    await env.drain()

    assert photo_state(service_db, photo_id)[0] == "failed"
    assert len(generator.calls) == 1
    assert card_rows(service_db)[0][0].startswith("rec_")


async def test_no_rise_spawns_no_hook(envs: PipelineEnvs, service_db: Path) -> None:
    photo_id = add_post_photo(service_db)
    generator = ScriptedGenerator()
    env = envs(estimator=ScriptedEstimator([image_not_determinable]), generator=generator)

    await _run(photo_id, env)
    await env.drain()

    assert generator.calls == []
    assert card_rows(service_db) == []


# 분석 로그 실패 ----------------------------------------------------------------


async def test_intake_log_failure_only_warns(
    envs: PipelineEnvs, service_db: Path, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    photo_id = add_post_photo(service_db)
    log_path = tmp_path / "log-as-dir"
    log_path.mkdir()
    env = envs(intake_log=log_path)

    with caplog.at_level(logging.WARNING):
        await _run(photo_id, env)

    assert photo_state(service_db, photo_id)[0] == "done"
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert any(photo_id in r.getMessage() for r in warnings)


async def test_rise_during_shutdown_skips_hook_with_warning(
    envs: PipelineEnvs, service_db: Path, caplog: pytest.LogCaptureFixture
) -> None:
    photo_id = add_post_photo(service_db)
    gate = asyncio.Event()
    estimator = ScriptedEstimator([image_not_determinable], gate=gate)
    generator = ScriptedGenerator()
    env = envs(estimator=estimator, engine=LevelEngine(AlertLevel.WARNING), generator=generator)

    task = asyncio.create_task(process_photo(photo_id, deps=env.deps))
    await wait_set(estimator.entered)
    env.runtime.tasks.close()  # 종료가 시작돼 새 태스크를 받지 않는다
    gate.set()
    with caplog.at_level(logging.WARNING):
        await asyncio.wait_for(task, TIMEOUT)

    assert photo_state(service_db, photo_id)[0] == "not_determinable"
    assert generator.calls == []
    assert any(photo_id in r.getMessage() for r in caplog.records if r.levelno == logging.WARNING)


async def test_level_drop_finishes_done_with_alert_changed(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    with connect(service_db) as conn:  # 오늘 앞선 판정이 caution이었다
        insert_alert(
            conn,
            alert_id="alert_NS01_2026-12-05_000001",
            patient_id="NS01",
            evaluated_at="2026-12-05T07:00:00.000000",
            level="caution",
            basis_period="2026-11-29~2026-12-05",
        )
    env = envs()  # 판정 none

    await _run(photo_id, env)

    assert photo_state(service_db, photo_id) == ("done", "alert", "alert_changed", None)
    assert env.photo_states(photo_id)[-1] == ("done", "alert", "alert_changed")
    # 한 커밋의 이벤트는 기록 반영(intake·alert) 뒤 사진 상태 순서로 발행된다
    assert [e.name for e in env.events] == [
        "photo.status_changed",
        "intake.updated",
        "alert.changed",
        "photo.status_changed",
    ]
