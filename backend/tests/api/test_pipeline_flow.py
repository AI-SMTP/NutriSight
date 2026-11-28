"""업로드부터 `done`까지 통합 테스트 (스펙 3.2·3.3·3.6, G2·G3·G4·G7).

실제 앱(lifespan·대기열·워커)에 HTTP로 업로드하고 대기열 처리가 끝나기를 기다린다. 기본 추정기는
`FakeEstimator`(지연 0, `FAKE_INTAKE_DELAY_S=0`)다. 기준 사진 교체(G7)는 첫 분석만 막아 두는
테스트용 추정기로 교체 시점을 고정한다.
"""

from __future__ import annotations

import asyncio
import json
import threading
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from app import wiring
from app.config import Settings
from app.intake.types import EstimationRequest
from app.jobs import pipeline as pipeline_module
from app.nutrition.types import AlertLevel
from tests.api.pipeline_support import (
    BREAKFAST_BASELINE_URL,
    file_part,
    image_bytes,
    post_form,
    running_app,
    wait_thread_event,
)
from tests.jobs.support import (
    ORDER_ID,
    ROSE_ALERT_ID,
    TIMEOUT,
    LevelEngine,
    card_rows,
    order_record,
    photo_state,
    slot_intakes,
    success,
    wait_set,
)
from tests.services.generation import ScriptedGenerator

GATED_ESTIMATOR = "first-call-gated"


async def _upload_baseline(api: Any) -> str:
    response = await api.client.post(BREAKFAST_BASELINE_URL, files=file_part(image_bytes()))
    assert response.status_code == 201
    return response.json()["photo_id"]


async def _upload_post(api: Any) -> dict[str, Any]:
    response = await api.client.post(
        "/api/photos", data=post_form(), files=file_part(image_bytes())
    )
    assert response.status_code == 202
    return response.json()


async def test_baseline_then_post_upload_reaches_done_with_event_order(pipeline_db: Path) -> None:
    async with running_app() as api:
        await _upload_baseline(api)
        accepted = await _upload_post(api)
        await api.settle()

        photo_id = accepted["photo_id"]
        assert photo_state(pipeline_db, photo_id)[0] == "done"
        assert order_record(pipeline_db)["record_status"] == "recorded"
        assert len(slot_intakes(pipeline_db)) > 0
        # Fake 엔진은 수준을 올리지 않아 추천 단계 없이 끝난다(`done`의 stage는 마지막 단계 alert).
        assert api.photo_states(photo_id) == [
            ("queued", None),
            ("analyzing", "intake"),
            ("done", "alert"),
        ]


async def test_post_without_baseline_waits_then_baseline_upload_reaches_done(
    pipeline_db: Path,
) -> None:
    async with running_app() as api:
        accepted = await _upload_post(api)
        await api.settle()
        photo_id = accepted["photo_id"]
        assert accepted["status"] == "waiting_baseline"
        assert photo_state(pipeline_db, photo_id)[0] == "waiting_baseline"

        await _upload_baseline(api)
        await api.settle()

        assert photo_state(pipeline_db, photo_id)[0] == "done"
        assert [s for s, _ in api.photo_states(photo_id)][:3] == [
            "waiting_baseline",
            "queued",
            "analyzing",
        ]


async def test_failed_photo_is_retried_through_api_after_scenario_change(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_INTAKE_SCENARIOS", json.dumps({ORDER_ID: "error"}))
    async with running_app() as first:
        await _upload_baseline(first)
        photo_id = (await _upload_post(first))["photo_id"]
        await first.settle()
    assert photo_state(pipeline_db, photo_id)[:2] == ("failed", "intake")
    assert order_record(pipeline_db)["record_status"] == "failed"

    monkeypatch.setenv("FAKE_INTAKE_SCENARIOS", "{}")
    async with running_app() as second:
        await second.settle()
        assert photo_state(pipeline_db, photo_id)[0] == "failed"

        response = await second.client.post(f"/api/photos/{photo_id}/retry")
        assert response.status_code == 202
        await second.settle()

        assert photo_state(pipeline_db, photo_id)[0] == "done"
        assert order_record(pipeline_db)["record_status"] == "recorded"
        assert [s for s, _ in second.photo_states(photo_id)][0] == "queued"


class FirstCallGatedEstimator:
    """첫 호출만 `gate`가 풀릴 때까지 막고 모든 칸 1.0을, 이후 호출은 바로 모든 칸 0.0을 낸다."""

    name = "fake"

    def __init__(self) -> None:
        self.gate = asyncio.Event()
        self.entered = asyncio.Event()
        self.calls: list[EstimationRequest] = []

    async def estimate(self, request: EstimationRequest) -> object:
        self.calls.append(request)
        fraction = 1.0 if len(self.calls) == 1 else 0.0
        if len(self.calls) == 1:
            self.entered.set()
            await self.gate.wait()
        result = success(request)
        slots = tuple(replace(slot, intake_fraction_est=fraction) for slot in result.slots)
        return replace(result, slots=slots)


async def test_baseline_replaced_during_analysis_uses_new_baseline_result(
    pipeline_db: Path, register: Any
) -> None:
    estimator = FirstCallGatedEstimator()
    register(wiring.INTAKE_ESTIMATORS, GATED_ESTIMATOR, estimator)
    async with running_app(Settings(intake_adapter=GATED_ESTIMATOR)) as api:
        await _upload_baseline(api)
        photo_id = (await _upload_post(api))["photo_id"]
        await wait_set(estimator.entered)

        new_baseline = await _upload_baseline(api)
        estimator.gate.set()
        await asyncio.wait_for(api.settle(), TIMEOUT)

        assert photo_state(pipeline_db, photo_id)[0] == "done"
        intakes = slot_intakes(pipeline_db)
        assert intakes
        assert all(fraction == pytest.approx(0.0) for _, fraction, _, _ in intakes)
        assert len(estimator.calls) == 2
        assert estimator.calls[-1].baseline_image.name == f"{new_baseline}.jpg"
        assert api.photo_states(photo_id)[-1][0] == "done"


RISING_ENGINE = "rising-warning"
GATED_GENERATOR = "gated-generator"
SECOND_GATED_ESTIMATOR = "second-call-gated"


class SecondCallGatedEstimator:
    """호출을 기록하고 두 번째 호출만 `gate`가 풀릴 때까지 막는 성공 추정기.

    `gate`가 없으면 막지 않는다.
    """

    name = "fake"

    def __init__(self, gate: asyncio.Event | None = None) -> None:
        self.gate = gate
        self.second_entered = asyncio.Event()
        self.calls: list[EstimationRequest] = []

    async def estimate(self, request: EstimationRequest) -> object:
        self.calls.append(request)
        if len(self.calls) == 2:
            self.second_entered.set()
            if self.gate is not None:
                await self.gate.wait()
        return success(request)


class FinishSpy:
    """`finish_recommendation` 호출을 그대로 실행하고, 끝나면 결과(새 토큰 또는 None)를 남긴다."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self._real = pipeline_module.finish_recommendation
        self.results: list[str | None] = []
        self.done = threading.Event()
        monkeypatch.setattr(pipeline_module, "finish_recommendation", self)

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        result = self._real(*args, **kwargs)
        self.results.append(result.value)
        self.done.set()
        return result


def _rising_settings(register: Any, estimator: object, generator: object, workers: int) -> Settings:
    register(wiring.INTAKE_ESTIMATORS, SECOND_GATED_ESTIMATOR, estimator)
    register(wiring.NUTRITION_ENGINES, RISING_ENGINE, LevelEngine(AlertLevel.WARNING))
    register(wiring.RECOMMENDATION_GENERATORS, GATED_GENERATOR, generator)
    return Settings(
        intake_adapter=SECOND_GATED_ESTIMATOR,
        nutrition_engine=RISING_ENGINE,
        recommender=GATED_GENERATOR,
        intake_workers=workers,
    )


def _assert_finished_by_second_analysis(
    api: Any, db: Path, photo_id: str, estimator: SecondCallGatedEstimator, new_baseline: str
) -> None:
    """최종 `done`은 새 기준 사진의 두 번째 분석에서 왔고, 첫 상승의 카드만 하나 있다.

    두 번째 분석은 수준이 그대로(`warning`)라 상승이 아니어서 추천 없이 `alert`에서 끝난다.
    """
    assert len(estimator.calls) == 2
    assert estimator.calls[-1].baseline_image.name == f"{new_baseline}.jpg"
    assert photo_state(db, photo_id)[:3] == ("done", "alert", "no_change")
    assert api.photo_states(photo_id)[-1] == ("done", "alert")
    assert ("done", "recommendation") not in api.photo_states(photo_id)
    assert order_record(db)["record_status"] == "recorded"
    cards = card_rows(db)
    assert len(cards) == 1
    assert cards[0][1:] == (ROSE_ALERT_ID, "active")


async def test_baseline_replaced_while_rise_hook_waits_reanalyzes_after_hook(
    pipeline_db: Path, register: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """워커 1개: 추천 단계에서 기준 사진이 바뀌면 첫 실행의 마무리는 아무것도 쓰지 않고, 훅이
    끝난 뒤 두 번째 분석이 돈다."""
    estimator = SecondCallGatedEstimator()
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    finish = FinishSpy(monkeypatch)
    async with running_app(_rising_settings(register, estimator, generator, 1)) as api:
        await _upload_baseline(api)
        photo_id = (await _upload_post(api))["photo_id"]
        await wait_set(generator.entered)
        assert photo_state(pipeline_db, photo_id)[:2] == ("analyzing", "recommendation")

        new_baseline = await _upload_baseline(api)
        assert photo_state(pipeline_db, photo_id)[0] == "queued"
        gate.set()
        await asyncio.wait_for(api.settle(), TIMEOUT)

        assert finish.results == [None]  # 낡은 토큰의 마무리는 아무것도 쓰지 않았다
        assert len(generator.calls) == 1
        _assert_finished_by_second_analysis(api, pipeline_db, photo_id, estimator, new_baseline)


async def test_stale_rise_finish_does_not_touch_second_analysis_in_progress(
    pipeline_db: Path, register: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """워커 2개: 두 번째 분석이 `analyzing`인 동안 첫 실행의 훅이 끝나도 마무리는 막힌다.

    상태 조건(`analyzing`)은 맞지만 토큰이 달라 첫 실행의 `done`(`warning_raised`)이 두 번째
    분석을 덮어쓰지 않는다.
    """
    estimator_gate = asyncio.Event()
    estimator = SecondCallGatedEstimator(estimator_gate)
    gate = asyncio.Event()
    generator = ScriptedGenerator(gate=gate)
    finish = FinishSpy(monkeypatch)
    async with running_app(_rising_settings(register, estimator, generator, 2)) as api:
        await _upload_baseline(api)
        photo_id = (await _upload_post(api))["photo_id"]
        await wait_set(generator.entered)
        assert photo_state(pipeline_db, photo_id)[:2] == ("analyzing", "recommendation")

        new_baseline = await _upload_baseline(api)
        await wait_set(estimator.second_entered)
        assert photo_state(pipeline_db, photo_id)[:2] == ("analyzing", "intake")
        gate.set()
        await wait_thread_event(finish.done)

        assert finish.results == [None]
        assert photo_state(pipeline_db, photo_id)[:3] == ("analyzing", "intake", None)
        estimator_gate.set()
        await asyncio.wait_for(api.settle(), TIMEOUT)

        assert len(generator.calls) == 1
        _assert_finished_by_second_analysis(api, pipeline_db, photo_id, estimator, new_baseline)
