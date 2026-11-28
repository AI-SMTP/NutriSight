"""`RuleBasedNutritionEngine`의 계약 하위 클래스와 업무 규칙 테스트.

`TestRuleBasedNutritionContract`는 공통 계약(`tests.contracts.nutrition`)을 이 엔진에 적용하고,
나머지 테스트는 `docs/nutrition-algorithm.md` 6절과 스펙 3.7의 업무 규칙 중
`kdri_target`·`meal_nutrients`·`daily_target`·`daily_intake`를 고정한다.
`evaluate_alert` 업무 규칙 테스트는 `test_nutrition_engine_alert.py`에 있다.
"""

from __future__ import annotations

from datetime import date

import pytest

from app.intake.types import SlotStatus
from app.nutrition.engine import RuleBasedNutritionEngine
from app.nutrition.kdri import KDRI_2025, kdri_target
from app.nutrition.types import (
    DailyTarget,
    MealRecord,
    MealType,
    OrderStatus,
    PatientProfile,
    RecordStatus,
    Sex,
    SlotIntake,
    SlotNutrition,
    TargetRecord,
    TargetSource,
    WeightRecord,
)
from tests.contracts.nutrition import (
    NutritionEngineContract,
    build_incomplete_slot_intakes,
    build_meal_record,
    build_plan_slots,
)

# ---- contract ----


class TestRuleBasedNutritionContract(NutritionEngineContract):
    @pytest.fixture
    def engine(self) -> RuleBasedNutritionEngine:
        return RuleBasedNutritionEngine()


# ---- kdri_target ----


@pytest.mark.parametrize(
    ("sex", "age", "energy_kcal", "protein_g"),
    [
        (Sex.MALE, 19, 2600.0, 65.0),
        (Sex.MALE, 29, 2600.0, 65.0),
        (Sex.MALE, 30, 2500.0, 65.0),
        (Sex.MALE, 49, 2500.0, 65.0),
        (Sex.MALE, 50, 2200.0, 60.0),
        (Sex.MALE, 64, 2200.0, 60.0),
        (Sex.MALE, 65, 2000.0, 60.0),
        (Sex.MALE, 74, 2000.0, 60.0),
        (Sex.MALE, 75, 1900.0, 60.0),
        (Sex.MALE, 90, 1900.0, 60.0),
        (Sex.FEMALE, 19, 2000.0, 55.0),
        (Sex.FEMALE, 29, 2000.0, 55.0),
        (Sex.FEMALE, 30, 1900.0, 50.0),
        (Sex.FEMALE, 49, 1900.0, 50.0),
        (Sex.FEMALE, 50, 1700.0, 50.0),
        (Sex.FEMALE, 64, 1700.0, 50.0),
        (Sex.FEMALE, 65, 1600.0, 50.0),
        (Sex.FEMALE, 74, 1600.0, 50.0),
        (Sex.FEMALE, 75, 1500.0, 50.0),
        (Sex.FEMALE, 90, 1500.0, 50.0),
    ],
)
def test_kdri_target_matches_2025_table_by_age_band(
    sex: Sex, age: int, energy_kcal: float, protein_g: float
) -> None:
    target = kdri_target(sex, age)

    assert target.energy_kcal == pytest.approx(energy_kcal)
    assert target.protein_g == pytest.approx(protein_g)
    assert target.source is TargetSource.KDRI


@pytest.mark.parametrize(
    ("sex", "age", "energy_kcal", "protein_g"),
    [
        (Sex.MALE, 10, 2600.0, 65.0),
        (Sex.MALE, 18, 2600.0, 65.0),
        (Sex.FEMALE, 10, 2000.0, 55.0),
        (Sex.FEMALE, 18, 2000.0, 55.0),
    ],
)
def test_kdri_target_uses_19_to_29_band_when_under_19(
    sex: Sex, age: int, energy_kcal: float, protein_g: float
) -> None:
    target = kdri_target(sex, age)

    assert target.energy_kcal == pytest.approx(energy_kcal)
    assert target.protein_g == pytest.approx(protein_g)
    assert target.source is TargetSource.KDRI


def test_kdri_table_sorted_by_min_age_ascending() -> None:
    min_ages = [band.min_age for band in KDRI_2025]
    assert min_ages == sorted(min_ages)
    assert len(set(min_ages)) == len(min_ages)


# ---- meal_nutrients ----


@pytest.fixture
def engine() -> RuleBasedNutritionEngine:
    return RuleBasedNutritionEngine()


def test_engine_is_stateless() -> None:
    engine = RuleBasedNutritionEngine()

    assert vars(engine) == {}


def test_meal_nutrients_reproduces_guide_example(engine: RuleBasedNutritionEngine) -> None:
    """가이드 2절 예시: 밥 0.5, 반찬 0.3, 국 판단 불가 → 210 kcal / 9 g, 불완전."""
    plan_slots = (
        SlotNutrition(slot_id="rice", energy_kcal=300.0, protein_g=6.0),
        SlotNutrition(slot_id="side", energy_kcal=200.0, protein_g=20.0),
        SlotNutrition(slot_id="soup", energy_kcal=80.0, protein_g=4.0),
    )
    slot_intakes = (
        SlotIntake(slot_id="soup", intake_fraction_est=None, status=SlotStatus.NOT_DETERMINABLE),
        SlotIntake(slot_id="side", intake_fraction_est=0.3, status=SlotStatus.ESTIMATED),
        SlotIntake(slot_id="rice", intake_fraction_est=0.5, status=SlotStatus.ESTIMATED),
    )

    result = engine.meal_nutrients(slot_intakes, plan_slots)

    assert result.energy_kcal_est == pytest.approx(210.0)
    assert result.protein_g_est == pytest.approx(9.0)
    assert result.incomplete is True


def test_meal_nutrients_links_by_slot_id_regardless_of_order(
    engine: RuleBasedNutritionEngine,
) -> None:
    """가이드 6절 행 1: 칸 순서를 바꾸고 판단 불가 칸을 섞어도 ID로 연결한다."""
    slot_intakes = tuple(reversed(build_incomplete_slot_intakes()))
    plan_slots = build_plan_slots()

    result = engine.meal_nutrients(slot_intakes, plan_slots)

    # slot_1 0.8 × 300 + slot_3 0.3 × 90 = 267 kcal, 0.8 × 6 + 0.3 × 10 = 7.8 g
    assert result.energy_kcal_est == pytest.approx(267.0)
    assert result.protein_g_est == pytest.approx(7.8)
    assert result.incomplete is True


def test_meal_nutrients_unknown_slot_raises_with_slot_id(
    engine: RuleBasedNutritionEngine,
) -> None:
    """가이드 6절 행 2: 배식 계획에 없는 칸은 그 칸 ID를 담아 `ValueError`."""
    slot_intakes = (
        SlotIntake(slot_id="slot_1", intake_fraction_est=1.0, status=SlotStatus.ESTIMATED),
        SlotIntake(slot_id="slot_9", intake_fraction_est=0.5, status=SlotStatus.ESTIMATED),
    )

    with pytest.raises(ValueError, match="slot_9"):
        engine.meal_nutrients(slot_intakes, build_plan_slots())


@pytest.mark.parametrize("fraction", [None, 1.1, -0.1])
def test_meal_nutrients_invalid_estimated_fraction_raises(
    engine: RuleBasedNutritionEngine, fraction: float | None
) -> None:
    """가이드 6절 행 3: `estimated` 칸의 섭취율이 없거나 0~1 밖이면 `ValueError`."""
    slot_intakes = (
        SlotIntake(slot_id="slot_1", intake_fraction_est=fraction, status=SlotStatus.ESTIMATED),
    )

    with pytest.raises(ValueError, match="slot_1"):
        engine.meal_nutrients(slot_intakes, build_plan_slots())


@pytest.mark.parametrize(
    ("fraction", "energy_kcal", "protein_g"),
    [(0.0, 0.0, 0.0), (1.0, 300.0, 6.0)],
)
def test_meal_nutrients_accepts_fraction_bounds(
    engine: RuleBasedNutritionEngine, fraction: float, energy_kcal: float, protein_g: float
) -> None:
    """섭취율 경계 0.0·1.0은 허용한다. 0.0은 확인된 0%라 불완전으로 보지 않는다."""
    slot_intakes = (
        SlotIntake(slot_id="slot_1", intake_fraction_est=fraction, status=SlotStatus.ESTIMATED),
    )

    result = engine.meal_nutrients(slot_intakes, build_plan_slots())

    assert result.energy_kcal_est == pytest.approx(energy_kcal)
    assert result.protein_g_est == pytest.approx(protein_g)
    assert result.incomplete is False


def test_meal_nutrients_ignores_fraction_of_not_determinable_slot(
    engine: RuleBasedNutritionEngine,
) -> None:
    """판단 불가 칸은 섭취율 값이 있어도 보지 않고 합계에서 뺀다."""
    slot_intakes = (
        SlotIntake(slot_id="slot_1", intake_fraction_est=0.5, status=SlotStatus.ESTIMATED),
        SlotIntake(slot_id="slot_2", intake_fraction_est=0.7, status=SlotStatus.NOT_DETERMINABLE),
    )

    result = engine.meal_nutrients(slot_intakes, build_plan_slots())

    assert result.energy_kcal_est == pytest.approx(150.0)
    assert result.protein_g_est == pytest.approx(3.0)
    assert result.incomplete is True


def test_meal_nutrients_ignores_plan_only_slots(engine: RuleBasedNutritionEngine) -> None:
    """배식 계획에만 있는 칸은 더하지 않고 `incomplete`에도 영향을 주지 않는다."""
    slot_intakes = (
        SlotIntake(slot_id="slot_3", intake_fraction_est=0.5, status=SlotStatus.ESTIMATED),
    )

    result = engine.meal_nutrients(slot_intakes, build_plan_slots())

    assert result.energy_kcal_est == pytest.approx(45.0)
    assert result.protein_g_est == pytest.approx(5.0)
    assert result.incomplete is False


@pytest.mark.parametrize("with_plan", [True, False], ids=["with_plan", "empty_plan"])
def test_meal_nutrients_without_slots_is_zero_and_complete(
    engine: RuleBasedNutritionEngine, with_plan: bool
) -> None:
    """스펙 3.7: 칸이 없는 끼니는 0, 0, `incomplete=False`."""
    plan_slots = build_plan_slots() if with_plan else ()

    result = engine.meal_nutrients((), plan_slots)

    assert result.energy_kcal_est == pytest.approx(0.0)
    assert result.protein_g_est == pytest.approx(0.0)
    assert result.incomplete is False


# ---- daily_target ----

ON = date(2026, 11, 20)
FEMALE_58 = PatientProfile(sex=Sex.FEMALE, birth_year=1968)
MALE_80 = PatientProfile(sex=Sex.MALE, birth_year=1946)


def _team_target(effective_from: date, energy_kcal: float, protein_g: float) -> TargetRecord:
    return TargetRecord(
        effective_from=effective_from,
        energy_kcal=energy_kcal,
        protein_g=protein_g,
        source=TargetSource.TEAM_SET,
    )


def test_daily_target_uses_latest_applied_team_target(engine: RuleBasedNutritionEngine) -> None:
    """가이드 6절 행 4: 적용된 팀 목표·미래 목표·체중이 모두 있으면 당일 기준 최신 팀 목표."""
    targets = (
        _team_target(date(2026, 11, 1), 1400.0, 45.0),
        _team_target(date(2026, 11, 10), 1600.0, 55.0),
        _team_target(date(2026, 11, 25), 1800.0, 70.0),
    )
    weights = (WeightRecord(measured_on=date(2026, 11, 5), weight_kg=50.0),)

    result = engine.daily_target(FEMALE_58, targets, weights, ON)

    assert result.energy_kcal == pytest.approx(1600.0)
    assert result.protein_g == pytest.approx(55.0)
    assert result.source is TargetSource.TEAM_SET


@pytest.mark.parametrize("source", [TargetSource.ESPEN_WEIGHT, TargetSource.KDRI])
def test_daily_target_preserves_source_of_selected_target(
    engine: RuleBasedNutritionEngine, source: TargetSource
) -> None:
    """스펙 3.3 행 1: 선택된 목표 기록의 `source`가 `team_set`이 아니어도 그대로 돌려준다."""
    targets = (
        TargetRecord(
            effective_from=date(2026, 11, 1), energy_kcal=1550.0, protein_g=52.0, source=source
        ),
    )
    weights = (WeightRecord(measured_on=date(2026, 11, 5), weight_kg=50.0),)

    result = engine.daily_target(FEMALE_58, targets, weights, ON)

    assert result.energy_kcal == pytest.approx(1550.0)
    assert result.protein_g == pytest.approx(52.0)
    assert result.source is source


def test_daily_target_uses_espen_weight_without_team_target(
    engine: RuleBasedNutritionEngine,
) -> None:
    """가이드 6절 행 5: 팀 목표 없이 과거 50 kg과 미래 체중 → 1,500 kcal / 50 g."""
    weights = (
        WeightRecord(measured_on=date(2026, 11, 1), weight_kg=50.0),
        WeightRecord(measured_on=date(2026, 11, 25), weight_kg=60.0),
    )

    result = engine.daily_target(FEMALE_58, (), weights, ON)

    assert result.energy_kcal == pytest.approx(1500.0)
    assert result.protein_g == pytest.approx(50.0)
    assert result.source is TargetSource.ESPEN_WEIGHT


@pytest.mark.parametrize(
    ("profile", "energy_kcal", "protein_g"),
    [(FEMALE_58, 1700.0, 50.0), (MALE_80, 1900.0, 60.0)],
    ids=["female_58", "male_80"],
)
def test_daily_target_falls_back_to_kdri_without_history(
    engine: RuleBasedNutritionEngine, profile: PatientProfile, energy_kcal: float, protein_g: float
) -> None:
    """가이드 6절 행 6: 목표·체중이 없으면 `on.year - birth_year` 나이의 섭취기준."""
    result = engine.daily_target(profile, (), (), ON)

    assert result.energy_kcal == pytest.approx(energy_kcal)
    assert result.protein_g == pytest.approx(protein_g)
    assert result.source is TargetSource.KDRI


def test_daily_target_ignores_future_records(engine: RuleBasedNutritionEngine) -> None:
    """미래 목표·미래 체중만 있으면 무시하고 섭취기준을 쓴다."""
    targets = (_team_target(date(2026, 11, 21), 1800.0, 70.0),)
    weights = (WeightRecord(measured_on=date(2026, 12, 1), weight_kg=60.0),)

    result = engine.daily_target(FEMALE_58, targets, weights, ON)

    assert result.energy_kcal == pytest.approx(1700.0)
    assert result.protein_g == pytest.approx(50.0)
    assert result.source is TargetSource.KDRI


def test_daily_target_applies_target_effective_on_same_day(
    engine: RuleBasedNutritionEngine,
) -> None:
    """`effective_from == on`인 목표는 그날부터 적용된다."""
    targets = (
        _team_target(date(2026, 11, 1), 1400.0, 45.0),
        _team_target(ON, 1600.0, 55.0),
    )

    result = engine.daily_target(FEMALE_58, targets, (), ON)

    assert result.energy_kcal == pytest.approx(1600.0)
    assert result.source is TargetSource.TEAM_SET


def test_daily_target_applies_weight_measured_on_same_day(
    engine: RuleBasedNutritionEngine,
) -> None:
    """`measured_on == on`인 체중은 그날부터 적용된다."""
    weights = (
        WeightRecord(measured_on=date(2026, 11, 1), weight_kg=50.0),
        WeightRecord(measured_on=ON, weight_kg=40.0),
    )

    result = engine.daily_target(FEMALE_58, (), weights, ON)

    assert result.energy_kcal == pytest.approx(1200.0)
    assert result.protein_g == pytest.approx(40.0)
    assert result.source is TargetSource.ESPEN_WEIGHT


def test_daily_target_shuffled_history_matches_sorted_history(
    engine: RuleBasedNutritionEngine,
) -> None:
    """스펙 3.7: 날짜가 서로 다른 이력은 섞은 순서로 넣어도 정렬한 입력과 같은 결과."""
    sorted_targets = (
        _team_target(date(2026, 11, 1), 1400.0, 45.0),
        _team_target(date(2026, 11, 10), 1600.0, 55.0),
        _team_target(date(2026, 11, 15), 1650.0, 58.0),
        _team_target(date(2026, 11, 25), 1800.0, 70.0),
    )
    shuffled_targets = tuple(sorted_targets[i] for i in (2, 3, 0, 1))
    sorted_weights = (
        WeightRecord(measured_on=date(2026, 11, 1), weight_kg=50.0),
        WeightRecord(measured_on=date(2026, 11, 12), weight_kg=48.0),
        WeightRecord(measured_on=date(2026, 11, 25), weight_kg=60.0),
    )
    shuffled_weights = tuple(sorted_weights[i] for i in (1, 2, 0))

    target_sorted = engine.daily_target(FEMALE_58, sorted_targets, (), ON)
    target_shuffled = engine.daily_target(FEMALE_58, shuffled_targets, (), ON)
    weight_sorted = engine.daily_target(FEMALE_58, (), sorted_weights, ON)
    weight_shuffled = engine.daily_target(FEMALE_58, (), shuffled_weights, ON)

    assert target_shuffled == target_sorted
    assert target_shuffled.energy_kcal == pytest.approx(1650.0)
    assert weight_shuffled == weight_sorted
    assert weight_shuffled.energy_kcal == pytest.approx(1440.0)
    assert weight_shuffled.protein_g == pytest.approx(48.0)


def test_daily_target_same_day_targets_use_last_in_input_order(
    engine: RuleBasedNutritionEngine,
) -> None:
    """스펙 3.7: 같은 날짜 목표가 둘이면 입력 순서상 마지막 값을 쓴다."""
    targets = (
        _team_target(date(2026, 11, 10), 1600.0, 55.0),
        _team_target(date(2026, 11, 1), 1400.0, 45.0),
        _team_target(date(2026, 11, 10), 1700.0, 60.0),
    )

    result = engine.daily_target(FEMALE_58, targets, (), ON)

    assert result.energy_kcal == pytest.approx(1700.0)
    assert result.protein_g == pytest.approx(60.0)


def test_daily_target_same_day_weights_use_last_in_input_order(
    engine: RuleBasedNutritionEngine,
) -> None:
    """같은 날짜 체중이 둘이면 입력 순서상 마지막 값을 쓴다."""
    weights = (
        WeightRecord(measured_on=date(2026, 11, 10), weight_kg=50.0),
        WeightRecord(measured_on=date(2026, 11, 1), weight_kg=70.0),
        WeightRecord(measured_on=date(2026, 11, 10), weight_kg=45.0),
    )

    result = engine.daily_target(FEMALE_58, (), weights, ON)

    assert result.energy_kcal == pytest.approx(1350.0)
    assert result.protein_g == pytest.approx(45.0)


@pytest.mark.parametrize("weight_kg", [0.0, -1.0])
def test_daily_target_non_positive_selected_weight_raises(
    engine: RuleBasedNutritionEngine, weight_kg: float
) -> None:
    """스펙 3.7: 선택된 체중이 0 이하면 `ValueError`."""
    weights = (
        WeightRecord(measured_on=date(2026, 11, 1), weight_kg=50.0),
        WeightRecord(measured_on=date(2026, 11, 10), weight_kg=weight_kg),
    )

    with pytest.raises(ValueError, match="체중"):
        engine.daily_target(FEMALE_58, (), weights, ON)


def test_daily_target_ignores_invalid_weight_when_team_target_applies(
    engine: RuleBasedNutritionEngine,
) -> None:
    """선택되지 않은 체중은 검사하지 않는다: 팀 목표가 있으면 0 kg 체중이 있어도 오류가 없다."""
    targets = (_team_target(date(2026, 11, 1), 1400.0, 45.0),)
    weights = (WeightRecord(measured_on=date(2026, 11, 5), weight_kg=0.0),)

    result = engine.daily_target(FEMALE_58, targets, weights, ON)

    assert result.source is TargetSource.TEAM_SET


def test_daily_target_ignores_older_invalid_weight(engine: RuleBasedNutritionEngine) -> None:
    """선택되지 않은 체중은 검사하지 않는다: 이전 0 kg 뒤에 유효한 체중이 있으면 그것을 쓴다."""
    weights = (
        WeightRecord(measured_on=date(2026, 11, 1), weight_kg=0.0),
        WeightRecord(measured_on=date(2026, 11, 10), weight_kg=50.0),
    )

    result = engine.daily_target(FEMALE_58, (), weights, ON)

    assert result.energy_kcal == pytest.approx(1500.0)
    assert result.protein_g == pytest.approx(50.0)
    assert result.source is TargetSource.ESPEN_WEIGHT


DAY = date(2026, 11, 20)
TARGET_1500 = DailyTarget(energy_kcal=1500.0, protein_g=55.0, source=TargetSource.KDRI)


def _unrecorded(status: RecordStatus, meal: MealType) -> MealRecord:
    return build_meal_record(OrderStatus.ORDERED, status, meal=meal)


def test_daily_intake_refused_meal_counts_zero_with_each_status_once(
    engine: RuleBasedNutritionEngine,
) -> None:
    """가이드 6절: 전량 거부 1끼, 미기록 1끼, 금식 1끼 → 합계·환산율 0, 건수 각 1."""
    meals = (
        build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 0.0, 0.0),
        _unrecorded(RecordStatus.NOT_RECORDED, MealType.LUNCH),
        build_meal_record(OrderStatus.NPO, RecordStatus.NOT_RECORDED, meal=MealType.DINNER),
    )

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal == pytest.approx(0.0)
    assert result.protein_g == pytest.approx(0.0)
    assert result.energy_pct == pytest.approx(0.0)
    assert result.protein_pct == pytest.approx(0.0)
    assert (result.recorded_meals, result.unrecorded_meals, result.npo_meals) == (1, 1, 1)


@pytest.mark.parametrize(
    ("meals", "unrecorded_meals", "npo_meals"),
    [
        (
            (
                _unrecorded(RecordStatus.NOT_RECORDED, MealType.BREAKFAST),
                _unrecorded(RecordStatus.NOT_DETERMINABLE, MealType.LUNCH),
                _unrecorded(RecordStatus.FAILED, MealType.DINNER),
            ),
            3,
            0,
        ),
        (
            (
                build_meal_record(OrderStatus.NPO, RecordStatus.NOT_RECORDED),
                build_meal_record(
                    OrderStatus.CANCELLED, RecordStatus.NOT_RECORDED, meal=MealType.LUNCH
                ),
                build_meal_record(OrderStatus.NPO, RecordStatus.NOT_RECORDED, meal=MealType.DINNER),
            ),
            0,
            3,
        ),
    ],
    ids=["all_unrecorded", "all_npo_or_cancelled"],
)
def test_daily_intake_without_recorded_meals_returns_none_totals(
    engine: RuleBasedNutritionEngine,
    meals: tuple[MealRecord, ...],
    unrecorded_meals: int,
    npo_meals: int,
) -> None:
    """가이드 6절: 전부 미기록 또는 전부 금식 → 합계·환산율 None, 해당 건수 3."""
    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal is None
    assert result.protein_g is None
    assert result.energy_pct is None
    assert result.protein_pct is None
    assert result.recorded_meals == 0
    assert result.unrecorded_meals == unrecorded_meals
    assert result.npo_meals == npo_meals


def test_daily_intake_scales_single_recorded_meal_to_three_meals_without_cap(
    engine: RuleBasedNutritionEngine,
) -> None:
    """가이드 6절: 목표 1,500 kcal, 유일한 기록 끼니 600 kcal → 합계 600, 120%."""
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0),)

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal == pytest.approx(600.0)
    assert result.energy_pct == pytest.approx(120.0)


def test_daily_intake_does_not_round_pct(engine: RuleBasedNutritionEngine) -> None:
    """600 kcal·20 g / 1,500 kcal·55 g → 단백질 % 109.0909... (반올림 없음)."""
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0),)

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.protein_g == pytest.approx(20.0)
    assert result.protein_pct == pytest.approx(20.0 * 3 / 55.0 * 100.0, rel=1e-6)
    assert result.protein_pct == pytest.approx(109.0909, rel=1e-6)


def test_daily_intake_averages_over_recorded_meals(engine: RuleBasedNutritionEngine) -> None:
    """기록 2끼 합계 900 kcal → 900 × 3 ÷ 2 ÷ 1,500 × 100 = 90%."""
    meals = (
        build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 400.0, 10.0),
        build_meal_record(
            OrderStatus.ORDERED, RecordStatus.RECORDED, 500.0, 12.0, meal=MealType.LUNCH
        ),
    )

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal == pytest.approx(900.0)
    assert result.protein_g == pytest.approx(22.0)
    assert result.energy_pct == pytest.approx(90.0)
    assert result.protein_pct == pytest.approx(22.0 * 3 / 2 / 55.0 * 100.0)
    assert result.recorded_meals == 2


@pytest.mark.parametrize(
    ("energy_kcal_est", "protein_g_est"),
    [(None, 20.0), (600.0, None)],
    ids=["missing_energy", "missing_protein"],
)
def test_daily_intake_recorded_meal_missing_estimate_raises(
    engine: RuleBasedNutritionEngine,
    energy_kcal_est: float | None,
    protein_g_est: float | None,
) -> None:
    """가이드 6절: `recorded`인데 추정치가 없음 → `ValueError` (스펙 Open Question 1)."""
    meals = (
        build_meal_record(
            OrderStatus.ORDERED, RecordStatus.RECORDED, energy_kcal_est, protein_g_est
        ),
    )

    with pytest.raises(ValueError, match="추정치"):
        engine.daily_intake(DAY, meals, TARGET_1500)


def test_daily_intake_pending_meal_is_excluded_from_totals_and_counts(
    engine: RuleBasedNutritionEngine,
) -> None:
    """`ordered` + `pending` → 합계 제외, 어느 건수에도 세지 않음."""
    meals = (
        build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0),
        build_meal_record(
            OrderStatus.ORDERED, RecordStatus.PENDING, 999.0, 99.0, meal=MealType.LUNCH
        ),
    )

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal == pytest.approx(600.0)
    assert result.energy_pct == pytest.approx(120.0)
    assert (result.recorded_meals, result.unrecorded_meals, result.npo_meals) == (1, 0, 0)


def test_daily_intake_only_pending_counts_nothing(engine: RuleBasedNutritionEngine) -> None:
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.PENDING),)

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal is None
    assert (result.recorded_meals, result.unrecorded_meals, result.npo_meals) == (0, 0, 0)


@pytest.mark.parametrize(
    ("energy_kcal", "protein_g"),
    [(0.0, 55.0), (1500.0, 0.0), (-1.0, 55.0), (1500.0, -1.0)],
    ids=["zero_energy", "zero_protein", "negative_energy", "negative_protein"],
)
def test_daily_intake_non_positive_target_raises(
    engine: RuleBasedNutritionEngine, energy_kcal: float, protein_g: float
) -> None:
    """스펙 3.7: 목표 kcal 0 → `ValueError` (단백질 목표 0·음수도 같음)."""
    target = DailyTarget(energy_kcal=energy_kcal, protein_g=protein_g, source=TargetSource.KDRI)
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0),)

    with pytest.raises(ValueError, match="0 이하"):
        engine.daily_intake(DAY, meals, target)


def test_daily_intake_non_positive_target_raises_without_recorded_meals(
    engine: RuleBasedNutritionEngine,
) -> None:
    """목표 검사는 계산 전에 한다. 기록 끼니가 없어도 `ValueError`."""
    target = DailyTarget(energy_kcal=0.0, protein_g=55.0, source=TargetSource.KDRI)

    with pytest.raises(ValueError, match="0 이하"):
        engine.daily_intake(DAY, (), target)


def test_daily_intake_returns_given_date_and_target(engine: RuleBasedNutritionEngine) -> None:
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0),)

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.on == DAY
    assert result.target is TARGET_1500


def test_daily_intake_counts_duplicate_meal_as_given(engine: RuleBasedNutritionEngine) -> None:
    """같은 끼니가 두 번 들어와도 그대로 센다. 끼니 종류는 집계에 쓰지 않는다."""
    meal = build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0)

    result = engine.daily_intake(DAY, (meal, meal), TARGET_1500)

    assert result.energy_kcal == pytest.approx(1200.0)
    assert result.recorded_meals == 2
    assert result.energy_pct == pytest.approx(120.0)


@pytest.mark.parametrize("order_status", [OrderStatus.NPO, OrderStatus.CANCELLED])
def test_daily_intake_npo_meal_counts_as_npo_whatever_record_status(
    engine: RuleBasedNutritionEngine, order_status: OrderStatus
) -> None:
    """`npo`·`cancelled`는 기록 상태가 `recorded`여도 `npo_meals`만 세고 합계에 넣지 않는다."""
    meals = (
        build_meal_record(order_status, RecordStatus.RECORDED, 600.0, 20.0),
        build_meal_record(order_status, RecordStatus.RECORDED, None, None, meal=MealType.LUNCH),
    )

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_kcal is None
    assert (result.recorded_meals, result.unrecorded_meals, result.npo_meals) == (0, 0, 2)


# ---- 유한하지 않은 입력 ----

NON_FINITE = [float("nan"), float("inf"), float("-inf")]


@pytest.mark.parametrize("weight_kg", NON_FINITE, ids=["nan", "inf", "-inf"])
def test_daily_target_non_finite_selected_weight_raises(
    engine: RuleBasedNutritionEngine, weight_kg: float
) -> None:
    """선택된 체중이 NaN·무한대면 `ValueError`. 그대로 두면 % 가 NaN이 돼 경고가 사라진다."""
    weights = (WeightRecord(measured_on=date(2026, 11, 10), weight_kg=weight_kg),)

    with pytest.raises(ValueError, match="체중"):
        engine.daily_target(FEMALE_58, (), weights, ON)


@pytest.mark.parametrize(
    ("energy_kcal", "protein_g"),
    [(float("nan"), 55.0), (1500.0, float("nan")), (float("inf"), 55.0), (1500.0, float("inf"))],
    ids=["nan_energy", "nan_protein", "inf_energy", "inf_protein"],
)
def test_daily_intake_non_finite_target_raises(
    engine: RuleBasedNutritionEngine, energy_kcal: float, protein_g: float
) -> None:
    """하루 목표가 NaN·무한대면 집계 전에 `ValueError`."""
    target = DailyTarget(energy_kcal=energy_kcal, protein_g=protein_g, source=TargetSource.TEAM_SET)
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 600.0, 20.0),)

    with pytest.raises(ValueError, match="0 이하"):
        engine.daily_intake(DAY, meals, target)


@pytest.mark.parametrize(
    ("energy_kcal_est", "protein_g_est"),
    [
        (float("nan"), 20.0),
        (600.0, float("nan")),
        (float("inf"), 20.0),
        (600.0, float("inf")),
        (-1.0, 20.0),
        (600.0, -1.0),
    ],
    ids=["nan_energy", "nan_protein", "inf_energy", "inf_protein", "neg_energy", "neg_protein"],
)
def test_daily_intake_invalid_recorded_estimate_raises(
    engine: RuleBasedNutritionEngine, energy_kcal_est: float, protein_g_est: float
) -> None:
    """기록 끼니 추정치가 NaN·무한대·음수면 `ValueError`. 0은 확인된 0으로 받는다."""
    meals = (
        build_meal_record(
            OrderStatus.ORDERED, RecordStatus.RECORDED, energy_kcal_est, protein_g_est
        ),
    )

    with pytest.raises(ValueError, match="추정치"):
        engine.daily_intake(DAY, meals, TARGET_1500)


def test_daily_intake_accepts_zero_recorded_estimate(engine: RuleBasedNutritionEngine) -> None:
    meals = (build_meal_record(OrderStatus.ORDERED, RecordStatus.RECORDED, 0.0, 0.0),)

    result = engine.daily_intake(DAY, meals, TARGET_1500)

    assert result.energy_pct == pytest.approx(0.0)
    assert result.protein_pct == pytest.approx(0.0)
