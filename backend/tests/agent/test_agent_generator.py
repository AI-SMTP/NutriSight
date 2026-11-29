"""카드 그래프를 감싼 실제 추천 생성기 `AgentRecommendationGenerator` (스펙 3.2·3.3·3.6).

모델은 `AGENT_MODELS["real"]`로 만든 `ChatAnthropic`에 모의 전송을 붙여 쓴다(`mocked_real_model`).
환자 데이터는 `FakePatientData`, 근거 검색은 `FakeGuidelineSearch`다. 네트워크는 쓰지 않는다.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Any, cast

import httpx2
import pytest
from anthropic import BadRequestError
from langchain_anthropic import ChatAnthropic
from langsmith.utils import get_env_var, tracing_is_enabled

from app import wiring
from app.recommender import agent_generator
from app.recommender.agent.card_schema import CardOutput
from app.recommender.agent.graph import CARD_SYSTEM_PROMPT, RECURSION_LIMIT, ModelCallError
from app.recommender.agent_generator import (
    CARD_REQUEST,
    AgentRecommendationGenerator,
    ReadOnlyCards,
)
from app.recommender.fake_guideline import FakeGuidelineSearch
from app.recommender.generator_types import GeneratedCard, GenerationError
from app.services.fake_patient_data import (
    ACTIVE_ID,
    PATIENT_WITH_ACTIVE,
    SUMMARY_ON,
    FakePatientData,
)
from app.services.item_rules import validate_generated_card
from app.services.ports import IntakeSummary, PatientDataPort
from tests.agent.card_replies import CARD_JSON, card_replies
from tests.agent.conftest import TRACING_ENV_NAMES
from tests.agent.payloads import (
    MockAnthropic,
    Reply,
    attach,
    error_reply,
    mocked_real_model,
    text,
    tool_reply,
)
from tests.agent.support import SEARCH_TOOL, SUMMARY_TOOL
from tests.contracts.recommendation_generator import RecommendationGeneratorContract
from tests.jobs.support import TIMEOUT
from tests.services.chat_turn_support import HangingPatientData
from tests.support.settings import real_agent_settings

PATIENT_ID = PATIENT_WITH_ACTIVE
DEMO_DAY = date(2026, 11, 25)  # FakePatientData 기본 기준일(`SUMMARY_ON`)과 다른 시연일
MOCK_ERROR_TEXT = "모의 오류"  # `MockAnthropic`이 오류 응답 본문에 싣는 문장


def make_summary(on: date = SUMMARY_ON) -> IntakeSummary:
    """생성 서비스가 넘기는 14일 요약 모양. 생성기는 `period_end`(시연일)만 쓴다."""
    return IntakeSummary(
        patient_id=PATIENT_ID,
        period_start=on - timedelta(days=13),
        period_end=on,
        daily=(),
        alert=None,
        frequently_left_menus=(),
    )


class RecordingPatientData(FakePatientData):
    """요약 조회 인자 `(patient_id, days, on)`를 기록하는 환자 데이터 포트."""

    def __init__(self) -> None:
        super().__init__()
        self.summary_calls: list[tuple[str, int, date]] = []

    async def get_intake_summary(self, patient_id: str, days: int, on: date) -> IntakeSummary:
        self.summary_calls.append((patient_id, days, on))
        return await super().get_intake_summary(patient_id, days, on)


class TracingProbe(MockAnthropic):
    """모델 요청을 받을 때마다 그 시점의 `tracing_is_enabled()` 값을 기록하는 모의 API."""

    def __init__(self, replies: Sequence[Reply]) -> None:
        super().__init__(replies)
        self.tracing: list[bool | str] = []

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.tracing.append(tracing_is_enabled())
        return super().handle(request)


def make_generator(
    replies: Sequence[Reply] | None = None,
    *,
    patient_data: PatientDataPort | None = None,
) -> tuple[AgentRecommendationGenerator, MockAnthropic]:
    """모의 전송 모델로 만든 생성기와 그 모의 API. `replies` 기본은 `card_replies()`."""
    model, mock = mocked_real_model(card_replies() if replies is None else replies)
    generator = AgentRecommendationGenerator(
        model, patient_data or FakePatientData(), FakeGuidelineSearch()
    )
    return generator, mock


async def generate(
    generator: AgentRecommendationGenerator, summary: IntakeSummary | None = None
) -> GeneratedCard:
    used = summary or make_summary()
    async with asyncio.timeout(TIMEOUT):
        return await generator.generate(used.patient_id, used)


async def generation_error(replies: Sequence[Reply]) -> GenerationError:
    """`replies`로 생성기를 돌려 난 `GenerationError`."""
    generator, _ = make_generator(replies)
    with pytest.raises(GenerationError) as caught:
        await generate(generator)
    return caught.value


class _StubAgent:
    """`ainvoke`가 정해 둔 상태를 돌려주거나 정해 둔 예외를 내는 그래프 대역."""

    def __init__(self, state: dict[str, Any] | None = None, error: Exception | None = None) -> None:
        self._state = state or {}
        self._error = error

    async def ainvoke(self, payload: dict[str, Any], *args: Any, **kwargs: Any) -> dict[str, Any]:
        if self._error is not None:
            raise self._error
        return self._state


# ---------------------------------------------------------------- 계약


class TestAgentGeneratorContract(RecommendationGeneratorContract):
    @pytest.fixture
    def generator(self) -> AgentRecommendationGenerator:
        return make_generator()[0]

    @pytest.fixture
    def summary(self) -> IntakeSummary:
        return make_summary()


# ---------------------------------------------------------------- 정상


async def test_generate_returns_card_from_structured_output() -> None:
    generator, mock = make_generator()

    card = await generate(generator)

    validate_generated_card(card)
    assert [item.item_id for item in card.items] == ["rx1", "rx2"]
    assert card.cautions == ("의료진 확인이 필요합니다",)
    assert len(mock.raw) == 2


async def test_generate_sends_card_request_without_patient_id() -> None:
    generator, mock = make_generator()

    await generate(generator)

    first = mock.bodies[0]
    user = first["messages"][0]
    assert user["role"] == "user"
    content = user["content"]
    texts = [content] if isinstance(content, str) else [block["text"] for block in content]
    assert texts == [CARD_REQUEST]
    assert PATIENT_ID not in json.dumps(user, ensure_ascii=False)
    assert first["system"] == CARD_SYSTEM_PROMPT
    assert [tool["name"] for tool in first["tools"]] == [SUMMARY_TOOL, SEARCH_TOOL]


async def test_generate_reads_summary_on_demo_day() -> None:
    port = RecordingPatientData()
    generator, _ = make_generator(patient_data=port)

    await generate(generator, make_summary(on=DEMO_DAY))

    assert port.summary_calls == [(PATIENT_ID, 7, DEMO_DAY)]


async def test_generate_logs_nothing_on_success(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger=agent_generator.__name__)
    generator, _ = make_generator()

    await generate(generator)

    assert [r for r in caplog.records if r.name == agent_generator.__name__] == []


# ---------------------------------------------------------------- 오류 변환 (스펙 3.3)


async def test_model_http_error_becomes_generation_error() -> None:
    err = await generation_error([error_reply(400)])

    # langchain-anthropic은 SDK 오류를 `BadRequestError` 하위 클래스로 바꿔 올린다.
    # 메시지에는 그 종류 이름만 싣는다.
    model_error = err.__cause__
    assert isinstance(model_error, ModelCallError)
    assert isinstance(model_error.__cause__, BadRequestError)
    assert str(err) == f"ModelCallError({type(model_error.__cause__).__name__})"
    assert MOCK_ERROR_TEXT not in str(err)


async def test_invalid_structured_output_becomes_generation_error() -> None:
    err = await generation_error([Reply((text("not json"),))])

    assert str(err) == "ModelCallError(StructuredOutputValidationError)"
    assert "not json" not in str(err)


async def test_recursion_limit_becomes_generation_error() -> None:
    looping = [
        tool_reply(f"sig-{n}", (f"toolu_{n}", SUMMARY_TOOL, {"days": 7}))
        for n in range(RECURSION_LIMIT)
    ]

    err = await generation_error(looping)

    assert str(err) == "GraphRecursionError"


@pytest.mark.parametrize(
    "state",
    [
        pytest.param({"messages": []}, id="missing"),
        pytest.param({"messages": [], "structured_response": None}, id="none"),
        pytest.param({"messages": [], "structured_response": {"items": []}}, id="not-card-output"),
    ],
)
async def test_missing_structured_response_becomes_generation_error(
    monkeypatch: pytest.MonkeyPatch, state: dict[str, Any]
) -> None:
    # 실제 그래프는 구조화 출력이 없으면 예외를 낸다(`StructuredOutputValidationError`).
    # 그래서 모의 전송 대신 그래프 대역으로 이 상태를 만든다.
    monkeypatch.setattr(agent_generator, "build_card_agent", lambda *_args: _StubAgent(state))
    generator, _ = make_generator(())

    with pytest.raises(GenerationError) as caught:
        await generate(generator)

    assert str(caught.value) == agent_generator.MISSING_OUTPUT_MESSAGE
    assert "items" not in str(caught.value)


async def test_stub_with_card_output_is_converted(monkeypatch: pytest.MonkeyPatch) -> None:
    # 대역 경로가 성공도 가르는지 확인한다(구조화 출력 없음 테스트의 대조군).
    output = CardOutput.model_validate(CARD_JSON)
    stub = _StubAgent({"messages": [], "structured_response": output})
    monkeypatch.setattr(agent_generator, "build_card_agent", lambda *_args: stub)
    generator, _ = make_generator(())

    card = await generate(generator)

    assert [item.item_id for item in card.items] == ["rx1", "rx2"]


def _broken_build(*_args: object) -> object:
    raise RuntimeError("그래프 생성 실패")


@pytest.mark.parametrize(
    ("build", "message"),
    [
        pytest.param(_broken_build, "그래프 생성 실패", id="build"),
        # 그래프 실행(`try` 안)에서 난 예외도 `GenerationError`로 감싸지 않는다.
        pytest.param(
            lambda *_args: _StubAgent(error=RuntimeError("그래프 실행 실패")),
            "그래프 실행 실패",
            id="invoke",
        ),
    ],
)
async def test_other_exception_propagates_unchanged(
    monkeypatch: pytest.MonkeyPatch, build: Any, message: str
) -> None:
    monkeypatch.setattr(agent_generator, "build_card_agent", build)
    generator, _ = make_generator(())

    with pytest.raises(RuntimeError, match=message):
        await generate(generator)


async def test_cancellation_during_tool_propagates() -> None:
    port = HangingPatientData(FakePatientData())
    # 대역은 나머지 포트 메서드를 `__getattr__`로 넘겨 구조 타입 검사를 통과하지 못한다.
    generator, _ = make_generator(patient_data=cast(PatientDataPort, port))
    summary = make_summary()

    task = asyncio.create_task(generator.generate(PATIENT_ID, summary))
    await asyncio.wait_for(port.entered.wait(), TIMEOUT)
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, TIMEOUT)


# ---------------------------------------------------------------- 추적 꺼짐


async def test_model_requests_run_with_tracing_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in TRACING_ENV_NAMES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("LANGSMITH_TRACING", "true")
    monkeypatch.setenv("LANGSMITH_ENDPOINT", "http://127.0.0.1:9")  # 닫힌 로컬 포트
    monkeypatch.setenv("LANGSMITH_API_KEY", "test-key")
    get_env_var.cache_clear()
    assert tracing_is_enabled() is True

    probe = TracingProbe(card_replies())
    base = wiring.AGENT_MODELS["real"](real_agent_settings())
    assert isinstance(base, ChatAnthropic)
    model = attach(base, probe)
    generator = AgentRecommendationGenerator(model, FakePatientData(), FakeGuidelineSearch())
    await generate(generator)

    assert len(probe.raw) == 2
    assert probe.tracing == [False] * len(probe.raw)


# ---------------------------------------------------------------- ReadOnlyCards


async def test_read_only_cards_current_reads_port() -> None:
    cards = ReadOnlyCards(FakePatientData(), PATIENT_ID)

    card = await cards.current()

    assert card is not None
    assert card.recommendation_id == ACTIVE_ID


async def test_read_only_cards_save_raises() -> None:
    cards = ReadOnlyCards(FakePatientData(), PATIENT_ID)
    current = await cards.current()
    assert current is not None

    with pytest.raises(RuntimeError):
        await cards.save(current.recommendation_id, current.items, current.updated_at)
