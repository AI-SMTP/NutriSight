"""사진 파이프라인 쓰기 라우트의 실행 경계 (스펙 3.3a 쓰기 흐름, 3.4 업로드 처리).

업로드 2개·재시도·전량 기록 라우트는 "쓰기 → 커밋 → 후속 작업(대기열 등록·훅 띄우기)"을 한
코루틴으로 묶어 `runtime.tasks.run_shielded`로 실행한다. 요청이 취소돼도 그 코루틴은 앱 소유
태스크로 끝까지 돌아, 커밋된 `queued` 사진은 대기열에 들어가고 상승 판정의 훅은 띄워진다.

업로드의 바이트 읽기·이미지 검증은 요청 안(`read_image`)에서 하고, 파일 쓰기부터 코루틴
(`save_then_write`) 안이다. `run_write`가 예외로 끝나면(서비스 검사 실패든 커밋 실패든 트랜잭션은
롤백됐다) 먼저 쓴 파일을 지우고 다시 던진다. 취소(`CancelledError`)는 지우지 않는다. 실행 중인
쓰기는 취소와 무관하게 커밋될 수 있고, 버려진 쓰기의 파일은 고아 파일 범위다(3.4 5단계).
대기열 등록·훅 띄우기는 이벤트 루프 스레드인 이 코루틴에서 커밋 뒤에 한다.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from collections.abc import Callable, Coroutine, Iterable
from dataclasses import dataclass
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any

from fastapi import Request, UploadFile

from app.api.uploads import read_upload_bytes
from app.config import Settings, storage_paths
from app.intake.image import normalize_image
from app.jobs.runner import IntakeJobRunner
from app.services.generation import RecommendationDeps, on_alert_evaluated
from app.services.meal_outcome import MealOutcome
from app.services.runtime import AppRuntime, RuntimeClosedError
from app.services.unit_of_work import WriteResult
from app.storage.photos import new_photo_id, save_photo_bytes

logger = logging.getLogger(__name__)

# 동시에 디코딩·정규화하는 업로드 이미지 수 상한. Pillow 픽셀 상한(`Image.MAX_IMAGE_PIXELS`)은
# 기본값을 그대로 두므로, 큰 이미지 여러 장을 한꺼번에 풀어 메모리가 바닥나지 않게 막는다.
MAX_CONCURRENT_NORMALIZATIONS = 2


def new_normalize_slots() -> asyncio.Semaphore:
    """앱 하나가 함께 쓰는 정규화 자리(`MAX_CONCURRENT_NORMALIZATIONS`개)."""
    return asyncio.Semaphore(MAX_CONCURRENT_NORMALIZATIONS)


@dataclass(frozen=True)
class WriteContext:
    """쓰기 라우트가 함께 쓰는 앱 런타임·실행기·추천 의존성·사진 디렉토리."""

    runtime: AppRuntime
    runner: IntakeJobRunner
    recommendation_deps: RecommendationDeps
    photos_dir: Path
    upload_max_bytes: int
    normalize_slots: asyncio.Semaphore

    @classmethod
    def of(cls, request: Request) -> WriteContext:
        state = request.app.state
        settings: Settings = state.settings
        return cls(
            runtime=state.runtime,
            runner=state.intake_runner,
            recommendation_deps=state.recommendation_deps,
            photos_dir=storage_paths(settings).photos_dir,
            upload_max_bytes=settings.upload_max_bytes,
            normalize_slots=state.normalize_slots,
        )

    def enqueue_all(self, photo_ids: Iterable[str]) -> None:
        """커밋된 `queued` 사진을 대기열에 넣는다(이벤트 루프 스레드 전용)."""
        for photo_id in photo_ids:
            self.runner.enqueue(photo_id)

    async def shielded[T](self, coro: Coroutine[Any, Any, T], *, label: str) -> T:
        """`coro`를 앱 소유 태스크로 돌리고 결과를 기다린다(요청 취소와 무관하게 끝까지 돈다)."""
        return await self.runtime.tasks.run_shielded(coro, label=label)


async def read_image(upload: UploadFile, *, max_bytes: int, slots: asyncio.Semaphore) -> bytes:
    """업로드를 상한 안에서 읽고 정규화한 JPEG 바이트를 돌려준다(스펙 3.4 1·2단계).

    정규화는 `slots` 자리 하나를 쥐고 스레드에서 한다. 요청이 취소돼도 스레드는 멈추지 않으므로
    자리는 스레드가 끝날 때 돌려준다. 상한 초과 `UploadTooLargeError`(413), 빈 파일
    `EmptyUploadError`·손상·미지원 `InvalidImageError`(422). 아무것도 쓰지 않는다.
    """
    data = await read_upload_bytes(upload, max_bytes=max_bytes)
    await slots.acquire()
    try:
        task = asyncio.ensure_future(asyncio.to_thread(normalize_image, data))
    except BaseException:
        slots.release()
        raise
    task.add_done_callback(partial(_release_slot, slots))
    return await asyncio.shield(task)


def _release_slot(slots: asyncio.Semaphore, task: asyncio.Future[bytes]) -> None:
    """정규화 스레드가 끝나면 자리를 돌려준다. 버려진 결과의 예외는 여기서 회수한다."""
    slots.release()
    if not task.cancelled():
        task.exception()


async def save_then_write[T](
    ctx: WriteContext,
    jpeg: bytes,
    make_write: Callable[[str, datetime], Callable[[sqlite3.Connection], WriteResult[T]]],
) -> T:
    """새 사진 ID로 파일을 먼저 쓰고 쓰기를 실행한다. 쓰기가 예외로 끝나면 파일을 지운다.

    `make_write(photo_id, now)`가 쓰기 함수를 만든다. `now`는 앱 시계 현재 시각이다.
    """
    photo_id = new_photo_id()
    path = await asyncio.to_thread(save_photo_bytes, ctx.photos_dir, photo_id, jpeg)
    try:
        return await ctx.runtime.writer.run_write(make_write(photo_id, ctx.runtime.clock.now()))
    except Exception:
        discard_photo_file(path)
        raise


def discard_photo_file(path: Path) -> None:
    """롤백된 쓰기의 사진 파일을 지운다. 없으면 무시하고, 삭제 실패는 WARNING 로그만 남긴다."""
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("롤백된 업로드의 사진 파일을 지우지 못했다: %s", path, exc_info=True)


def spawn_rise_hook(ctx: WriteContext, outcome: MealOutcome, *, label: str) -> None:
    """경고 수준이 올랐으면 상승 훅을 앱 소유 태스크로 띄운다(기다리지 않는다).

    종료 중이라 띄우지 못하면 WARNING 로그만 남긴다. 다음 시작 때 추천 누락 복구(3.7a)가
    다시 부른다.
    """
    if not outcome.rose:
        return
    try:
        ctx.runtime.tasks.spawn(_run_hook(ctx.recommendation_deps, outcome, label))
    except RuntimeClosedError:
        logger.warning("종료 중이라 경고 상승 훅을 띄우지 않는다: %s", label)


async def _run_hook(deps: RecommendationDeps, outcome: MealOutcome, label: str) -> None:
    """경고 상승 훅을 부른다. 예외는 ERROR 로그로 남기고 올리지 않는다(취소는 올린다)."""
    try:
        await on_alert_evaluated(
            outcome.patient_id, outcome.previous_level, outcome.alert_id, deps=deps
        )
    except Exception:
        logger.exception("경고 상승 훅이 실패했다: %s (%s)", label, outcome.alert_id)
