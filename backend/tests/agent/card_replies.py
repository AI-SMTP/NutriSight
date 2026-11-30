"""카드 그래프 테스트가 함께 쓰는 카드 JSON과 모의 응답 묶음.

`card_replies()`는 요약 도구 호출 한 번 뒤 `CARD_JSON` 본문을 내는 응답 두 개다. 카드 그래프
요청 본문 테스트(`test_payload_card.py`)와 실제 생성기 테스트(`test_agent_generator.py`)가 쓴다.
"""

from __future__ import annotations

import json
from typing import Any

from tests.agent.payloads import Reply, text_reply, tool_reply
from tests.agent.support import SUMMARY_TOOL

SUMMARY_CALL_ID = "toolu_1"  # `card_replies()`의 요약 도구 호출 ID

CARD_JSON: dict[str, Any] = {
    "items": [
        {
            "item_id": "rx1",
            "type": "food_fortification",
            "title": "식사 강화 7일",
            "detail": "단백질 반찬 강화",
            "duration_days": 7,
            "review_date": "2026-12-03",
            "evidence": [{"doc_id": "kdris-2020", "section": "3.2"}],
        },
        {
            "item_id": "rx2",
            "type": "monitoring_review",
            "title": "섭취 재평가",
            "detail": "",
            "duration_days": None,
            "review_date": None,
            "evidence": [],
        },
    ],
    "cautions": ["의료진 확인이 필요합니다"],
}


def card_replies() -> tuple[Reply, ...]:
    """요약 조회 → 카드 JSON 본문."""
    final = text_reply("sig-2", json.dumps(CARD_JSON, ensure_ascii=False))
    return (tool_reply("sig-1", (SUMMARY_CALL_ID, SUMMARY_TOOL, {"days": 7})), final)
