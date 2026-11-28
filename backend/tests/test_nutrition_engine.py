"""`RuleBasedNutritionEngine`의 계약 하위 클래스와 업무 규칙 테스트.

계약 하위 클래스는 네 메서드가 모두 갖춰진 뒤 추가한다. 지금은 업무 규칙 테스트만 둔다.
"""

from __future__ import annotations

import pytest

from app.nutrition.kdri import KDRI_2025, kdri_target
from app.nutrition.types import Sex, TargetSource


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
