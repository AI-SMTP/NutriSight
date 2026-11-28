"""시연 전환 통합 테스트 (스펙 3.6, G5).

규칙 기반 엔진으로 적재한 시드 DB(D=2026-12-05)와 실제 앱(lifespan·대기열·워커)에 HTTP로 시연일
사진을 올려 경고 판정, `alert.changed` 이벤트, 추천 카드 생성을 확인한다. 세션 픽스처
`seeded_db`는 Fake 엔진으로 적재한 DB라서 쓰지 않는다.

NS03 시연: 시연일 아침 30% 기록으로 주의에서 경고(에너지·단백질)로 바뀐다.
NS05 시연: 시연일 점심을 끼니 에너지 약 55%로 기록해 정상에서 주의(에너지)로 바뀐다.
시드 파일이나 시연 표(`docs/nutrition-algorithm.md`)가 바뀌면 이 테스트를 함께 고친다.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

from app import wiring
from app.config import DEFAULT_SEED_PATH, Settings
from app.intake.types import EstimationRequest, EstimationResult
from app.nutrition.engine import RuleBasedNutritionEngine
from app.nutrition.types import AlertLevel, Nutrient
from app.services.meal_outcome import ALERT_CHANGED_EVENT
from app.storage.db import connect
from app.storage.queries import list_alerts
from app.storage.records import AlertRow
from app.storage.seed import build_database, load_seed_file
from tests.api.pipeline_support import (
    DEMO_TEXT,
    RunningApp,
    file_part,
    image_bytes,
    post_form,
    running_app,
)
from tests.conftest import install_app_db
from tests.jobs.support import card_rows, order_record, photo_state, success
from tests.storage.demo import DEMO

ENGINE_NAME = "rule"
FIXED_ESTIMATOR = "fixed-fraction"
D_MINUS_1 = DEMO - timedelta(days=1)

# 섭취 결과 검증(`app/intake/validation.py`)은 0.1 단위 비율만 받아서 모든 칸 0.55는 사진 실패로
# 끝난다. 0.5와 0.6을 섞어 끼니 에너지를 약 55%(424.3 / 773 kcal)로 맞춘다.
NS05_LUNCH_FRACTION = 0.6
NS05_LUNCH_OVERRIDES = {"slot_1": 0.5, "slot_5": 0.5}


@pytest.fixture(scope="module")
def rule_seeded_db(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """실제 시드를 D=2026-12-05, `RuleBasedNutritionEngine`으로 적재한 DB. 복사해서만 쓴다."""
    path = tmp_path_factory.mktemp("rule_seeded") / "app.db"
    build_database(path, load_seed_file(DEFAULT_SEED_PATH), DEMO, RuleBasedNutritionEngine())
    return path


@pytest.fixture
def demo_db(monkeypatch: pytest.MonkeyPatch, isolated_var_dir: Path, rule_seeded_db: Path) -> Path:
    """시연일을 환경 변수로 고정하고 규칙 엔진 시드 DB를 `VAR_DIR/app.db`로 복사한다."""
    monkeypatch.setenv("DEMO_DATE", DEMO.isoformat())
    monkeypatch.setenv("FAKE_INTAKE_DELAY_S", "0")
    return install_app_db(isolated_var_dir, rule_seeded_db)


class FixedFractionEstimator:
    """칸마다 정해진 섭취 비율을 내는 성공 추정기. `overrides`에 없는 칸은 `fraction`이다.

    결과의 `estimate_basis`(`vlm:fake`)와 맞도록 `name`은 `fake`다.
    """

    name = "fake"

    def __init__(self, fraction: float, overrides: Mapping[str, float] | None = None) -> None:
        self.fraction = fraction
        self.overrides = dict(overrides or {})

    async def estimate(self, request: EstimationRequest) -> EstimationResult:
        result = success(request)
        slots = tuple(
            replace(slot, intake_fraction_est=self.overrides.get(slot.slot_id, self.fraction))
            for slot in result.slots
        )
        return replace(result, slots=slots)


def _demo_settings(register: Any, estimator: FixedFractionEstimator) -> Settings:
    register(wiring.INTAKE_ESTIMATORS, FIXED_ESTIMATOR, estimator)
    return Settings(
        nutrition_engine=ENGINE_NAME, intake_adapter=FIXED_ESTIMATOR, recommender="fake"
    )


async def _upload_meal(api: RunningApp, patient_id: str, meal: str) -> str:
    """시연일 `meal`의 기준·식후 사진을 올리고 처리가 끝나기를 기다려 식후 사진 ID를 돌려준다."""
    baseline = await api.client.post(
        f"/api/meals/{DEMO_TEXT}/{meal}/baseline", files=file_part(image_bytes())
    )
    assert baseline.status_code == 201
    post = await api.client.post(
        "/api/photos", data=post_form(patient_id, DEMO_TEXT, meal), files=file_part(image_bytes())
    )
    assert post.status_code == 202
    await api.settle()
    return post.json()["photo_id"]


def _assert_before_demo(db: Path, patient_id: str, level: AlertLevel) -> None:
    """업로드 전: D-1 판정이 `level` 한 행이고 추천 카드가 없다."""
    with connect(db) as conn:
        before = list_alerts(conn, patient_id, D_MINUS_1, D_MINUS_1)
    assert [alert.level for alert in before] == [level]
    assert card_rows(db, patient_id) == []


def _assert_rise(
    api: RunningApp,
    db: Path,
    patient_id: str,
    photo_id: str,
    *,
    previous: AlertLevel,
    level: AlertLevel,
    nutrients: tuple[Nutrient, ...],
) -> AlertRow:
    """사진 완료 → 시연일 판정 → `alert.changed` → 추천 카드를 확인하고 시연일 판정을 돌려준다."""
    assert photo_state(db, photo_id) == ("done", "recommendation", "warning_raised", None)

    alert_id = f"alert_{patient_id}_{DEMO_TEXT}_000001"
    with connect(db) as conn:
        alerts = list_alerts(conn, patient_id, DEMO, DEMO)
    assert [(a.alert_id, a.level, a.nutrients) for a in alerts] == [(alert_id, level, nutrients)]

    changed = [
        (event.data["previous_level"], event.data["level"], event.data["alert_id"])
        for event in api.events
        if event.name == ALERT_CHANGED_EVENT and event.data["patient_id"] == patient_id
    ]
    assert changed == [(previous.value, level.value, alert_id)]
    assert [row[1:] for row in card_rows(db, patient_id)] == [(alert_id, "active")]
    return alerts[0]


async def test_ns03_breakfast_30pct_raises_warning_and_creates_card(
    demo_db: Path, register: Any
) -> None:
    """NS03: 아침 모든 칸 0.3 → 주의에서 경고(에너지·단백질)로 오르고 추천 카드가 생긴다."""
    _assert_before_demo(demo_db, "NS03", AlertLevel.CAUTION)

    async with running_app(_demo_settings(register, FixedFractionEstimator(0.3))) as api:
        photo_id = await _upload_meal(api, "NS03", "breakfast")

        alert = _assert_rise(
            api,
            demo_db,
            "NS03",
            photo_id,
            previous=AlertLevel.CAUTION,
            level=AlertLevel.WARNING,
            nutrients=(Nutrient.ENERGY, Nutrient.PROTEIN),
        )
        record = order_record(demo_db, f"NS03_{DEMO_TEXT}_breakfast")
        assert record["record_status"] == "recorded"
        assert record["energy_kcal_est"] == pytest.approx(209.4, abs=0.05)
        assert record["protein_g_est"] == pytest.approx(9.21, abs=0.005)
        assert [(e.nutrient, e.low_days_streak) for e in alert.basis_values] == [
            (Nutrient.ENERGY, 5),
            (Nutrient.PROTEIN, 5),
        ]
        assert [e.avg_pct for e in alert.basis_values] == pytest.approx([33.1, 37.8], abs=0.05)


async def test_ns05_lunch_about_55pct_raises_caution_and_creates_card(
    demo_db: Path, register: Any
) -> None:
    """NS05: 점심 끼니 에너지 약 55% → 정상에서 주의(에너지)로 오르고 추천 카드가 생긴다."""
    _assert_before_demo(demo_db, "NS05", AlertLevel.NONE)
    estimator = FixedFractionEstimator(NS05_LUNCH_FRACTION, NS05_LUNCH_OVERRIDES)

    async with running_app(_demo_settings(register, estimator)) as api:
        photo_id = await _upload_meal(api, "NS05", "lunch")

        alert = _assert_rise(
            api,
            demo_db,
            "NS05",
            photo_id,
            previous=AlertLevel.NONE,
            level=AlertLevel.CAUTION,
            nutrients=(Nutrient.ENERGY,),
        )
        # 분석이 실패해도 창 이동만으로 평균 74.36%가 되어 같은 주의·이벤트·카드가 생긴다.
        # 정상 기록은 사진 상태와 아래 기록·평균 단언이 구분하므로 허용 오차를 넓히지 않는다.
        record = order_record(demo_db, f"NS05_{DEMO_TEXT}_lunch")
        assert record["record_status"] == "recorded"
        assert record["energy_kcal_est"] == pytest.approx(424.3, abs=0.05)
        [energy] = [e for e in alert.basis_values if e.nutrient is Nutrient.ENERGY]
        assert energy.avg_pct == pytest.approx(74.1, abs=0.1)
