"""규칙 기반 판단 알고리즘 `RuleBasedNutritionEngine`.

`docs/nutrition-algorithm.md`의 규칙을 그대로 옮긴 상태 없는 구현이다.
입력을 고치지 않고 결과를 반올림하지 않는다.
"""

from __future__ import annotations

from app.intake.types import SlotStatus
from app.nutrition.types import MealNutrients, SlotIntake, SlotNutrition


class RuleBasedNutritionEngine:
    """규칙 기반 판단 알고리즘. 생성자·인스턴스 속성이 없다."""

    def meal_nutrients(
        self,
        slot_intakes: tuple[SlotIntake, ...],
        plan_slots: tuple[SlotNutrition, ...],
    ) -> MealNutrients:
        """칸별 섭취와 배식 계획을 `slot_id`로 연결해 끼니 영양량을 낸다.

        배식 계획에 없는 칸이 있거나 `estimated` 칸의 섭취율이 없거나 0~1 밖이면
        `ValueError`. 판단 불가 칸은 섭취율을 보지 않고 빼며 `incomplete=True`로 표시한다.
        배식 계획에만 있는 칸은 더하지 않는다.
        """
        plan_by_slot = {slot.slot_id: slot for slot in plan_slots}
        unknown_ids = [
            intake.slot_id for intake in slot_intakes if intake.slot_id not in plan_by_slot
        ]
        if unknown_ids:
            raise ValueError(f"배식 계획에 없는 칸: {', '.join(unknown_ids)}")

        energy_kcal = 0.0
        protein_g = 0.0
        incomplete = False
        for intake in slot_intakes:
            if intake.status == SlotStatus.NOT_DETERMINABLE:
                incomplete = True
                continue
            fraction = _validated_fraction(intake)
            slot = plan_by_slot[intake.slot_id]
            energy_kcal += fraction * slot.energy_kcal
            protein_g += fraction * slot.protein_g

        return MealNutrients(
            energy_kcal_est=energy_kcal,
            protein_g_est=protein_g,
            incomplete=incomplete,
        )


def _validated_fraction(intake: SlotIntake) -> float:
    """`estimated` 칸의 섭취율이 0~1 안인지 확인하고 돌려준다. 아니면 `ValueError`."""
    fraction = intake.intake_fraction_est
    if fraction is None or not 0.0 <= fraction <= 1.0:
        raise ValueError(f"칸 {intake.slot_id}의 섭취율이 0~1 범위가 아니다: {fraction}")
    return fraction
