"""규칙 기반 판단 알고리즘 `RuleBasedNutritionEngine`.

`docs/nutrition-algorithm.md`의 규칙을 그대로 옮긴 상태 없는 구현이다.
입력을 고치지 않고 결과를 반올림하지 않는다.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date

from app.intake.types import SlotStatus
from app.nutrition.kdri import kdri_target
from app.nutrition.types import (
    DailyTarget,
    MealNutrients,
    PatientProfile,
    SlotIntake,
    SlotNutrition,
    TargetRecord,
    TargetSource,
    WeightRecord,
)

# ESPEN 체중 기반 하루 목표 계수 (가이드 3절)
ESPEN_ENERGY_KCAL_PER_KG = 30.0
ESPEN_PROTEIN_G_PER_KG = 1.0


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

    def daily_target(
        self,
        profile: PatientProfile,
        targets: tuple[TargetRecord, ...],
        weights: tuple[WeightRecord, ...],
        on: date,
    ) -> DailyTarget:
        """진료팀 설정 → 체중(ESPEN) → 2025 섭취기준 순서로 그날 목표를 고른다.

        `on` 이후 날짜의 기록은 무시한다. 선택된 목표 기록의 `source`는 그대로 돌려준다.
        선택된 체중이 0 이하면 `ValueError`.
        """
        target = _latest_on_or_before(targets, lambda record: record.effective_from, on)
        if target is not None:
            return DailyTarget(
                energy_kcal=target.energy_kcal,
                protein_g=target.protein_g,
                source=target.source,
            )

        weight = _latest_on_or_before(weights, lambda record: record.measured_on, on)
        if weight is not None:
            return _espen_target(weight)

        return kdri_target(profile.sex, on.year - profile.birth_year)


def _latest_on_or_before[T](
    records: tuple[T, ...], record_date: Callable[[T], date], on: date
) -> T | None:
    """날짜가 `on` 이하인 기록 중 가장 늦은 것. 같은 날짜면 입력 순서상 마지막, 없으면 None.

    입력 정렬 순서에 기대지 않도록 한 번 훑으며 날짜가 같거나 늦으면 바꿔 잡는다.
    """
    best: T | None = None
    best_date: date | None = None
    for record in records:
        current = record_date(record)
        if current <= on and (best_date is None or current >= best_date):
            best, best_date = record, current
    return best


def _espen_target(weight: WeightRecord) -> DailyTarget:
    """체중으로 ESPEN 하루 목표를 낸다. 체중이 0 이하면 `ValueError`."""
    if weight.weight_kg <= 0:
        raise ValueError(f"{weight.measured_on} 체중이 0 이하다: {weight.weight_kg} kg")
    return DailyTarget(
        energy_kcal=weight.weight_kg * ESPEN_ENERGY_KCAL_PER_KG,
        protein_g=weight.weight_kg * ESPEN_PROTEIN_G_PER_KG,
        source=TargetSource.ESPEN_WEIGHT,
    )


def _validated_fraction(intake: SlotIntake) -> float:
    """`estimated` 칸의 섭취율이 0~1 안인지 확인하고 돌려준다. 아니면 `ValueError`."""
    fraction = intake.intake_fraction_est
    if fraction is None or not 0.0 <= fraction <= 1.0:
        raise ValueError(f"칸 {intake.slot_id}의 섭취율이 0~1 범위가 아니다: {fraction}")
    return fraction
