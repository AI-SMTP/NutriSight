"""`RuleBasedNutritionEngine`의 계약 하위 클래스와 업무 규칙 테스트.

계약 하위 클래스는 네 메서드가 모두 갖춰진 뒤 추가한다. 지금은 업무 규칙 테스트만 둔다.
"""

from __future__ import annotations

import pytest

from app.intake.types import SlotStatus
from app.nutrition.engine import RuleBasedNutritionEngine
from app.nutrition.kdri import KDRI_2025, kdri_target
from app.nutrition.types import Sex, SlotIntake, SlotNutrition, TargetSource
from tests.contracts.nutrition import build_incomplete_slot_intakes, build_plan_slots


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
