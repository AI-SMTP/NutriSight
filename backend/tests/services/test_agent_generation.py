"""실제 생성기와 추천 생성 서비스 연결 통합 테스트 (스펙 G3, 계획 Story 2).

`create_recommendation`에 `AgentRecommendationGenerator`를 넣어 `active`·`failed` 카드 저장과
`recommendation.created` 발행을 확인한다. 생성기의 환자 데이터 포트는 시드 DB 복사본
(`service_db`)을 읽는 `SqlitePatientData`, 모델은 모의 전송을 붙인 `ChatAnthropic`이다.
네트워크는 쓰지 않는다.

`SqlitePatientData`는 env의 런타임이 필요하므로, env를 먼저 만들고
`dataclasses.replace(env.deps, generator=...)`로 생성기만 바꾼 새 deps를 쓴다(계획 P3).
"""

from __future__ import annotations

import dataclasses
import logging
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any

import pytest

from app.nutrition.fake import FakeNutritionEngine
from app.recommender.agent_generator import AgentRecommendationGenerator
from app.recommender.fake_guideline import FakeGuidelineSearch
from app.services.generation import RecommendationDeps, create_recommendation
from app.services.ports import AddedBy, RecommendationStatus
from app.services.sqlite_patient_data import SqlitePatientData
from tests.agent.card_replies import SUMMARY_CALL_ID, card_replies
from tests.agent.conftest import tracing_disabled as tracing_disabled
from tests.agent.payloads import (
    MOCK_ERROR_TEXT,
    MockAnthropic,
    Reply,
    error_reply,
    mocked_real_model,
    tool_result_json,
)
from tests.services.cards import read_card
from tests.services.generation import (
    NEW_ALERT,
    PATIENT,
    GenerationEnv,
    GenerationEnvs,
    add_alert,
    statuses,
)
from tests.storage.demo import DEMO

LOGGER = "app.services.generation"


@pytest.fixture
async def make(service_db: Path) -> AsyncIterator[GenerationEnvs]:
    async with GenerationEnvs(service_db) as factory:
        yield factory


def agent_deps(
    env: GenerationEnv, replies: Sequence[Reply]
) -> tuple[RecommendationDeps, MockAnthropic]:
    """env의 런타임으로 시드 DB를 읽는 실제 생성기를 넣은 deps와, 그 모델 요청을 받는 모의 API."""
    model, mock = mocked_real_model(replies)
    patient_data = SqlitePatientData(env.deps.db_path, env.runtime, FakeNutritionEngine())
    generator = AgentRecommendationGenerator(model, patient_data, FakeGuidelineSearch())
    return dataclasses.replace(env.deps, generator=generator), mock


def open_cards(db: Path) -> dict[str, str]:
    """그 환자의 `active`·`failed` 카드 ID → 상태."""
    return {rid: s for rid, s in statuses(db).items() if s in {"active", "failed"}}


def summary_result(body: dict[str, Any]) -> dict[str, Any]:
    """요청 본문에 실린 요약 도구 결과."""
    return tool_result_json(body, SUMMARY_CALL_ID)


async def test_manual_success_saves_active_agent_card(make, service_db):
    env = make()
    deps, mock = agent_deps(env, card_replies())

    card = await create_recommendation(PATIENT, mode="manual", deps=deps)

    assert card.status is RecommendationStatus.ACTIVE
    assert [item.item_id for item in card.items] == ["rx1", "rx2"]
    assert all(item.added_by is AddedBy.AGENT for item in card.items)
    created = env.created()
    assert len(created) == 1
    assert created[0]["status"] == "active"
    assert created[0]["recommendation_id"] == card.recommendation_id
    # DB를 새 연결로 다시 읽어 반환 카드와 같은 카드가 저장됐는지 본다.
    stored = read_card(service_db, card.recommendation_id)
    assert stored.status is RecommendationStatus.ACTIVE
    assert [item.item_id for item in stored.items] == ["rx1", "rx2"]
    assert open_cards(service_db) == {card.recommendation_id: "active"}
    # 시연일이 생성 서비스에서 생성기를 거쳐 요약 도구의 포트 호출까지 전달됐다.
    assert len(mock.bodies) == 2
    assert summary_result(mock.bodies[1])["period_end"] == DEMO.isoformat()


async def test_manual_model_error_saves_failed_card_and_logs_kind_only(make, service_db, caplog):
    env = make()
    deps, mock = agent_deps(env, [error_reply(400)])

    with caplog.at_level(logging.DEBUG):
        card = await create_recommendation(PATIENT, mode="manual", deps=deps)

    assert card.status is RecommendationStatus.FAILED
    assert (card.items, card.cautions) == ((), ())
    created = env.created()
    assert len(created) == 1
    assert created[0]["status"] == "failed"
    assert created[0]["recommendation_id"] == card.recommendation_id
    warnings = [
        r.getMessage() for r in caplog.records if r.name == LOGGER and r.levelno == logging.WARNING
    ]
    assert any("ModelCallError" in message for message in warnings)
    # 400은 재시도하지 않으므로 요청은 한 번이다(모의 응답 소진 경로와 구분).
    assert len(mock.raw) == 1
    # 오류 본문은 어떤 로거·수준으로도 나가지 않는다.
    assert MOCK_ERROR_TEXT not in caplog.text
    stored = read_card(service_db, card.recommendation_id)
    assert stored.status is RecommendationStatus.FAILED
    assert (stored.items, stored.cautions) == ((), ())
    assert open_cards(service_db) == {card.recommendation_id: "failed"}


async def test_auto_success_links_card_to_new_warning_alert(make, service_db):
    add_alert(service_db)  # 시연일의 새 warning 판정
    env = make()
    deps, mock = agent_deps(env, card_replies())

    card = await create_recommendation(PATIENT, mode="auto", deps=deps)

    assert card is not None
    assert card.status is RecommendationStatus.ACTIVE
    assert card.alert_id == NEW_ALERT
    stored = read_card(service_db, card.recommendation_id)
    assert stored.status is RecommendationStatus.ACTIVE
    assert stored.alert_id == NEW_ALERT
    assert len(mock.bodies) == 2
    result = summary_result(mock.bodies[1])
    assert result["period_end"] == DEMO.isoformat()
    # 시드 DB에 넣은 판정이 요약 도구 결과에 실린다: 포트가 DB를 실제로 읽었다.
    assert result["alert"] == {"level": "warning", "nutrients": ["protein"]}
