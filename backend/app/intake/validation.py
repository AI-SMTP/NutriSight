"""섭취 추정 결과 검증 (스펙 3.6 3단계).

어댑터가 돌려준 결과가 계약을 지키는지 저장 전에 확인한다. 위반이면
`InvalidEstimationError`를 던지고, 통과하면 비율을 0.1 단위로 정규화한 새 결과를 돌려준다.
"""

from __future__ import annotations

from dataclasses import replace

from app.intake.types import (
    EstimationRequest,
    EstimationResult,
    QualityIssue,
    SlotEstimate,
    SlotStatus,
)

FRACTION_STEP_TOLERANCE = 1e-9  # 0.1 단위 판정 허용 오차
FRACTION_DECIMALS = 1


class InvalidEstimationError(ValueError):
    """추정 결과가 인터페이스 계약을 어겼다. `reason`은 비어 있지 않은 위반 사유다."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def validate_estimation(
    request: EstimationRequest, result: object, estimator_name: str
) -> EstimationResult:
    """`result`를 검사하고 비율을 `round(x, 1)`로 정규화한 새 결과를 돌려준다.

    입력 객체는 고치지 않는다. 위반이면 `InvalidEstimationError`를 던진다.
    """
    if not isinstance(result, EstimationResult):
        raise InvalidEstimationError(f"result is not EstimationResult: {type(result).__name__}")
    if result.meal_order_id != request.meal_order_id:
        raise InvalidEstimationError("meal_order_id does not match request")
    expected_basis = f"vlm:{estimator_name}"
    if result.estimate_basis != expected_basis:
        raise InvalidEstimationError(
            f"estimate_basis {result.estimate_basis!r} != {expected_basis!r}"
        )
    if not isinstance(result.image_status, SlotStatus):
        raise InvalidEstimationError("image_status is not SlotStatus")
    _check_issues(result.image_issues, "image_issues")

    # 사진 전체 판단 불가면 칸 목록은 검사하지도 저장하지도 않는다.
    if result.image_status is SlotStatus.NOT_DETERMINABLE:
        return replace(result)

    _check_slot_ids(request, result.slots)
    return replace(result, slots=tuple(_validate_slot(slot) for slot in result.slots))


def _check_issues(issues: object, field: str) -> None:
    if not isinstance(issues, tuple | list):
        raise InvalidEstimationError(f"{field} is not a sequence")
    if not all(isinstance(issue, QualityIssue) for issue in issues):
        raise InvalidEstimationError(f"{field} contains unknown value")


def _check_slot_ids(request: EstimationRequest, slots: object) -> None:
    """요청한 칸이 빠짐없이 한 번씩 있고 다른 칸이 없는지 본다.

    dataclass는 필드 타입을 강제하지 않으므로 칸 목록 모양도 여기서 확인한다.
    """
    if not isinstance(slots, tuple | list) or not all(
        isinstance(slot, SlotEstimate) and isinstance(slot.slot_id, str) for slot in slots
    ):
        raise InvalidEstimationError("slots is not a sequence of SlotEstimate with str slot_id")
    actual = [slot.slot_id for slot in slots]
    expected = [spec.slot_id for spec in request.slots]
    if len(actual) != len(set(actual)):
        raise InvalidEstimationError("duplicated slot_id")
    missing = sorted(set(expected) - set(actual))
    extra = sorted(set(actual) - set(expected))
    if missing or extra:
        raise InvalidEstimationError(f"slot mismatch: missing={missing} extra={extra}")


def _validate_slot(slot: SlotEstimate) -> SlotEstimate:
    if not isinstance(slot.status, SlotStatus):
        raise InvalidEstimationError(f"{slot.slot_id}: status is not SlotStatus")
    _check_issues(slot.quality_issues, f"{slot.slot_id}: quality_issues")

    fraction = slot.intake_fraction_est
    if slot.status is SlotStatus.NOT_DETERMINABLE:
        if fraction is not None:
            raise InvalidEstimationError(f"{slot.slot_id}: not_determinable slot has fraction")
        return replace(slot)

    if isinstance(fraction, bool) or not isinstance(fraction, int | float):
        raise InvalidEstimationError(f"{slot.slot_id}: fraction is not a number")
    if not 0 <= fraction <= 1:
        raise InvalidEstimationError(f"{slot.slot_id}: fraction out of range 0~1")
    if abs(fraction * 10 - round(fraction * 10)) > FRACTION_STEP_TOLERANCE:
        raise InvalidEstimationError(f"{slot.slot_id}: fraction is not a multiple of 0.1")
    return replace(slot, intake_fraction_est=round(float(fraction), FRACTION_DECIMALS))
