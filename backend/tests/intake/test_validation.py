"""섭취 추정 결과 검증 `validate_estimation` 테스트 (스펙 3.6 3단계 결과 검증 표)."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from app.intake.types import (
    EstimationRequest,
    EstimationResult,
    QualityIssue,
    SlotEstimate,
    SlotSpec,
    SlotStatus,
)
from app.intake.validation import InvalidEstimationError, validate_estimation

ESTIMATOR_NAME = "fake"
MEAL_ORDER_ID = "NS07_2026-11-23_lunch"


def _request() -> EstimationRequest:
    return EstimationRequest(
        meal_order_id=MEAL_ORDER_ID,
        baseline_image=Path("baseline.jpg"),
        post_image=Path("post.jpg"),
        slots=(
            SlotSpec(slot_id="slot_1", menu_name="쌀밥", served_g=210.0, position="좌상"),
            SlotSpec(slot_id="slot_2", menu_name="두부조림", served_g=60.0, position="우상"),
        ),
    )


def _slot(slot_id: str, fraction: Any = 0.5, status: Any = SlotStatus.ESTIMATED, **kw: Any):
    return SlotEstimate(
        slot_id=slot_id, intake_fraction_est=fraction, status=status, note="근거", **kw
    )


def _result(**overrides: Any) -> EstimationResult:
    base = EstimationResult(
        meal_order_id=MEAL_ORDER_ID,
        slots=(_slot("slot_1", 1.0), _slot("slot_2", 0.5)),
        image_status=SlotStatus.ESTIMATED,
        image_issues=(),
        estimate_basis=f"vlm:{ESTIMATOR_NAME}",
        model_id="fake",
        latency_ms=12,
        raw_response="{}",
    )
    return replace(base, **overrides)


def _with_second_slot(**slot_kw: Any) -> EstimationResult:
    return _result(slots=(_slot("slot_1", 1.0), _slot("slot_2", **slot_kw)))


INVALID_CASES = [
    pytest.param(_with_second_slot(fraction=0.25), id="fraction_0_25"),
    pytest.param(_with_second_slot(fraction=True), id="fraction_bool"),
    pytest.param(_with_second_slot(status="estimated"), id="slot_status_plain_string"),
    pytest.param(
        _with_second_slot(quality_issues=(QualityIssue.BLUR, "smudge")),
        id="unknown_quality_issue",
    ),
    pytest.param(_result(estimate_basis="vlm:other"), id="basis_other_estimator"),
    pytest.param(_result(slots=(_slot("slot_1", 1.0),)), id="slot_missing"),
    pytest.param(
        _result(slots=(_slot("slot_1", 1.0), _slot("slot_2"), _slot("slot_9"))),
        id="slot_extra",
    ),
    pytest.param(
        _result(slots=(_slot("slot_1", 1.0), _slot("slot_1", 0.5))),
        id="slot_duplicated",
    ),
    pytest.param(_with_second_slot(fraction=1.1), id="fraction_above_one"),
    pytest.param(_with_second_slot(fraction=-0.1), id="fraction_negative"),
    pytest.param(_with_second_slot(fraction=None), id="estimated_slot_without_fraction"),
    pytest.param(
        _with_second_slot(fraction=0.5, status=SlotStatus.NOT_DETERMINABLE),
        id="not_determinable_slot_with_fraction",
    ),
    pytest.param(_result(meal_order_id="OTHER"), id="meal_order_mismatch"),
    pytest.param(_result(image_status="estimated"), id="image_status_plain_string"),
    pytest.param(_result(image_issues=("blur",)), id="image_issue_plain_string"),
    # dataclass는 필드 타입을 강제하지 않는다. 모양이 어긋나도 TypeError가 아니라 위반으로 본다.
    pytest.param(_result(image_issues=None), id="image_issues_not_sequence"),
    pytest.param(_result(slots=None), id="slots_not_sequence"),
    pytest.param(_result(slots=({"slot_id": "slot_1"}, _slot("slot_2"))), id="slot_not_dataclass"),
    pytest.param(
        _result(slots=(_slot("slot_1", 1.0), _slot("slot_2"), _slot(1), _slot("slot_9"))),
        id="slot_id_not_str",
    ),
    pytest.param(_with_second_slot(quality_issues=None), id="slot_issues_not_sequence"),
]


@pytest.mark.parametrize("result", INVALID_CASES)
def test_validate_estimation_rejects_invalid_result(result: EstimationResult) -> None:
    with pytest.raises(InvalidEstimationError) as excinfo:
        validate_estimation(_request(), result, ESTIMATOR_NAME)
    assert str(excinfo.value).strip() != ""
    assert excinfo.value.reason.strip() != ""


def test_validate_estimation_rejects_non_result_instance() -> None:
    with pytest.raises(InvalidEstimationError) as excinfo:
        validate_estimation(_request(), {"meal_order_id": MEAL_ORDER_ID}, ESTIMATOR_NAME)
    assert excinfo.value.reason.strip() != ""


def test_validate_estimation_normalizes_float_noise_without_mutating_input() -> None:
    result = _with_second_slot(fraction=0.30000000000000004)

    validated = validate_estimation(_request(), result, ESTIMATOR_NAME)

    fractions = [slot.intake_fraction_est for slot in validated.slots]
    assert fractions == [pytest.approx(1.0), 0.3]
    assert validated.slots[1].intake_fraction_est == round(0.3, 1)
    assert result.slots[1].intake_fraction_est == 0.30000000000000004
    assert validated is not result


def test_validate_estimation_accepts_int_fraction_and_not_determinable_slot() -> None:
    result = _result(
        slots=(
            _slot("slot_1", 1),
            _slot(
                "slot_2",
                None,
                SlotStatus.NOT_DETERMINABLE,
                quality_issues=(QualityIssue.ANGLE,),
            ),
        )
    )

    validated = validate_estimation(_request(), result, ESTIMATOR_NAME)

    assert validated.slots[0].intake_fraction_est == pytest.approx(1.0)
    assert validated.slots[1].intake_fraction_est is None
    assert validated.slots[1].quality_issues == (QualityIssue.ANGLE,)


@pytest.mark.parametrize(
    "slots",
    [
        pytest.param((), id="empty_slots"),
        pytest.param((_slot("slot_9", 0.25, "estimated"),), id="mismatched_slots"),
    ],
)
def test_validate_estimation_accepts_image_not_determinable_with_any_slots(
    slots: tuple[SlotEstimate, ...],
) -> None:
    result = _result(
        slots=slots,
        image_status=SlotStatus.NOT_DETERMINABLE,
        image_issues=(QualityIssue.BLUR,),
    )

    validated = validate_estimation(_request(), result, ESTIMATOR_NAME)

    assert validated.image_status is SlotStatus.NOT_DETERMINABLE
    assert validated.image_issues == (QualityIssue.BLUR,)
