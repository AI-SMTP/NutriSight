"""Claude 어댑터의 `on_exchange` 평가용 훅 (이슈 #37).

훅이 실패해도 원래 결과나 원래 예외(`ClaudeAPIError`)를 가리지 않는다.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from anthropic import APIConnectionError
from anthropic.types import Message
from httpx2 import Request
from PIL import Image

from app.intake.claude_estimator import ClaudeAPIError, ClaudeIntakeEstimator
from app.intake.types import EstimationRequest, SlotSpec


@pytest.fixture
def request_data(tmp_path: Path) -> EstimationRequest:
    before, after = tmp_path / "before.jpg", tmp_path / "after.jpg"
    for path in (before, after):
        Image.new("RGB", (64, 48)).save(path)
    return EstimationRequest("order", before, after, (SlotSpec("slot_1", "Dish", 100.0, "1"),))


def _reply() -> Message:
    raw = {
        "image_status": "estimated",
        "image_issues": [],
        "slots": [
            {
                "slot_id": "slot_1",
                "intake_fraction_est": 0.5,
                "status": "estimated",
                "quality_issues": [],
                "note": "Half remains.",
            }
        ],
    }
    return Message.model_validate(
        {
            "id": "msg_mock",
            "type": "message",
            "role": "assistant",
            "model": "mock-sonnet",
            "content": [{"type": "text", "text": json.dumps(raw)}],
            "stop_reason": "end_turn",
            "usage": {"input_tokens": 1, "output_tokens": 1},
        }
    )


def _broken_hook(*_args: object) -> None:
    raise RuntimeError("hook exploded")


def _estimator(create: AsyncMock, root: Path) -> ClaudeIntakeEstimator:
    return ClaudeIntakeEstimator(
        SimpleNamespace(messages=SimpleNamespace(create=create)),  # type: ignore[arg-type]
        allowed_image_root=root,
        on_exchange=_broken_hook,
    )


@pytest.mark.asyncio
async def test_hook_failure_does_not_mask_api_error(request_data, caplog) -> None:
    create = AsyncMock(side_effect=APIConnectionError(request=Request("POST", "https://x.test")))
    estimator = _estimator(create, request_data.baseline_image.parent)

    with caplog.at_level(logging.ERROR), pytest.raises(ClaudeAPIError):
        await estimator.estimate(request_data)

    assert "on_exchange" in caplog.text


@pytest.mark.asyncio
async def test_hook_failure_does_not_break_successful_estimate(request_data, caplog) -> None:
    create = AsyncMock(return_value=_reply())
    estimator = _estimator(create, request_data.baseline_image.parent)

    with caplog.at_level(logging.ERROR):
        result = await estimator.estimate(request_data)

    assert [slot.intake_fraction_est for slot in result.slots] == [0.5]
    assert "on_exchange" in caplog.text


@pytest.mark.asyncio
async def test_hook_receives_exchange(request_data) -> None:
    calls: list[tuple[object, ...]] = []
    create = AsyncMock(return_value=_reply())
    estimator = ClaudeIntakeEstimator(
        SimpleNamespace(messages=SimpleNamespace(create=create)),  # type: ignore[arg-type]
        allowed_image_root=request_data.baseline_image.parent,
        on_exchange=lambda *args: calls.append(args),
    )

    await estimator.estimate(request_data)

    [(baseline, post, response, latency_ms)] = calls
    assert baseline.original_size == post.original_size == (64, 48)
    assert response is create.return_value
    assert isinstance(latency_ms, int)
