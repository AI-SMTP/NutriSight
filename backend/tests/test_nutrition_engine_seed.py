"""실제 시드를 `RuleBasedNutritionEngine`으로 적재한 시드·시연 검산 테스트 (스펙 3.8).

1. D-1 판정: 환자 10명의 판정일 D-1 `alerts` 행이 시연 표와 같다.
2. NS03 시연: 시연일 아침 30% 기록으로 주의에서 경고(에너지·단백질)로 바뀐다.
3. NS05 시연: 시연일 점심 55% 기록으로 정상에서 주의(에너지)로 바뀐다.

시드 파일(`data/seed/demo_seed.json`)이나 시연 표가 바뀌면 이 테스트를 함께 고친다.
이 테스트가 시드와 문서의 어긋남을 잡는 장치다. DB는 `tmp_path_factory` 경로에만 만든다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import pytest

from app.config import DEFAULT_SEED_PATH
from app.intake.types import SlotStatus
from app.nutrition.engine import RuleBasedNutritionEngine
from app.nutrition.types import (
    AlertLevel,
    AlertResult,
    AlertRules,
    DailyIntake,
    DailyTarget,
    MealNutrients,
    MealRecord,
    MealType,
    Nutrient,
    OrderStatus,
    PatientProfile,
    RecordStatus,
    SlotIntake,
    SlotNutrition,
    TargetRecord,
    WeightRecord,
)
from app.storage.db import connect
from app.storage.queries import (
    get_meal_plan,
    get_patient,
    get_patient_history,
    list_alerts,
    list_daily_intakes,
)
from app.storage.seed import build_database, load_seed_file

DEMO_DATE = date(2026, 11, 27)
D_MINUS_1 = DEMO_DATE - timedelta(days=1)
HISTORY_START = DEMO_DATE - timedelta(days=6)

AVG_PCT_TOL = 0.05
DEMO_PCT_TOL = 0.1

# 스펙 3.8 D-1 판정 표: (환자, 수준, 영양소, (에너지 평균, 단백질 평균), (에너지 연속, 단백질 연속))
D_MINUS_1_TABLE = [
    ("NS09", AlertLevel.WARNING, (Nutrient.ENERGY, Nutrient.PROTEIN), (46.2, 53.3), (5, 5)),
    ("NS04", AlertLevel.WARNING, (Nutrient.PROTEIN,), (57.3, 43.1), (0, 7)),
    ("NS03", AlertLevel.CAUTION, (Nutrient.ENERGY, Nutrient.PROTEIN), (35.8, 39.0), (4, 4)),
    ("NS02", AlertLevel.CAUTION, (Nutrient.ENERGY, Nutrient.PROTEIN), (70.1, 51.8), (0, 1)),
    ("NS06", AlertLevel.CAUTION, (Nutrient.ENERGY,), (71.9, 82.0), (1, 1)),
    ("NS05", AlertLevel.NONE, (), (75.5, 89.5), (1, 0)),
    ("NS01", AlertLevel.NONE, (), (89.4, 99.2), (0, 0)),
    ("NS07", AlertLevel.NONE, (), (78.6, 89.8), (0, 0)),
    ("NS08", AlertLevel.NONE, (), (78.8, 91.6), (0, 0)),
    ("NS10", AlertLevel.NONE, (), (80.0, 90.9), (0, 0)),
]


@pytest.fixture(scope="module")
def engine() -> RuleBasedNutritionEngine:
    return RuleBasedNutritionEngine()


@pytest.fixture(scope="module")
def seed_db(tmp_path_factory: pytest.TempPathFactory, engine: RuleBasedNutritionEngine) -> Path:
    """시드를 이 엔진으로 적재한 임시 DB 경로. 앱 설정·등록부를 거치지 않는다."""
    db_path = tmp_path_factory.mktemp("nutrition_seed") / "app.db"
    build_database(db_path, load_seed_file(DEFAULT_SEED_PATH), DEMO_DATE, engine)
    return db_path


@pytest.fixture
def conn(seed_db: Path) -> Iterator[sqlite3.Connection]:
    with connect(seed_db) as connection:
        yield connection


# ---- 도우미 ----


def _target_inputs(
    conn: sqlite3.Connection, patient_id: str
) -> tuple[PatientProfile, tuple[TargetRecord, ...], tuple[WeightRecord, ...]]:
    """저장된 환자·이력을 `daily_target` 입력으로 바꾼다. 한 번 읽어 날짜마다 다시 쓴다."""
    patient = get_patient(conn, patient_id)
    assert patient is not None
    history = get_patient_history(conn, patient_id)
    profile = PatientProfile(sex=patient.sex, birth_year=patient.birth_year)
    targets = tuple(
        TargetRecord(t.effective_from, t.energy_kcal, t.protein_g, t.source)
        for t in history.targets
    )
    weights = tuple(WeightRecord(w.measured_on, w.weight_kg) for w in history.weights)
    return profile, targets, weights


def _target_on(
    conn: sqlite3.Connection, engine: RuleBasedNutritionEngine, patient_id: str, on: date
) -> DailyTarget:
    """저장된 환자·이력으로 그날 목표를 엔진에서 계산한다."""
    return engine.daily_target(*_target_inputs(conn, patient_id), on=on)


def _demo_meal_nutrients(
    conn: sqlite3.Connection,
    engine: RuleBasedNutritionEngine,
    meal: MealType,
    fraction: float,
) -> MealNutrients:
    """시연일 끼니의 모든 배식 칸을 같은 섭취율·`estimated`로 계산한다."""
    plan = get_meal_plan(conn, DEMO_DATE, meal)
    assert plan is not None
    plan_slots = tuple(SlotNutrition(s.slot_id, s.energy_kcal, s.protein_g) for s in plan.slots)
    slot_intakes = tuple(SlotIntake(s.slot_id, fraction, SlotStatus.ESTIMATED) for s in plan.slots)
    return engine.meal_nutrients(slot_intakes, plan_slots)


def _demo_day_intake(
    engine: RuleBasedNutritionEngine,
    meal: MealType,
    nutrients: MealNutrients,
    target: DailyTarget,
) -> DailyIntake:
    """그 끼니만 `recorded`인 시연일 하루 섭취."""
    record = MealRecord(
        meal=meal,
        order_status=OrderStatus.ORDERED,
        record_status=RecordStatus.RECORDED,
        energy_kcal_est=nutrients.energy_kcal_est,
        protein_g_est=nutrients.protein_g_est,
    )
    return engine.daily_intake(DEMO_DATE, (record,), target)


def _stored_history(
    conn: sqlite3.Connection, engine: RuleBasedNutritionEngine, patient_id: str
) -> tuple[DailyIntake, ...]:
    """적재된 D-6~D-1 일별 행을 각 날짜 목표를 붙인 `DailyIntake`로 바꾼다.

    서비스 코드(`app.services.patients.daily_rows`)를 일부러 쓰지 않는다. 엔진과 저장값을
    독립된 경로로 맞춰 보려는 검산이므로 단순화하며 합치지 않는다.
    """
    rows = list_daily_intakes(conn, patient_id, HISTORY_START, D_MINUS_1)
    assert [r.on for r in rows] == [HISTORY_START + timedelta(days=i) for i in range(6)]
    inputs = _target_inputs(conn, patient_id)
    return tuple(
        DailyIntake(
            on=r.on,
            energy_kcal=r.energy_kcal,
            protein_g=r.protein_g,
            energy_pct=r.energy_pct,
            protein_pct=r.protein_pct,
            recorded_meals=r.recorded_meals,
            unrecorded_meals=r.unrecorded_meals,
            npo_meals=r.npo_meals,
            target=engine.daily_target(*inputs, on=r.on),
        )
        for r in rows
    )


def _demo_alert(
    conn: sqlite3.Connection,
    engine: RuleBasedNutritionEngine,
    patient_id: str,
    demo_day: DailyIntake,
) -> AlertResult:
    history = (*_stored_history(conn, engine, patient_id), demo_day)
    return engine.evaluate_alert(history, AlertRules(), DEMO_DATE)


# ---- D-1 판정 ----


@pytest.mark.parametrize(
    ("patient_id", "level", "nutrients", "avg_pcts", "streaks"),
    D_MINUS_1_TABLE,
    ids=[row[0] for row in D_MINUS_1_TABLE],
)
def test_seed_d_minus_1_alert_matches_demo_table(
    conn: sqlite3.Connection,
    patient_id: str,
    level: AlertLevel,
    nutrients: tuple[Nutrient, ...],
    avg_pcts: tuple[float, float],
    streaks: tuple[int, int],
) -> None:
    """시드 파일이나 시연 표가 바뀌면 이 테스트를 함께 고친다(스펙 3.8)."""
    alerts = list_alerts(conn, patient_id, D_MINUS_1, D_MINUS_1)
    assert len(alerts) == 1
    alert = alerts[0]
    assert alert.level == level
    assert alert.nutrients == nutrients
    assert [e.nutrient for e in alert.basis_values] == [Nutrient.ENERGY, Nutrient.PROTEIN]
    assert [e.avg_pct for e in alert.basis_values] == [
        pytest.approx(avg_pcts[0], abs=AVG_PCT_TOL),
        pytest.approx(avg_pcts[1], abs=AVG_PCT_TOL),
    ]
    assert tuple(e.low_days_streak for e in alert.basis_values) == streaks


# ---- 시연 전환 ----


def test_ns03_breakfast_30pct_turns_caution_into_warning(
    conn: sqlite3.Connection, engine: RuleBasedNutritionEngine
) -> None:
    """NS03: 아침 6칸 모두 0.3 → 경고(에너지·단백질). 시드나 시연 표가 바뀌면 함께 고친다."""
    nutrients = _demo_meal_nutrients(conn, engine, MealType.BREAKFAST, 0.3)
    assert nutrients.energy_kcal_est == pytest.approx(209.4, abs=0.05)
    assert nutrients.protein_g_est == pytest.approx(9.21, abs=0.005)
    assert nutrients.incomplete is False

    target = _target_on(conn, engine, "NS03", DEMO_DATE)
    demo_day = _demo_day_intake(engine, MealType.BREAKFAST, nutrients, target)
    assert demo_day.energy_pct == pytest.approx(37.0, abs=DEMO_PCT_TOL)
    assert demo_day.protein_pct == pytest.approx(46.0, abs=DEMO_PCT_TOL)

    result = _demo_alert(conn, engine, "NS03", demo_day)
    assert result.level == AlertLevel.WARNING
    assert result.nutrients == (Nutrient.ENERGY, Nutrient.PROTEIN)
    assert [(e.nutrient, e.low_days_streak) for e in result.evidence] == [
        (Nutrient.ENERGY, 5),
        (Nutrient.PROTEIN, 5),
    ]


def test_ns05_lunch_55pct_turns_none_into_caution(
    conn: sqlite3.Connection, engine: RuleBasedNutritionEngine
) -> None:
    """NS05: 점심 모든 칸 0.55 → 주의(에너지). 시드나 시연 표가 바뀌면 함께 고친다."""
    nutrients = _demo_meal_nutrients(conn, engine, MealType.LUNCH, 0.55)
    target = _target_on(conn, engine, "NS05", DEMO_DATE)
    demo_day = _demo_day_intake(engine, MealType.LUNCH, nutrients, target)

    result = _demo_alert(conn, engine, "NS05", demo_day)
    assert result.level == AlertLevel.CAUTION
    assert result.nutrients == (Nutrient.ENERGY,)
    energy = result.evidence[0]
    assert energy.nutrient == Nutrient.ENERGY
    assert energy.avg_pct == pytest.approx(74.1, abs=DEMO_PCT_TOL)
