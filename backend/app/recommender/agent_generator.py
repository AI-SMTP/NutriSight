"""카드 구조화 출력 그래프를 감싼 실제 추천 생성기 (스펙 3.2·3.3).

`build_card_agent`로 환자 한 명의 카드 한 장을 만들어 `GeneratedCard`로 돌려준다. 모델 호출 실패·
단계 상한 초과·구조화 출력 없음은 `GenerationError`로 바꿔 생성 서비스가 `failed` 카드를 저장하게
한다. 취소와 그 밖의 예외는 그대로 올린다. 재시도와 측정 로그는 두지 않는다.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage
from langgraph.errors import GraphRecursionError
from langsmith import tracing_context

from app.recommender.agent.card_schema import CardOutput
from app.recommender.agent.graph import ModelCallError, build_card_agent
from app.recommender.agent.tools import PatientScope
from app.recommender.generator_types import GeneratedCard, GenerationError
from app.recommender.guideline_types import GuidelineSearch
from app.services.ports import (
    IntakeSummary,
    PatientDataPort,
    RecommendationCard,
    RecommendationItem,
)

# R1에서 쓴 사용자 문장. 환자 정보는 싣지 않고 그래프가 도구로 조회한다.
CARD_REQUEST = "이 환자의 추천 카드를 만들어 줘"
# 도구 실패 로그에만 쓰이는 스레드 ID. 카드 생성은 대화 스레드가 없다.
CARD_THREAD_ID = "card-generation"
MISSING_OUTPUT_MESSAGE = "구조화 출력이 없다"


class ReadOnlyCards:
    """환자 데이터 포트로 현재 카드만 읽는 `ChatCards`. 카드 그래프는 저장 도구를 붙이지 않는다."""

    def __init__(self, patient_data: PatientDataPort, patient_id: str) -> None:
        self._patient_data = patient_data
        self._patient_id = patient_id

    async def current(self) -> RecommendationCard | None:
        return await self._patient_data.get_recommendation(self._patient_id)

    async def save(
        self,
        recommendation_id: str,
        edits: tuple[RecommendationItem, ...],
        expected_updated_at: datetime,
    ) -> RecommendationCard:
        raise RuntimeError("카드 생성기는 추천 카드를 고치지 않는다")


@dataclass(frozen=True, slots=True)
class AgentRecommendationGenerator:
    """카드 그래프로 추천 카드를 만드는 `RecommendationGenerator` 구현.

    세 의존성은 등록 테스트와 수동 확인 스크립트가 읽을 수 있게 공개 필드로 둔다.
    """

    model: BaseChatModel
    patient_data: PatientDataPort
    guideline_search: GuidelineSearch

    async def generate(self, patient_id: str, summary: IntakeSummary) -> GeneratedCard:
        """`summary.period_end`를 시연일로 카드 한 장을 만든다. 실패하면 `GenerationError`."""
        scope = PatientScope(
            patient_id=patient_id,
            thread_id=CARD_THREAD_ID,
            on=summary.period_end,
            patient_data=self.patient_data,
            guideline_search=self.guideline_search,
            cards=ReadOnlyCards(self.patient_data, patient_id),
        )
        agent = build_card_agent(self.model, scope)
        # 원래 예외 문자열에는 요청 본문(환자 정보)이 섞일 수 있어 종류 이름만 옮긴다.
        try:
            # 셸 설정과 무관하게 환자 정보가 LangSmith로 나가지 않게 한다.
            with tracing_context(enabled=False):
                state = await agent.ainvoke({"messages": [HumanMessage(CARD_REQUEST)]})
        except (ModelCallError, GraphRecursionError) as err:
            raise GenerationError(_error_name(err)) from err
        output = state.get("structured_response")
        if not isinstance(output, CardOutput):
            raise GenerationError(MISSING_OUTPUT_MESSAGE)
        return output.to_generated_card()


def _error_name(err: Exception) -> str:
    """`<예외 종류>(<원인 예외 종류>)`. 원인이 없으면 `<예외 종류>`."""
    cause = err.__cause__
    name = type(err).__name__
    return name if cause is None else f"{name}({type(cause).__name__})"
