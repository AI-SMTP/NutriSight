"""`RuleBasedNutritionEngine.evaluate_alert`의 업무 규칙 테스트.

`docs/nutrition-algorithm.md` 6절 행 11~18과 스펙 3.7의 경고 판정 규칙을 고정한다.
공통 계약 테스트는 `test_nutrition_engine.py`의 `TestRuleBasedNutritionContract`가 맡는다.
"""

from __future__ import annotations

from datetime import date, timedelta

import pytest

from app.nutrition.engine import RuleBasedNutritionEngine
from app.nutrition.types import (
    AlertLevel,
    AlertResult,
    AlertRules,
    DailyIntake,
    Nutrient,
    NutrientEvidence,
)
from tests.contracts.nutrition import build_daily_intake


@pytest.fixture
def engine() -> RuleBasedNutritionEngine:
    return RuleBasedNutritionEngine()


# ---- evaluate_alert ----

ALERT_ON = date(2026, 12, 6)  # 창: 11월 30일~12월 6일 (가이드 5절 예시)
HIGH = 200.0  # 평균을 75% 위로 끌어올리는 비저섭취 값
ENERGY_ONLY = (Nutrient.ENERGY,)
PROTEIN_ONLY = (Nutrient.PROTEIN,)


def _alert_row(
    days_back: int,
    energy_pct: float | None,
    protein_pct: float | None,
    *,
    unrecorded_meals: int = 0,
    npo_meals: int = 0,
) -> DailyIntake:
    """`ALERT_ON`에서 `days_back`일 전 행. 한 끼 기록 기준으로 1,500 kcal·55 g 환산식과 맞춘다."""
    recorded = energy_pct is not None or protein_pct is not None
    return build_daily_intake(
        ALERT_ON - timedelta(days=days_back),
        energy_kcal=None if energy_pct is None else energy_pct * 1500.0 / 300.0,
        protein_g=None if protein_pct is None else protein_pct * 55.0 / 300.0,
        energy_pct=energy_pct,
        protein_pct=protein_pct,
        recorded_meals=1 if recorded else 0,
        unrecorded_meals=unrecorded_meals,
        npo_meals=npo_meals,
    )


def _week(
    energy: tuple[float | None, ...], protein: tuple[float | None, ...]
) -> tuple[DailyIntake, ...]:
    """창 7일 이력. 값은 오래된 날(6일 전)부터 `ALERT_ON` 순서다."""
    return tuple(
        _alert_row(6 - index, energy_pct, protein_pct)
        for index, (energy_pct, protein_pct) in enumerate(zip(energy, protein, strict=True))
    )


def _evidence(result: AlertResult, nutrient: Nutrient) -> NutrientEvidence:
    return next(item for item in result.evidence if item.nutrient is nutrient)


@pytest.mark.parametrize(
    ("energy_pct", "expected_level", "expected_nutrients"),
    [(75.0, AlertLevel.NONE, ()), (74.9, AlertLevel.CAUTION, ENERGY_ONLY)],
    ids=["avg_75_0", "avg_74_9"],
)
def test_evaluate_alert_caution_boundary_is_below_75(
    engine: RuleBasedNutritionEngine,
    energy_pct: float,
    expected_level: AlertLevel,
    expected_nutrients: tuple[Nutrient, ...],
) -> None:
    """가이드 6절 행 11: 경고 조건 없이 평균 75.0% / 74.9% → `none` / `caution`."""
    history = _week((energy_pct,) * 7, (90.0,) * 7)

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is expected_level
    assert result.nutrients == expected_nutrients
    assert _evidence(result, Nutrient.ENERGY).avg_pct == pytest.approx(energy_pct)


@pytest.mark.parametrize(
    ("low_days", "expected_level", "expected_nutrients"),
    [(4, AlertLevel.NONE, ()), (5, AlertLevel.WARNING, ENERGY_ONLY)],
    ids=["streak_4", "streak_5"],
)
def test_evaluate_alert_warning_needs_five_days_at_or_below_50(
    engine: RuleBasedNutritionEngine,
    low_days: int,
    expected_level: AlertLevel,
    expected_nutrients: tuple[Nutrient, ...],
) -> None:
    """가이드 6절 행 12: 50.0%가 4일 / 5일 연속 → 경고 아님 / `warning` (50.0%는 연속에 포함)."""
    energy = (HIGH,) * (7 - low_days) + (50.0,) * low_days
    history = _week(energy, (100.0,) * 7)

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is expected_level
    assert result.nutrients == expected_nutrients
    assert _evidence(result, Nutrient.ENERGY).low_days_streak == low_days


@pytest.mark.parametrize("gap", ["missing_row", "none_pct"])
def test_evaluate_alert_gap_breaks_streak(engine: RuleBasedNutritionEngine, gap: str) -> None:
    """가이드 6절 행 13: 저섭취 사이 날짜 누락 또는 `None` → 그 날에서 연속이 끊긴다."""
    week = _week((40.0, 40.0, None, 40.0, 40.0, 40.0, 40.0), (100.0,) * 7)
    gap_day = ALERT_ON - timedelta(days=4)
    history = tuple(row for row in week if row.on != gap_day) if gap == "missing_row" else week

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is AlertLevel.CAUTION
    assert result.nutrients == ENERGY_ONLY
    assert _evidence(result, Nutrient.ENERGY).low_days_streak == 4
    assert _evidence(result, Nutrient.ENERGY).avg_pct == pytest.approx(40.0)


def test_evaluate_alert_counts_streak_per_nutrient(engine: RuleBasedNutritionEngine) -> None:
    """가이드 6절 행 14: 에너지 저섭취 3일 후 단백질 저섭취 2일 → 영양소별로 세어 경고 아님."""
    history = _week(
        (40.0, 40.0, 40.0, HIGH, HIGH, HIGH, HIGH),
        (HIGH, HIGH, HIGH, 40.0, 40.0, HIGH, HIGH),
    )

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is AlertLevel.NONE
    assert _evidence(result, Nutrient.ENERGY).low_days_streak == 3
    assert _evidence(result, Nutrient.PROTEIN).low_days_streak == 2


def test_evaluate_alert_warning_takes_priority_over_caution(
    engine: RuleBasedNutritionEngine,
) -> None:
    """가이드 6절 행 15: 단백질 5일 연속 + 에너지 평균 75% 미만 → `warning`, 단백질만."""
    history = _week((60.0,) * 7, (100.0, 40.0, 40.0, 40.0, 40.0, 40.0, 100.0))

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is AlertLevel.WARNING
    assert result.nutrients == PROTEIN_ONLY


def test_evaluate_alert_warning_lists_both_nutrients_when_both_streak(
    engine: RuleBasedNutritionEngine,
) -> None:
    """에너지·단백질 모두 50% 이하가 5일 이상 연속 → `warning`, 에너지·단백질 순으로 둘 다."""
    history = _week(
        (HIGH, 40.0, 40.0, 40.0, 40.0, 40.0, 40.0),
        (HIGH, HIGH, 50.0, 30.0, 30.0, 30.0, 30.0),
    )

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is AlertLevel.WARNING
    assert result.nutrients == (Nutrient.ENERGY, Nutrient.PROTEIN)
    assert _evidence(result, Nutrient.ENERGY).low_days_streak == 6
    assert _evidence(result, Nutrient.PROTEIN).low_days_streak == 5


@pytest.mark.parametrize(
    ("post_pct", "expected_level", "expected_nutrients", "expected_avg_pct"),
    [
        (HIGH, AlertLevel.NONE, (), (40.0 * 4 + HIGH * 3) / 7),  # ≈ 108.6 → 75 이상
        (60.0, AlertLevel.CAUTION, ENERGY_ONLY, (40.0 * 4 + 60.0 * 3) / 7),  # ≈ 48.6 → 75 미만
    ],
    ids=["recovered_none", "still_low_caution"],
)
def test_evaluate_alert_reevaluates_when_streak_start_leaves_window(
    engine: RuleBasedNutritionEngine,
    post_pct: float,
    expected_level: AlertLevel,
    expected_nutrients: tuple[Nutrient, ...],
    expected_avg_pct: float,
) -> None:
    """가이드 6절 행 16: 창 이동으로 5일 연속 구간 첫날이 빠지면 평균 기준으로 재평가한다.

    연속 뒤 3일 값이 50% 초과라 이동한 창의 최장 연속은 4일(경고 아님)이고,
    수준은 평균 규칙(75% 미만이면 `caution`)으로만 정해진다.
    """
    energy_by_days_back = {7: 40.0, 6: 40.0, 5: 40.0, 4: 40.0, 3: 40.0}
    energy_by_days_back |= {2: post_pct, 1: post_pct, 0: post_pct}
    history = tuple(_alert_row(back, pct, 100.0) for back, pct in energy_by_days_back.items())

    before = engine.evaluate_alert(history, AlertRules(), ALERT_ON - timedelta(days=1))
    after = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert before.level is AlertLevel.WARNING
    assert before.nutrients == ENERGY_ONLY
    assert after.level is expected_level
    assert after.nutrients == expected_nutrients
    assert _evidence(after, Nutrient.ENERGY).low_days_streak == 4
    assert _evidence(after, Nutrient.ENERGY).avg_pct == pytest.approx(expected_avg_pct)


@pytest.mark.parametrize(
    "history",
    [(), (_alert_row(1, None, None, unrecorded_meals=3), _alert_row(0, None, None))],
    ids=["empty", "all_none"],
)
def test_evaluate_alert_without_computable_values_is_none(
    engine: RuleBasedNutritionEngine, history: tuple[DailyIntake, ...]
) -> None:
    """가이드 6절 행 17: 계산 가능한 값이 없음 → `none`, 기간 None, 근거 두 항목 모두 빈 값."""
    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is AlertLevel.NONE
    assert result.nutrients == ()
    assert result.period_start is None
    assert result.period_end is None
    assert result.evidence == (
        NutrientEvidence(Nutrient.ENERGY, None, 0),
        NutrientEvidence(Nutrient.PROTEIN, None, 0),
    )
    assert result.unrecorded_meals == sum(row.unrecorded_meals for row in history)


@pytest.mark.parametrize(
    "extra",
    [
        (_alert_row(0, 80.0, 80.0),),  # 창 안 날짜: 이력의 기존 행과 겹친다
        (_alert_row(10, 80.0, 80.0), _alert_row(10, 90.0, 90.0)),  # 창 밖 날짜끼리 겹친다
    ],
    ids=["in_window", "outside_window"],
)
def test_evaluate_alert_duplicate_date_raises(
    engine: RuleBasedNutritionEngine, extra: tuple[DailyIntake, ...]
) -> None:
    """가이드 6절 행 18: 같은 날짜 행 두 개 → `ValueError` (창 밖 중복도 같음)."""
    history = (*_week((100.0,) * 7, (100.0,) * 7), *extra)

    with pytest.raises(ValueError, match="같은 날짜"):
        engine.evaluate_alert(history, AlertRules(), ALERT_ON)


@pytest.mark.parametrize(
    "rules",
    [
        AlertRules(caution_window_days=0),
        AlertRules(caution_window_days=-1),
        AlertRules(warning_consecutive_days=0),
    ],
    ids=["window_0", "window_negative", "consecutive_0"],
)
def test_evaluate_alert_invalid_rules_raise(
    engine: RuleBasedNutritionEngine, rules: AlertRules
) -> None:
    """스펙 3.7: 창·연속 일수가 1 미만이면 `ValueError`."""
    history = _week((100.0,) * 7, (100.0,) * 7)

    with pytest.raises(ValueError, match="1 이상"):
        engine.evaluate_alert(history, rules, ALERT_ON)


def test_evaluate_alert_ignores_rows_outside_window(engine: RuleBasedNutritionEngine) -> None:
    """스펙 3.7: 창 첫날 전날과 `on` 다음 날의 저섭취 행은 평균·연속·미기록 합계에 영향이 없다."""
    week = _week((80.0,) * 7, (80.0,) * 7)
    outside = (
        _alert_row(7, 0.0, 0.0, unrecorded_meals=2),
        _alert_row(-1, 0.0, 0.0, unrecorded_meals=2),
    )

    base = engine.evaluate_alert(week, AlertRules(), ALERT_ON)
    result = engine.evaluate_alert((outside[0], *week, outside[1]), AlertRules(), ALERT_ON)

    assert result == base
    assert result.level is AlertLevel.NONE
    assert result.unrecorded_meals == 0
    assert _evidence(result, Nutrient.ENERGY).avg_pct == pytest.approx(80.0)


def test_evaluate_alert_unrecorded_meals_excludes_npo(engine: RuleBasedNutritionEngine) -> None:
    """스펙 3.7: `npo_meals`가 있는 날 → `unrecorded_meals` 합계에 더하지 않는다."""
    history = (
        _alert_row(2, 100.0, 100.0, unrecorded_meals=1, npo_meals=2),
        _alert_row(1, 100.0, 100.0, unrecorded_meals=2),
        _alert_row(0, None, None, npo_meals=3),
    )

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.unrecorded_meals == 3


def test_evaluate_alert_return_value_shape(engine: RuleBasedNutritionEngine) -> None:
    """반환값: `evidence`·`nutrients` 순서는 에너지·단백질, 기간은 `on - 6일`~`on`."""
    history = tuple(reversed(_week((60.0,) * 7, (40.0, 40.0, 70.0, 70.0, 70.0, 70.0, 70.0))))

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.level is AlertLevel.CAUTION
    assert result.nutrients == (Nutrient.ENERGY, Nutrient.PROTEIN)
    assert result.period_start == ALERT_ON - timedelta(days=6)
    assert result.period_end == ALERT_ON
    assert [item.nutrient for item in result.evidence] == [Nutrient.ENERGY, Nutrient.PROTEIN]
    assert result.evidence[0].avg_pct == pytest.approx(60.0)
    assert result.evidence[0].low_days_streak == 0
    assert result.evidence[1].avg_pct == pytest.approx(430.0 / 7)
    assert result.evidence[1].low_days_streak == 2


def test_evaluate_alert_period_set_when_only_some_days_computable(
    engine: RuleBasedNutritionEngine,
) -> None:
    """창 안에 계산 가능한 %가 하나라도 있으면 기간은 창 첫날과 `on`이다."""
    history = (_alert_row(3, None, 90.0),)

    result = engine.evaluate_alert(history, AlertRules(), ALERT_ON)

    assert result.period_start == ALERT_ON - timedelta(days=6)
    assert result.period_end == ALERT_ON
    assert _evidence(result, Nutrient.ENERGY) == NutrientEvidence(Nutrient.ENERGY, None, 0)
    assert _evidence(result, Nutrient.PROTEIN).avg_pct == pytest.approx(90.0)


@pytest.mark.parametrize(
    ("rules", "expected_level", "expected_period_start"),
    [
        (AlertRules(), AlertLevel.CAUTION, ALERT_ON - timedelta(days=6)),
        (AlertRules(caution_window_days=3), AlertLevel.NONE, ALERT_ON - timedelta(days=2)),
        (AlertRules(warning_consecutive_days=4), AlertLevel.WARNING, ALERT_ON - timedelta(days=6)),
        (AlertRules(caution_avg_pct=70.0), AlertLevel.NONE, ALERT_ON - timedelta(days=6)),
        (
            AlertRules(warning_pct=30.0, warning_consecutive_days=1),
            AlertLevel.CAUTION,
            ALERT_ON - timedelta(days=6),
        ),
    ],
    ids=["default", "window_3", "consecutive_4", "caution_70", "warning_pct_30"],
)
def test_evaluate_alert_reads_thresholds_from_rules(
    engine: RuleBasedNutritionEngine,
    rules: AlertRules,
    expected_level: AlertLevel,
    expected_period_start: date,
) -> None:
    """임계값·기간을 바꾸면 결과가 바뀐다(상수 하드코딩 방지). 에너지 평균 ≈ 74.3%, 최장 연속 4."""
    history = _week((40.0, 40.0, 40.0, 40.0, 120.0, 120.0, 120.0), (100.0,) * 7)

    result = engine.evaluate_alert(history, rules, ALERT_ON)

    assert result.level is expected_level
    assert result.period_start == expected_period_start
