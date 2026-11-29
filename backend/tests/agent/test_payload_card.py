"""카드 구조화 출력 그래프의 요청 본문과 결과 변환 (대화 스펙 G7·3.5, 계획 Story 9).

`ProviderStrategy`는 `tool_choice` 없이 `output_config.format`을 보낸다. `ToolStrategy`는
`tool_choice` `any`를 보내는데 Opus 5.5·Sonnet 5.5가 400으로 거부한다(스펙 1.1). 이 프로젝트가
`ToolStrategy`를 피하는 이유를 회귀 확인으로 남긴다.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from anthropic import BadRequestError
from langchain.agents import create_agent
from langchain.agents.structured_output import ToolStrategy
from langchain_core.messages import HumanMessage
from langgraph.errors import GraphRecursionError

from app import wiring
from app.recommender.agent.card_schema import CardOutput, DraftItem, EvidenceIn
from app.recommender.agent.graph import (
    CARD_SYSTEM_PROMPT,
    RECURSION_LIMIT,
    ModelCallError,
    build_card_agent,
)
from app.recommender.agent.tools import PatientScope, build_read_tools
from app.recommender.agent_generator import CARD_REQUEST
from app.recommender.generator_types import GeneratedCard
from app.services.fake_patient_data import ALT_SUMMARY_ON, PATIENT_WITH_TIE
from app.services.item_rules import validate_generated_card
from app.services.ports import AddedBy, PrescriptionType
from tests.agent.card_replies import CARD_JSON, card_replies
from tests.agent.payloads import (
    MockAnthropic,
    Reply,
    error_reply,
    mocked_real_model,
    section_bytes,
    text,
    tool_reply,
    tool_use,
)
from tests.agent.support import DRAFT_TOOL, SEARCH_TOOL, SUMMARY_TOOL, make_scope
from tests.jobs.support import TIMEOUT

FORBIDDEN_TOOL_CHOICES = {"any", "tool"}


async def run_card_agent(
    scope: PatientScope, replies: Sequence[Reply] | None = None
) -> tuple[dict[str, Any], MockAnthropic]:
    """카드 그래프에 카드 요청을 한 번 넣는다. `replies`가 없으면 `card_replies()`."""
    model, mock = mocked_real_model(card_replies() if replies is None else replies)
    agent = build_card_agent(model, scope)
    async with asyncio.timeout(TIMEOUT):
        state = await agent.ainvoke({"messages": [HumanMessage(CARD_REQUEST)]})
    return state, mock


# ---------------------------------------------------------------- CardOutput 변환


def test_to_generated_card_marks_items_as_agent_and_keeps_order() -> None:
    output = CardOutput.model_validate(CARD_JSON)

    card = output.to_generated_card()

    assert isinstance(card, GeneratedCard)
    assert [item.item_id for item in card.items] == ["rx1", "rx2"]
    assert all(item.added_by is AddedBy.AGENT for item in card.items)
    assert card.items[0].type is PrescriptionType.FOOD_FORTIFICATION
    assert card.items[0].review_date == date(2026, 12, 3)
    assert card.items[0].evidence[0].doc_id == "kdris-2020"
    assert card.cautions == ("의료진 확인이 필요합니다",)
    validate_generated_card(card)


def test_card_output_reuses_draft_item_schema() -> None:
    output = CardOutput(
        items=[
            DraftItem(
                item_id="rx1",
                type=PrescriptionType.OTHER,
                title="t",
                detail="",
                duration_days=None,
                review_date=None,
                evidence=[EvidenceIn(doc_id="d", section="s")],
            )
        ],
        cautions=[],
    )

    assert output.to_generated_card().cautions == ()
    assert set(CardOutput.model_fields) == {"items", "cautions"}


# ---------------------------------------------------------------- 카드 프롬프트·도구


@pytest.mark.parametrize(
    "phrase",
    [
        "요양병원",
        "한국어",
        "조회 도구로만",
        "requires_clinical_review",
        "단정하지 않는다",
        "구조화 출력으로만",
        "초안",
    ],
)
def test_card_system_prompt_states_rule(phrase: str) -> None:
    assert phrase in CARD_SYSTEM_PROMPT


def test_card_system_prompt_does_not_ask_to_edit_cards() -> None:
    assert DRAFT_TOOL not in CARD_SYSTEM_PROMPT
    assert "고친다" not in CARD_SYSTEM_PROMPT


# ---------------------------------------------------------------- 요청 본문 (G7)


async def test_card_agent_requests_use_output_format_without_forced_tool_choice() -> None:
    state, mock = await run_card_agent(make_scope())

    assert len(mock.bodies) == 2
    for body in mock.bodies:
        assert body.get("tool_choice", {}).get("type") not in FORBIDDEN_TOOL_CHOICES
        assert body["output_config"]["format"]["type"] == "json_schema"
        assert body["system"] == CARD_SYSTEM_PROMPT
        assert [tool["name"] for tool in body["tools"]] == [SUMMARY_TOOL, SEARCH_TOOL]
    card = state["structured_response"].to_generated_card()
    validate_generated_card(card)
    assert [item.item_id for item in card.items] == ["rx1", "rx2"]


async def test_card_agent_request_sections_do_not_vary_by_patient_or_date() -> None:
    _, first = await run_card_agent(make_scope())
    _, other = await run_card_agent(make_scope(patient_id=PATIENT_WITH_TIE, on=ALT_SUMMARY_ON))

    for key in ("system", "tools", "output_config"):
        assert section_bytes(first.bodies[0], key) == section_bytes(other.bodies[0], key)


async def test_tool_strategy_forces_tool_choice_any() -> None:
    # 회귀 확인: `ToolStrategy`를 쓰면 `tool_choice.type == "any"`가 나가 5.5 모델이 거부한다.
    answer = tool_use("toolu_card", "CardOutput", CARD_JSON)
    model, mock = mocked_real_model([Reply((answer,), stop_reason="tool_use")])
    agent = create_agent(
        model,
        tools=list(build_read_tools(make_scope())),
        response_format=ToolStrategy(CardOutput),
    )
    async with asyncio.timeout(TIMEOUT):
        await agent.ainvoke({"messages": [HumanMessage(CARD_REQUEST)]})

    assert mock.bodies[0]["tool_choice"]["type"] == "any"


async def test_card_agent_wraps_model_error() -> None:
    with pytest.raises(ModelCallError) as caught:
        await run_card_agent(make_scope(), [error_reply(400)])

    assert isinstance(caught.value.__cause__, BadRequestError)


async def test_card_agent_wraps_invalid_structured_output_as_model_error() -> None:
    # 구조화 출력 파싱은 모델 호출 미들웨어 안에서 돈다. 형식 위반도 `model_error`로 분류된다.
    with pytest.raises(ModelCallError) as caught:
        await run_card_agent(make_scope(), [Reply((text("not json"),))])

    assert type(caught.value.__cause__).__name__ == "StructuredOutputValidationError"


async def test_card_agent_stops_at_recursion_limit() -> None:
    looping = [
        tool_reply(f"sig-{n}", (f"toolu_{n}", SUMMARY_TOOL, {"days": 7}))
        for n in range(RECURSION_LIMIT)
    ]
    model, mock = mocked_real_model(looping)
    agent = build_card_agent(model, make_scope())

    async with asyncio.timeout(TIMEOUT):
        with pytest.raises(GraphRecursionError, match=f"Recursion limit of {RECURSION_LIMIT} "):
            await agent.ainvoke({"messages": [HumanMessage(CARD_REQUEST)]})
    assert len(mock.raw) == RECURSION_LIMIT // 2


def test_card_agent_is_not_registered_in_wiring() -> None:
    # 이 토픽에서 카드 그래프는 G7 테스트와 확인 스크립트만 쓴다(스펙 3.5).
    assert "build_card_agent" not in Path(wiring.__file__).read_text(encoding="utf-8")
