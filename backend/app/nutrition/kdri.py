"""2025 한국인 영양소 섭취기준 연령 구간 표.

출처: 2025 한국인 영양소 섭취기준 요약표 (에너지 필요추정량, 단백질 권장섭취량).
19세 미만은 파일럿 대상이 아니므로 19–29세 값을 쓴다 (가이드 보완판 제안).
"""

from __future__ import annotations

from dataclasses import dataclass

from app.nutrition.types import DailyTarget, Sex, TargetSource


@dataclass(frozen=True)
class KdriValues:
    """한 성별의 하루 에너지 필요추정량과 단백질 권장섭취량."""

    energy_kcal: float
    protein_g: float


@dataclass(frozen=True)
class KdriBand:
    """연령 구간 하나. `min_age` 이상부터 다음 구간 하한 전까지 적용한다."""

    min_age: int
    male: KdriValues
    female: KdriValues

    def for_sex(self, sex: Sex) -> KdriValues:
        """성별에 맞는 값을 돌려준다."""
        return self.male if sex is Sex.MALE else self.female


# 구간 하한 나이 오름차순
KDRI_2025: tuple[KdriBand, ...] = (
    KdriBand(19, male=KdriValues(2600.0, 65.0), female=KdriValues(2000.0, 55.0)),
    KdriBand(30, male=KdriValues(2500.0, 65.0), female=KdriValues(1900.0, 50.0)),
    KdriBand(50, male=KdriValues(2200.0, 60.0), female=KdriValues(1700.0, 50.0)),
    KdriBand(65, male=KdriValues(2000.0, 60.0), female=KdriValues(1600.0, 50.0)),
    KdriBand(75, male=KdriValues(1900.0, 60.0), female=KdriValues(1500.0, 50.0)),
)


def kdri_target(sex: Sex, age: int) -> DailyTarget:
    """성별·나이에 맞는 섭취기준 하루 목표. 첫 구간 하한 미만(음수 포함)이면 첫 구간을 쓴다."""
    band = KDRI_2025[0]
    for candidate in KDRI_2025:
        if age >= candidate.min_age:
            band = candidate
    values = band.for_sex(sex)
    return DailyTarget(
        energy_kcal=values.energy_kcal, protein_g=values.protein_g, source=TargetSource.KDRI
    )
