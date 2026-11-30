"""요청·사진 입력 오류와 배식 칸 없는 발주의 실패 처리 (이슈 #37).

입력 오류는 같은 입력으로 다시 불러도 나아지지 않으므로 자동 재시도하지 않고
`intake: invalid input: <사유>`로 실패 처리한다. 배식 칸이 하나도 없는 발주는 추정기를
부르기 전에 실행기가 거른다.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from app.intake.types import EstimationError, EstimationInputError
from app.jobs.pipeline import process_photo
from app.storage.db import connect
from tests.jobs.support import (
    PLAN_ID,
    TIMEOUT,
    PipelineEnvs,
    ScriptedEstimator,
    add_post_photo,
    order_record,
    photo_state,
    slot_intakes,
    success,
)


async def _run(photo_id: str, env) -> None:
    await asyncio.wait_for(process_photo(photo_id, deps=env.deps), TIMEOUT)


def test_input_error_is_value_error_not_estimation_error() -> None:
    """기존 `ValueError` 호출부와 호환되고, 재시도 대상(`EstimationError`)과는 섞이지 않는다."""
    assert issubclass(EstimationInputError, ValueError)
    assert not issubclass(EstimationInputError, EstimationError)


@pytest.mark.parametrize("auto_retries", [0, 2])
async def test_input_error_fails_without_retry(
    envs: PipelineEnvs, service_db: Path, auto_retries: int
) -> None:
    photo_id = add_post_photo(service_db)
    rejected = EstimationInputError("Tray photo must be a regular file")
    estimator = ScriptedEstimator([rejected, success])
    env = envs(estimator=estimator, auto_retries=auto_retries, retry_delay_s=1.0)

    await _run(photo_id, env)

    assert len(estimator.calls) == 1
    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error == "intake: invalid input: Tray photo must be a regular file"
    assert order_record(service_db)["record_status"] == "failed"
    assert slot_intakes(service_db) == []
    assert not env.deps.intake_log.exists()


async def test_order_without_served_slots_fails_before_estimation(
    envs: PipelineEnvs, service_db: Path
) -> None:
    photo_id = add_post_photo(service_db)
    with connect(service_db) as conn:
        conn.execute(
            "UPDATE meal_plan_slots SET menu_name = NULL, served_g = 0, energy_kcal = 0,"
            " protein_g = 0 WHERE meal_plan_id = ?",
            (PLAN_ID,),
        )
    estimator = ScriptedEstimator()
    env = envs(estimator=estimator)

    await _run(photo_id, env)

    assert estimator.calls == []
    status, stage, _, error = photo_state(service_db, photo_id)
    assert (status, stage) == ("failed", "intake")
    assert error == "intake: invalid input: no served slots"
    assert order_record(service_db)["record_status"] == "failed"
