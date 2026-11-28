"""업로드부터 `done`까지 통합 테스트 (스펙 3.2·3.3·3.6, G2·G3·G4·G7).

실제 앱(lifespan·대기열·워커)에 HTTP로 업로드하고 대기열 처리가 끝나기를 기다린다. 기본 추정기는
`FakeEstimator`(지연 0, `FAKE_INTAKE_DELAY_S=0`)다. 기준 사진 교체(G7)는 첫 분석만 막아 두는
테스트용 추정기로 교체 시점을 고정한다.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from app import wiring
from app.config import Settings
from app.intake.types import EstimationRequest
from tests.api.pipeline_support import (
    BREAKFAST_BASELINE_URL,
    file_part,
    image_bytes,
    post_form,
    running_app,
)
from tests.jobs.support import (
    ORDER_ID,
    TIMEOUT,
    order_record,
    photo_state,
    slot_intakes,
    success,
    wait_set,
)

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
