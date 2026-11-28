"""규칙 기반 판단 알고리즘 `RuleBasedNutritionEngine`.

`docs/nutrition-algorithm.md`의 규칙을 그대로 옮긴 상태 없는 구현이다.
입력을 고치지 않고 결과를 반올림하지 않는다.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Callable
from datetime import date, timedelta

from app.intake.types import SlotStatus
from app.nutrition.kdri import kdri_target
from app.nutrition.types import (
    AlertLevel,
    AlertResult,
    AlertRules,
    DailyIntake,
    DailyTarget,
    MealNutrients,
    MealRecord,
    Nutrient,
    NutrientEvidence,
    OrderStatus,
    PatientProfile,
    RecordStatus,
    SlotIntake,
    SlotNutrition,
    TargetRecord,
    TargetSource,
    WeightRecord,
)

# ESPEN 체중 기반 하루 목표 계수 (가이드 3절)
ESPEN_ENERGY_KCAL_PER_KG = 30.0
ESPEN_PROTEIN_G_PER_KG = 1.0

# 하루 환산 기준 끼니 수와 백분율 배수 (가이드 4절)
MEALS_PER_DAY = 3
PCT_SCALE = 100.0

# 금식·취소로 배식하지 않은 끼니 발주 상태
_NPO_STATUSES = frozenset({OrderStatus.NPO, OrderStatus.CANCELLED})

# 발주됐지만 섭취량을 얻지 못한 끼니 상태 (스펙 3.4)
_UNRECORDED_STATUSES = frozenset(
    {RecordStatus.NOT_RECORDED, RecordStatus.NOT_DETERMINABLE, RecordStatus.FAILED}
)

# 경고 근거·해당 영양소를 담는 순서와 영양소별 하루 % 읽기 (스펙 3.5)
_NUTRIENT_PCT: tuple[tuple[Nutrient, Callable[[DailyIntake], float | None]], ...] = (
    (Nutrient.ENERGY, lambda row: row.energy_pct),
    (Nutrient.PROTEIN, lambda row: row.protein_pct),
)

# 창 크기·연속 일수의 최솟값
_MIN_RULE_DAYS = 1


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

    def daily_intake(
        self,
        on: date,
        meals: tuple[MealRecord, ...],
        target: DailyTarget,
    ) -> DailyIntake:
        """끼니 상태별로 집계하고 기록 끼니를 3끼로 환산한 목표 대비 %를 낸다.

        `ordered`+`recorded`는 합계와 `recorded_meals`, `ordered`+미기록·판단 불가·실패는
        `unrecorded_meals`, `npo`·`cancelled`는 `npo_meals`에 센다. `pending`은 세지 않는다.
        목표 kcal·g가 0 이하·유한하지 않거나 `recorded` 끼니의 추정치가 없거나 음수·유한하지
        않으면 `ValueError`.
        기록 끼니가 없으면 합계와 %는 None이다.
        """
        if not (_is_positive(target.energy_kcal) and _is_positive(target.protein_g)):
            raise ValueError(
                f"{on} 하루 목표가 0 이하이거나 유한하지 않다: "
                f"{target.energy_kcal} kcal, {target.protein_g} g"
            )

        recorded = tuple(
            meal
            for meal in meals
            if meal.order_status == OrderStatus.ORDERED
            and meal.record_status == RecordStatus.RECORDED
        )
        unrecorded_meals = sum(
            1
            for meal in meals
            if meal.order_status == OrderStatus.ORDERED
            and meal.record_status in _UNRECORDED_STATUSES
        )
        npo_meals = sum(1 for meal in meals if meal.order_status in _NPO_STATUSES)

        energy_kcal, protein_g = _recorded_totals(on, recorded)
        return DailyIntake(
            on=on,
            energy_kcal=energy_kcal,
            protein_g=protein_g,
            energy_pct=_scaled_pct(energy_kcal, len(recorded), target.energy_kcal),
            protein_pct=_scaled_pct(protein_g, len(recorded), target.protein_g),
            recorded_meals=len(recorded),
            unrecorded_meals=unrecorded_meals,
            npo_meals=npo_meals,
            target=target,
        )

    def evaluate_alert(
        self,
        history: tuple[DailyIntake, ...],
        rules: AlertRules,
        on: date,
    ) -> AlertResult:
        """`on`까지 `caution_window_days`일 창의 평균·최장 연속으로 섭취 부족 경고를 판정한다.

        창 크기·연속 일수가 1 미만이거나 같은 날짜 행이 둘 이상이면(창 안팎 무관) `ValueError`.
        경고(연속) → 주의(평균 미만) → 없음 순으로 고르고, 근거는 수준과 무관하게
        에너지·단백질 순서로 담는다. 계산 가능한 %가 없으면 기간은 None이다.
        """
        _check_alert_rules(rules)
        _check_unique_dates(history)

        window_start = on - timedelta(days=rules.caution_window_days - 1)
        rows_by_date = {row.on: row for row in history if window_start <= row.on <= on}
        window_days = tuple(
            window_start + timedelta(days=offset) for offset in range(rules.caution_window_days)
        )
        evidence = tuple(
            _nutrient_evidence(nutrient, read_pct, window_days, rows_by_date, rules)
            for nutrient, read_pct in _NUTRIENT_PCT
        )

        level, nutrients = _alert_level(evidence, rules)
        has_values = any(item.avg_pct is not None for item in evidence)
        return AlertResult(
            level=level,
            nutrients=nutrients,
            period_start=window_start if has_values else None,
            period_end=on if has_values else None,
            evidence=evidence,
            unrecorded_meals=sum(row.unrecorded_meals for row in rows_by_date.values()),
        )


def _check_alert_rules(rules: AlertRules) -> None:
    """창 크기·연속 일수가 1 미만이면 `ValueError`."""
    for name, days in (
        ("caution_window_days", rules.caution_window_days),
        ("warning_consecutive_days", rules.warning_consecutive_days),
    ):
        if days < _MIN_RULE_DAYS:
            raise ValueError(f"{name}는 {_MIN_RULE_DAYS} 이상이어야 한다: {days}")


def _check_unique_dates(history: tuple[DailyIntake, ...]) -> None:
    """이력 전체에 같은 날짜 행이 둘 이상이면 `ValueError`."""
    duplicates = sorted(
        day for day, count in Counter(row.on for row in history).items() if count > 1
    )
    if duplicates:
        days = ", ".join(day.isoformat() for day in duplicates)
        raise ValueError(f"같은 날짜 행이 둘 이상이다: {days}")


def _nutrient_evidence(
    nutrient: Nutrient,
    read_pct: Callable[[DailyIntake], float | None],
    window_days: tuple[date, ...],
    rows_by_date: dict[date, DailyIntake],
    rules: AlertRules,
) -> NutrientEvidence:
    """창의 날짜를 오래된 날부터 보며 평균 %와 `warning_pct` 이하 최장 연속 일수를 낸다.

    행이 없거나 %가 None인 날은 평균에서 빼고 연속을 끊는다.
    """
    values: list[float] = []
    streak = 0
    longest = 0
    for day in window_days:
        row = rows_by_date.get(day)
        pct = None if row is None else read_pct(row)
        if pct is not None:
            values.append(pct)
        streak = streak + 1 if pct is not None and pct <= rules.warning_pct else 0
        longest = max(longest, streak)
    avg_pct = sum(values) / len(values) if values else None
    return NutrientEvidence(nutrient=nutrient, avg_pct=avg_pct, low_days_streak=longest)


def _alert_level(
    evidence: tuple[NutrientEvidence, ...], rules: AlertRules
) -> tuple[AlertLevel, tuple[Nutrient, ...]]:
    """경고(연속 일수 이상) → 주의(평균 미만) → 없음 순으로 수준과 해당 영양소를 고른다."""
    warning = tuple(
        item.nutrient for item in evidence if item.low_days_streak >= rules.warning_consecutive_days
    )
    if warning:
        return AlertLevel.WARNING, warning
    caution = tuple(
        item.nutrient
        for item in evidence
        if item.avg_pct is not None and item.avg_pct < rules.caution_avg_pct
    )
    if caution:
        return AlertLevel.CAUTION, caution
    return AlertLevel.NONE, ()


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


def _recorded_totals(
    on: date, recorded: tuple[MealRecord, ...]
) -> tuple[float | None, float | None]:
    """기록 끼니의 에너지·단백질 합계. 기록 끼니가 없으면 (None, None).

    추정치가 None인 기록 끼니가 있으면 `ValueError` (스펙 Open Question 1).
    """
    if not recorded:
        return None, None
    energy_kcal = 0.0
    protein_g = 0.0
    for meal in recorded:
        if meal.energy_kcal_est is None or meal.protein_g_est is None:
            raise ValueError(f"{on} {meal.meal} 기록 끼니에 영양 추정치가 없다")
        if not (_is_non_negative(meal.energy_kcal_est) and _is_non_negative(meal.protein_g_est)):
            raise ValueError(
                f"{on} {meal.meal} 기록 끼니의 영양 추정치가 음수이거나 유한하지 않다: "
                f"{meal.energy_kcal_est} kcal, {meal.protein_g_est} g"
            )
        energy_kcal += meal.energy_kcal_est
        protein_g += meal.protein_g_est
    return energy_kcal, protein_g


def _scaled_pct(total: float | None, recorded_meals: int, target: float) -> float | None:
    """기록 끼니 합계를 3끼로 환산한 목표 대비 %. 합계가 없거나 기록 끼니가 0이면 None."""
    if total is None or recorded_meals == 0:
        return None
    return total * MEALS_PER_DAY / recorded_meals / target * PCT_SCALE


def _espen_target(weight: WeightRecord) -> DailyTarget:
    """체중으로 ESPEN 하루 목표를 낸다. 체중이 0 이하이거나 유한하지 않으면 `ValueError`."""
    if not _is_positive(weight.weight_kg):
        raise ValueError(
            f"{weight.measured_on} 체중이 0 이하이거나 유한하지 않다: {weight.weight_kg} kg"
        )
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


def _is_positive(value: float) -> bool:
    """유한한 양수인지. NaN·무한대는 비교가 모두 거짓이라 `<= 0` 검사만으로는 걸러지지 않는다."""
    return math.isfinite(value) and value > 0


def _is_non_negative(value: float) -> bool:
    """유한한 0 이상 값인지."""
    return math.isfinite(value) and value >= 0
