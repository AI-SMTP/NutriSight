"""분석 작업 실행기 `IntakeJobRunner` (스펙 3.6 대기열과 워커, 3.7 재기동 복구).

- 대기열은 `asyncio.Queue[str]`(사진 ID)이고, 워커 수가 동시 섭취 추정 호출 수 상한이다.
- `enqueue`는 이벤트 루프 스레드에서만 부른다. 같은 ID가 여러 번 들어가도 claim이 한 번만
  성공하므로 해가 없다.
- 워커는 `runtime.tasks.spawn`으로 띄운 앱 소유 태스크라 `runtime.aclose()`가 함께 취소한다.
  처리 중 취소된 사진은 `analyzing`으로 남고 다음 시작 때 `recover`가 되돌린다.
- `recover`는 lifespan이 워커 시작 전에 한 번 부른다. 이벤트를 발행하지 않는다.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from datetime import datetime
from functools import partial

from app.jobs.pipeline import PipelineDeps, process_photo
from app.jobs.pipeline_writes import OUTCOME_WARNING_RAISED, STAGE_RECOMMENDATION
from app.nutrition.types import RecordStatus
from app.services.clock import next_timestamp
from app.services.unit_of_work import WriteResult
from app.storage import pipeline
from app.storage.records import PhotoRow

logger = logging.getLogger(__name__)

__all__ = ["IntakeJobRunner", "recover_photos"]

_ANALYZING = "analyzing"


class IntakeJobRunner:
    """사진 분석 대기열과 고정 개수 워커."""

    def __init__(self, deps: PipelineDeps, *, workers: int) -> None:
        if workers < 1:
            raise ValueError(f"워커 수는 1 이상이어야 한다: {workers}")
        self._deps = deps
        self._worker_count = workers
        self._queue: asyncio.Queue[str] = asyncio.Queue()
        self._workers: tuple[asyncio.Task[None], ...] = ()

    @property
    def workers(self) -> tuple[asyncio.Task[None], ...]:
        """`start()`가 띄운 워커 태스크들. 시작 전이면 빈 튜플."""
        return self._workers

    def start(self) -> None:
        """워커를 앱 소유 태스크로 띄운다. 두 번 부르면 `RuntimeError`."""
        if self._workers:
            raise RuntimeError("분석 작업 실행기가 이미 시작됐다")
        spawn = self._deps.runtime.tasks.spawn
        self._workers = tuple(spawn(self._work()) for _ in range(self._worker_count))

    def enqueue(self, photo_id: str) -> None:
        """사진 ID를 대기열에 넣는다. 이벤트 루프 스레드 전용."""
        self._queue.put_nowait(photo_id)

    async def join(self) -> None:
        """대기열에 넣은 사진이 모두 처리될 때까지 기다린다."""
        await self._queue.join()

    async def recover(self) -> tuple[str, ...]:
        """재기동 사진 복구(스펙 3.7)를 한 트랜잭션으로 쓰고 `queued`가 된 사진을 대기열에 넣는다.

        대기열에 넣은 사진 ID를 `uploaded_at` 순으로 돌려준다.
        """
        runtime = self._deps.runtime
        queued = await runtime.writer.run_write(partial(recover_photos, now=runtime.clock.now()))
        for photo_id in queued:
            self.enqueue(photo_id)
        return queued

    async def _work(self) -> None:
        """대기열에서 사진을 하나씩 꺼내 처리한다. 취소 외 예외는 ERROR 로그 뒤 다음으로 간다."""
        while True:
            photo_id = await self._queue.get()
            try:
                await process_photo(photo_id, deps=self._deps)
            except Exception:
                logger.exception("사진 처리가 예상 밖 예외로 끝났다: %s", photo_id)
            finally:
                self._queue.task_done()


def recover_photos(conn: sqlite3.Connection, *, now: datetime) -> WriteResult[tuple[str, ...]]:
    """현재 식후 사진 중 처리 중이던 것을 정리한다(스펙 3.7). 이벤트는 만들지 않는다.

    - `analyzing`(`recommendation`): 기록 반영이 커밋됐으므로 `done`(`warning_raised`)으로 끝내고
      칸별 섭취·끼니 합계·기록 상태·일별 섭취·판정은 그대로 둔다.
    - 그 밖의 `uploaded`·`queued`·`analyzing`: 기준 사진이 있으면 `queued`, 없으면
      `waiting_baseline`, `stage`·`outcome`·`error`를 비우고 기록 `pending`.

    `queued`가 된 사진 ID를 `uploaded_at`·`photo_id` 순으로 돌려준다.
    """
    queued: list[str] = []
    for photo in pipeline.list_recovery_photos(conn):
        if photo.status == _ANALYZING and photo.stage == STAGE_RECOMMENDATION:
            _set_status(conn, photo, "done", STAGE_RECOMMENDATION, OUTCOME_WARNING_RAISED, now)
            continue
        baseline_id = pipeline.get_plan_baseline_photo_id(conn, photo.meal_plan_id)
        status = "waiting_baseline" if baseline_id is None else "queued"
        _set_status(conn, photo, status, None, None, now)
        if photo.meal_order_id is not None:
            pipeline.set_order_record_status(conn, photo.meal_order_id, RecordStatus.PENDING)
        if status == "queued":
            queued.append(photo.photo_id)
    return WriteResult(tuple(queued))


def _set_status(
    conn: sqlite3.Connection,
    photo: PhotoRow,
    status: str,
    stage: str | None,
    outcome: str | None,
    now: datetime,
) -> None:
    _, token = next_timestamp(now, photo.updated_at)
    changed = pipeline.update_photo_status(
        conn,
        photo.photo_id,
        expected_status=photo.status,
        expected_updated_at=photo.updated_at,
        status=status,
        stage=stage,
        outcome=outcome,
        error=None,
        updated_at=token,
    )
    if not changed:
        # 같은 쓰기 트랜잭션 안에서 방금 읽은 행이라 일어나지 않는다.
        raise RuntimeError(f"사진 상태를 바꾸지 못했다: {photo.photo_id}")
