"""기록 반영 실패와 재시도 복구 통합 테스트 (스펙 3.6 기록 반영 실패, G5·G6).

경고 판정에서 예외를 내는 엔진으로 업로드한 사진이 `failed`(`alert`)가 되고 그날 `daily_intakes`·
`alerts`가 바뀌지 않는지, 앱을 다시 시작해도 그대로인지, 정상 엔진으로 바꾼 뒤 재시도 API로
`done`이 되면서 두 테이블이 갱신되는지 확인한다. 추정기는 `FakeEstimator`(지연 0)다.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app import wiring
from app.config import Settings
from tests.api.pipeline_support import (
    BREAKFAST_BASELINE_URL,
    DEMO_TEXT,
    AlertFailingEngine,
    file_part,
    image_bytes,
    post_form,
    running_app,
)
from tests.jobs.support import (
    ORDER_ID,
    PID,
    alert_rows,
    daily_intake_rows,
    fetch_one,
    order_record,
    photo_state,
)

FAILING_ENGINE = "alert-failing"


def _today_recorded_meals(db: Path) -> int | None:
    row = fetch_one(
        db,
        "SELECT recorded_meals FROM daily_intakes WHERE patient_id = ? AND date = ?",
        (PID, DEMO_TEXT),
    )
    return None if row is None else row["recorded_meals"]


async def test_alert_failure_survives_restart_and_retry_updates_daily_and_alerts(
    pipeline_db: Path, register: Any
) -> None:
    daily_before = daily_intake_rows(pipeline_db)
    alerts_before = alert_rows(pipeline_db)
    register(wiring.NUTRITION_ENGINES, FAILING_ENGINE, AlertFailingEngine())

    # 1. 경고 판정 예외 → 사진 failed(alert), 그날 일별 섭취·판정 불변
    async with running_app(Settings(nutrition_engine=FAILING_ENGINE)) as first:
        baseline = await first.client.post(BREAKFAST_BASELINE_URL, files=file_part(image_bytes()))
        assert baseline.status_code == 201
        post = await first.client.post(
            "/api/photos", data=post_form(), files=file_part(image_bytes())
        )
        assert post.status_code == 202
        photo_id = post.json()["photo_id"]
        await first.settle()

    failed = photo_state(pipeline_db, photo_id)
    assert failed[:2] == ("failed", "alert")
    assert order_record(pipeline_db)["record_status"] == "failed"
    assert daily_intake_rows(pipeline_db) == daily_before
    assert alert_rows(pipeline_db) == alerts_before

    # 2. 정상 엔진으로 재시작: 사진은 failed 그대로, 두 테이블 불변
    async with running_app(Settings(nutrition_engine="fake")) as second:
        await second.settle()
        assert photo_state(pipeline_db, photo_id) == failed
        assert daily_intake_rows(pipeline_db) == daily_before
        assert alert_rows(pipeline_db) == alerts_before

        # 3. 재시도 API → done, 일별 섭취가 그 끼니를 포함해 갱신되고 새 판정 행
        response = await second.client.post(f"/api/photos/{photo_id}/retry")
        assert response.status_code == 202
        await second.settle()

        assert photo_state(pipeline_db, photo_id)[0] == "done"
        assert order_record(pipeline_db, ORDER_ID)["record_status"] == "recorded"
        assert daily_intake_rows(pipeline_db) != daily_before
        assert _today_recorded_meals(pipeline_db) == 1
        alerts_after = alert_rows(pipeline_db)
        assert len(alerts_after) == len(alerts_before) + 1
        assert alerts_after[: len(alerts_before)] == alerts_before
