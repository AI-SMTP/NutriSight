"""섭취 추정 분석 로그 (스펙 3.6 4단계).

호출 결과를 JSON Lines 파일에 한 줄씩 덧붙인다. 검증에 실패한 응답도 남긴다.
환자 이름 등 개인정보는 넣지 않고, 식별자는 사진·발주 ID만 쓴다.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def append_intake_log(
    path: Path, *, photo_id: str, estimator: str, result: object, at: str
) -> None:
    """`result`를 한 줄 JSON으로 `path`에 덧붙인다. 상위 디렉토리가 없으면 만든다.

    `result`는 검증 전 응답이라 `EstimationResult`가 아니거나 필드 타입이 어긋날 수 있다.
    없는 필드는 `null`로, 직렬화할 수 없는 값은 문자열로 남긴다. `raw_response` 필드가 없는
    응답은 응답 자체의 `repr`을 남긴다.
    """
    record = {
        "photo_id": photo_id,
        "meal_order_id": getattr(result, "meal_order_id", None),
        "estimator": estimator,
        "model_id": getattr(result, "model_id", None),
        "latency_ms": getattr(result, "latency_ms", None),
        "image_status": getattr(result, "image_status", None),
        "image_issues": _as_list(getattr(result, "image_issues", None)),
        "slots": _slot_records(getattr(result, "slots", None)),
        "raw_response": getattr(result, "raw_response", repr(result)),
        "at": at,
    }
    line = json.dumps(record, ensure_ascii=False, default=str)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(f"{line}\n")


def _as_list(value: object) -> Any:
    """튜플·리스트는 리스트로 바꾸고 그 밖의 값은 그대로 둔다(직렬화 때 문자열이 된다)."""
    return list(value) if isinstance(value, tuple | list) else value


def _slot_records(slots: object) -> Any:
    if not isinstance(slots, tuple | list):
        return slots
    return [_slot_record(slot) for slot in slots]


def _slot_record(slot: object) -> dict[str, Any]:
    return {
        "slot_id": getattr(slot, "slot_id", None),
        "intake_fraction_est": getattr(slot, "intake_fraction_est", None),
        "status": getattr(slot, "status", None),
        "quality_issues": _as_list(getattr(slot, "quality_issues", None)),
        "note": getattr(slot, "note", None),
    }
