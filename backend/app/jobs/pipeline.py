"""사진 한 장의 처리 단계 `process_photo` (스펙 3.6 처리 단계 1~6, 작업 토큰, 실패 처리).

claim → 섭취 추정(시간 제한·자동 재시도) → 분석 로그 → 결과 검증 → 기록 반영 → 추천 단계 순서로
진행한다. 쓰기는 모두 `runtime.writer.run_write`로 하고(`pipeline_writes`), claim 뒤 쓰기는 작업
토큰 조건이다. 끝 상태는 `done`·`not_determinable`·`failed` 중 하나이고, 토큰이 맞지 않으면
(기준 사진 교체 등) 아무것도 쓰지 않고 끝난다.

예상 밖 예외: claim 뒤 이름 붙인 실패가 아닌 예외도 그 단계 이름으로 실패 처리한다
(`"<stage>: <예외 이름>: <메시지>"`). 사진 경로가 `photos_dir` 밖이거나 파일이 없으면 파일을
열지 않고 `intake` 실패다. 실패 처리 쓰기까지 실패하면 ERROR 로그만 남긴다(사진은 `analyzing`).
`CancelledError`는 잡지 않는다.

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
from app.intake.types import (
    EstimationError,
    EstimationInputError,
    EstimationRequest,
    EstimationResponseError,
    IntakeEstimator,
)
from app.intake.validation import InvalidEstimationError, validate_estimation
from app.jobs.pipeline_writes import (
    STAGE_INTAKE,
    STAGE_RECOMMENDATION,
    Claimed,
    JobContext,
    OutcomeError,
    Recorded,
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
    retry_delay_s: float  # 다시 부르기 전 대기(초), 설정 `intake_retry_delay_s`. 0이면 바로 부른다


# 재시도 전 대기. 테스트가 실제로 기다리지 않도록 모듈 이름으로 바꿔 쓴다.
_retry_sleep = asyncio.sleep


@dataclass(frozen=True)
class _Failure:
    """이름 붙인 `intake` 단계 실패(추정 실패·시간 초과·사진 경로 문제)의 사유."""

    reason: str


@dataclass(frozen=True)
class _Rejected:
    """형식 오류로 거부된 응답. 재시도하지 않고 원문을 분석 로그에 남긴 뒤 실패 처리한다."""

    error: EstimationResponseError

    @property
    def reason(self) -> str:
        return str(self.error) or type(self.error).__name__


async def process_photo(photo_id: str, *, deps: PipelineDeps) -> None:
    """사진 한 장을 처리한다. 현재 식후 사진의 `queued`가 아니면 아무것도 하지 않는다."""
    runtime = deps.runtime
    claimed = await runtime.writer.run_write(
        partial(claim_photo, photo_id=photo_id, now=runtime.clock.now())
    )
    if claimed is None:
        return
    try:
        await _process_claimed(deps, claimed)
    except Exception as err:
        # 예상 밖 예외(스펙 3.6): 사진이 아직 `intake` 단계이므로 그 이름으로 claim 토큰 조건 실패
        # 처리한다. 기록 반영이 커밋된 뒤라면 토큰이 맞지 않아 아무것도 쓰지 않는다. 추천 단계의
        # 예외는 `_finish_recorded`가 새 토큰으로 처리한다. 취소(`CancelledError`)는 잡지 않는다.
        await _fail_safely(deps, claimed, STAGE_INTAKE, _describe(err))


async def _process_claimed(deps: PipelineDeps, claimed: Claimed) -> None:
    """claim 뒤 2~6단계. 이름 붙인 실패는 여기서 실패 처리하고, 그 밖의 예외는 올린다."""
    runtime = deps.runtime
    ctx = claimed.context
    photo_id = ctx.photo_id
    images = _resolve_images(deps, ctx)
    if isinstance(images, _Failure):
        await _fail_safely(deps, claimed, STAGE_INTAKE, images.reason)
        return
    baseline_image, post_image = images
    if not ctx.slots:
        # 배식 칸이 하나도 없는 발주는 어댑터마다 다르게 다루지 않도록 추정기를 부르기 전에 거른다.
        await _fail_safely(deps, claimed, STAGE_INTAKE, "invalid input: no served slots")
        return
    request = EstimationRequest(
        meal_order_id=ctx.meal_order_id,
        baseline_image=baseline_image,
        post_image=post_image,
        slots=ctx.slots,
    )

    raw = await _estimate(deps, request)
    if isinstance(raw, _Failure):
        await _fail_safely(deps, claimed, STAGE_INTAKE, raw.reason)
        return
    if isinstance(raw, _Rejected):
        await _log(deps, photo_id, raw.error, meal_order_id=ctx.meal_order_id, error=raw.reason)
        await _fail_safely(deps, claimed, STAGE_INTAKE, f"invalid response: {raw.reason}")
        return
    await _log(deps, photo_id, raw)
    try:
        result = validate_estimation(request, raw, deps.estimator.name)
    except InvalidEstimationError as err:
        await _fail_safely(deps, claimed, STAGE_INTAKE, f"invalid response: {err.reason}")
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
        await _fail_safely(deps, claimed, err.stage, err.reason)
        return
    if recorded is not None:
        await _finish_recorded(deps, ctx, recorded)


async def _finish_recorded(deps: PipelineDeps, ctx: JobContext, recorded: Recorded) -> None:
    """기록 반영 뒤: 판단 불가면 상승 훅을 띄우고, 판단 가능하고 수준이 올랐으면 추천 단계로 간다.

    기록 반영이 토큰을 바꿨으므로 추천 단계의 예상 밖 예외는 새 토큰으로 `recommendation` 실패
    처리한다.
    """
    if recorded.photo_status == "not_determinable":
        _spawn_hook_if_rose(deps, recorded.outcome, ctx.photo_id)
    elif recorded.outcome.rose:
        recommending = Claimed(ctx, recorded.token)
        try:
            await _recommend(deps, recommending, recorded.outcome)
        except Exception as err:
            await _fail_safely(deps, recommending, STAGE_RECOMMENDATION, _describe(err))


def _describe(err: Exception) -> str:
    """예상 밖 예외의 실패 사유 `"<예외 이름>: <메시지>"`."""
    return f"{type(err).__name__}: {err}"


def _resolve_images(deps: PipelineDeps, ctx: JobContext) -> tuple[Path, Path] | _Failure:
    """기준·식후 사진 경로를 `var_dir`에 붙여 `resolve()`한다. 파일은 열지 않는다.

    `photos_dir` 밖이거나 파일이 없으면 `_Failure`(사유)를 돌려준다.
    """
    photos_dir = deps.photos_dir.resolve()
    resolved: list[Path] = []
    for label, file_path in (("baseline", ctx.baseline_file_path), ("post", ctx.post_file_path)):
        path = (deps.var_dir / file_path).resolve()
        if not path.is_relative_to(photos_dir):
            return _Failure(f"{label} photo path outside photos dir: {file_path}")
        if not path.is_file():
            return _Failure(f"{label} photo file not found: {file_path}")
        resolved.append(path)
    return resolved[0], resolved[1]


async def _estimate(deps: PipelineDeps, request: EstimationRequest) -> object:
    """시간 제한 안에서 추정기를 부른다. `EstimationError`·시간 초과면 `retry_delay_s`초 기다렸다가
    `auto_retries`회 다시 부른다(429·529 같은 일시 장애에 바로 다시 부르지 않도록).

    결과(검증 전), 형식 오류면 바로 `_Rejected`, 입력 오류면 바로 `_Failure`("invalid input: …"),
    모두 실패했을 때 `_Failure`를 돌려준다.
    그 밖의 예외는 올린다.
    """
    reason = ""
    for attempt in range(deps.auto_retries + 1):
        try:
            return await asyncio.wait_for(deps.estimator.estimate(request), deps.timeout_s)
        except EstimationResponseError as err:
            return _Rejected(err)
        except EstimationInputError as err:
            return _Failure(f"invalid input: {err}")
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
        if attempt < deps.auto_retries and deps.retry_delay_s > 0:
            await _retry_sleep(deps.retry_delay_s)
    return _Failure(reason)


async def _log(
    deps: PipelineDeps,
    photo_id: str,
    raw: object,
    *,
    meal_order_id: str | None = None,
    error: str | None = None,
) -> None:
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
            meal_order_id=meal_order_id,
            error=error,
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


async def _fail_safely(deps: PipelineDeps, claimed: Claimed, stage: str, reason: str) -> None:
    """실패 처리. 그 쓰기까지 예외면 ERROR 로그만 남긴다(사진은 `analyzing`, 시작 때 복구)."""
    try:
        await _fail(deps, claimed, stage, reason)
    except Exception:
        logger.exception(
            "실패 처리 쓰기가 실패해 사진이 analyzing으로 남는다: %s (%s: %s)",
            claimed.context.photo_id,
            stage,
            reason,
        )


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
