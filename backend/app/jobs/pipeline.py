"""사진 한 장의 처리 단계 `process_photo` (스펙 3.6 처리 단계 1~6, 작업 토큰, 실패 처리).

claim → 섭취 추정(시간 제한·자동 재시도) → 분석 로그 → 결과 검증 → 기록 반영 → 추천 단계 순서로
진행한다. 쓰기는 모두 `runtime.writer.run_write`로 하고(`pipeline_writes`), claim 뒤 쓰기는 작업
토큰 조건이다. 끝 상태는 `done`·`not_determinable`·`failed` 중 하나이고, 토큰이 맞지 않으면
(기준 사진 교체 등) 아무것도 쓰지 않고 끝난다.

경고 상승 훅: 판단 가능 사진은 추천 단계에서 기다리고, 판단 불가·실패 경로는
`runtime.tasks.spawn`으로 띄우고 기다리지 않는다.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from functools import partial
from pathlib import Path

from app.intake.log import append_intake_log
from app.intake.types import EstimationError, EstimationRequest, IntakeEstimator
from app.intake.validation import InvalidEstimationError, validate_estimation
from app.jobs.pipeline_writes import (
    STAGE_INTAKE,
    Claimed,
    OutcomeError,
    StageError,
    claim_photo,
    finish_recommendation,
    record_estimate,
    record_failure,
)
from app.nutrition.types import NutritionEngine
from app.services.clock import format_app_timestamp
from app.services.generation import RecommendationDeps, on_alert_evaluated
from app.services.meal_outcome import MealOutcome
from app.services.runtime import AppRuntime, RuntimeClosedError

logger = logging.getLogger(__name__)

__all__ = ["PipelineDeps", "process_photo"]


@dataclass(frozen=True)
class PipelineDeps:
    """처리 단계가 쓰는 의존성 묶음."""

    runtime: AppRuntime
    db_path: Path
    photos_dir: Path
    var_dir: Path  # `photos.file_path`(VAR_DIR 기준 상대 경로)를 붙이는 기준
    intake_log: Path  # 분석 로그(JSON Lines)
    estimator: IntakeEstimator
    engine: NutritionEngine
    recommendation_deps: RecommendationDeps
    timeout_s: float  # 추정 호출 한 번의 시간 제한(초), 설정 `intake_timeout_s`
    auto_retries: int  # `EstimationError`·시간 초과 뒤 다시 부르는 횟수, 설정 `intake_auto_retries`


@dataclass(frozen=True)
class _EstimateFailed:
    reason: str


async def process_photo(photo_id: str, *, deps: PipelineDeps) -> None:
    """사진 한 장을 처리한다. 현재 식후 사진의 `queued`가 아니면 아무것도 하지 않는다."""
    runtime = deps.runtime
    claimed = await runtime.writer.run_write(
        partial(claim_photo, photo_id=photo_id, now=runtime.clock.now())
    )
    if claimed is None:
        return
    ctx = claimed.context
    request = EstimationRequest(
        meal_order_id=ctx.meal_order_id,
        baseline_image=deps.var_dir / ctx.baseline_file_path,
        post_image=deps.var_dir / ctx.post_file_path,
        slots=ctx.slots,
    )

    raw = await _estimate(deps, request)
    if isinstance(raw, _EstimateFailed):
        await _fail(deps, claimed, STAGE_INTAKE, raw.reason)
        return
    await _log(deps, photo_id, raw)
    try:
        result = validate_estimation(request, raw, deps.estimator.name)
    except InvalidEstimationError as err:
        await _fail(deps, claimed, STAGE_INTAKE, f"invalid response: {err.reason}")
        return

    try:
        recorded = await runtime.writer.run_write(
            partial(
                record_estimate,
                claimed=claimed,
                result=result,
                engine=deps.engine,
                now=runtime.clock.now(),
            )
        )
    except StageError as err:
        await _fail(deps, claimed, err.stage, err.reason)
        return
    if recorded is None:
        return
    if recorded.photo_status == "not_determinable":
        _spawn_hook_if_rose(deps, recorded.outcome, photo_id)
    elif recorded.outcome.rose:
        await _recommend(deps, Claimed(ctx, recorded.token), recorded.outcome)


async def _estimate(deps: PipelineDeps, request: EstimationRequest) -> object:
    """시간 제한 안에서 추정기를 부른다. `EstimationError`·시간 초과면 `auto_retries`회 다시 부른다.

    결과(검증 전) 또는 모두 실패했을 때 `_EstimateFailed`를 돌려준다. 그 밖의 예외는 올린다.
    """
    reason = ""
    for attempt in range(deps.auto_retries + 1):
        try:
            return await asyncio.wait_for(deps.estimator.estimate(request), deps.timeout_s)
        except EstimationError as err:
            reason = str(err) or type(err).__name__
        except TimeoutError:
            reason = f"timeout after {deps.timeout_s:g}s"
        logger.warning(
            "섭취 추정 실패(%d/%d): %s (%s)",
            attempt + 1,
            deps.auto_retries + 1,
            request.meal_order_id,
            reason,
        )
    return _EstimateFailed(reason)


async def _log(deps: PipelineDeps, photo_id: str, raw: object) -> None:
    """분석 로그 한 줄을 덧붙인다. 실패해도 WARNING 로그만 남기고 진행한다."""
    at = format_app_timestamp(deps.runtime.clock.now())
    try:
        await asyncio.to_thread(
            append_intake_log,
            deps.intake_log,
            photo_id=photo_id,
            estimator=deps.estimator.name,
            result=raw,
            at=at,
        )
    except (OSError, ValueError, TypeError) as err:
        logger.warning("분석 로그를 쓰지 못했다: %s (%s)", photo_id, err)


async def _fail(deps: PipelineDeps, claimed: Claimed, stage: str, reason: str) -> None:
    """실패 처리. 끼니 기록 반영이 예외면 그것 없이 상태만 다시 쓰고 WARNING 로그를 남긴다."""
    runtime = deps.runtime
    write = partial(record_failure, claimed=claimed, stage=stage, reason=reason, engine=deps.engine)
    try:
        failed = await runtime.writer.run_write(
            partial(write, now=runtime.clock.now(), with_outcome=True)
        )
    except OutcomeError as err:
        logger.warning(
            "실패 처리 중 끼니 기록 반영이 실패해 상태만 쓴다: %s (%s)",
            claimed.context.photo_id,
            err,
        )
        failed = await runtime.writer.run_write(
            partial(write, now=runtime.clock.now(), with_outcome=False)
        )
    if failed is not None and failed.outcome is not None:
        _spawn_hook_if_rose(deps, failed.outcome, claimed.context.photo_id)


def _spawn_hook_if_rose(deps: PipelineDeps, outcome: MealOutcome, photo_id: str) -> None:
    """수준이 올랐으면 경고 상승 훅을 앱 소유 태스크로 띄운다(기다리지 않는다)."""
    if not outcome.rose:
        return
    try:
        deps.runtime.tasks.spawn(_run_hook(deps, outcome, photo_id))
    except RuntimeClosedError:
        # 종료 중이면 다음 시작 때 추천 누락 복구(3.7a)가 다시 부른다.
        logger.warning("종료 중이라 경고 상승 훅을 띄우지 않는다: %s", photo_id)


async def _run_hook(deps: PipelineDeps, outcome: MealOutcome, photo_id: str) -> None:
    """경고 상승 훅을 부른다. 예외는 ERROR 로그로 남기고 올리지 않는다(취소는 올린다)."""
    try:
        await on_alert_evaluated(
            outcome.patient_id,
            outcome.previous_level,
            outcome.alert_id,
            deps=deps.recommendation_deps,
        )
    except Exception:
        logger.exception("경고 상승 훅이 실패했다: %s (%s)", photo_id, outcome.alert_id)


async def _recommend(deps: PipelineDeps, claimed: Claimed, outcome: MealOutcome) -> None:
    """추천 단계: 훅을 기다린 뒤 결과·예외와 무관하게 사진을 `done`으로 끝낸다(토큰 조건)."""
    await _run_hook(deps, outcome, claimed.context.photo_id)
    await deps.runtime.writer.run_write(
        partial(
            finish_recommendation,
            ctx=claimed.context,
            token=claimed.token,
            now=deps.runtime.clock.now(),
        )
    )
