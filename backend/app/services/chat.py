"""대화 한 턴을 잇는 부품: 실행 예약·이벤트 채널·카드 접근·의존성 묶음 (대화 스펙 3.6).

- `BusyThreads`는 스레드별 실행 예약이다. 이벤트 루프 스레드에서 `await` 없이 확인·등록하므로
  같은 스레드의 두 요청 중 하나만 성공한다.
- `TurnChannel`은 턴 전용 이벤트 큐(최대 `TURN_QUEUE_SIZE`개)다. 넣기는 막히지 않고, 읽는 쪽이
  느려 큐가 가득 차면 끊긴 것과 같이 분리해 소비자를 바로 끝낸다. 실행과 기록은 계속된다.
- `SqliteChatCards`는 `ChatCards`의 SQLite 구현이다. 읽기는 `to_thread`, 쓰기는 `run_shielded` +
  쓰기 실행기라 호출자가 취소돼도 시작된 쓰기는 커밋·발행까지 끝난다.
- `ChatDeps`는 앱이 만든 대화 의존성이다. 체크포인터는 lifespan에서 열리므로 변경 가능한
  `CheckpointerSlot`에 담는다(계획 D6).
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from langchain_core.language_models import BaseChatModel
from langgraph.checkpoint.base import BaseCheckpointSaver

from app.recommender.agent.events import ChatEvent
from app.recommender.guideline_types import GuidelineSearch
from app.services import recommendations as rec_service
from app.services.clock import format_app_timestamp
from app.services.ports import PatientDataPort, RecommendationCard, RecommendationItem
from app.services.runtime import AppRuntime
from app.services.unit_of_work import WriteResult, run_in_db

logger = logging.getLogger(__name__)

TURN_QUEUE_SIZE = 1000


class ThreadBusyError(RuntimeError):
    """이미 실행 중인 턴이 있는 스레드에 새 턴을 예약하려 했다."""


class BusyThreads:
    """실행 중인 스레드 ID 집합. 이벤트 루프 스레드에서만 다룬다."""

    def __init__(self) -> None:
        self._running: set[str] = set()

    def reserve(self, thread_id: str) -> None:
        """예약한다. 이미 예약돼 있으면 `ThreadBusyError`. 확인과 등록 사이에 `await`가 없다."""
        if thread_id in self._running:
            raise ThreadBusyError(f"이미 실행 중인 대화다: {thread_id}")
        self._running.add(thread_id)

    def release(self, thread_id: str) -> None:
        """예약을 푼다. 예약이 없어도 아무 일도 하지 않는다(여러 번 불러도 안전)."""
        self._running.discard(thread_id)

    def is_running(self, thread_id: str) -> bool:
        """그 스레드에 실행 중인 턴이 있는가."""
        return thread_id in self._running


class TurnChannel:
    """턴 하나의 이벤트 큐. 종료 표식 `None`이 들어가면 `events()`가 끝난다.

    분리(`detach`)는 소비자가 떠났다는 표시다. 분리 뒤 `send`는 이벤트를 버린다. 큐가 가득 차
    넣을 수 없으면(`send`·`finish` 모두) 분리하고 남은 이벤트를 비운 뒤 종료 표식을 넣어,
    소비자가 남은 이벤트 없이 바로 끝나게 한다.

    이벤트 버스 구독자(`app/events/bus.py`)는 넘치면 남은 이벤트를 낸 뒤 예외로 끝나지만, 이 채널은
    남은 이벤트를 버리고 조용히 끝난다. 대화 기록은 체크포인트에 남으므로 화면이 종료 이벤트 없는
    스트림 끝을 끊김으로 보고 메시지를 다시 읽으면 된다(스펙 리뷰 Note 2).

    `asyncio.Queue`를 쓰므로 모든 메서드는 이벤트 루프 스레드에서만 부른다.
    """

    def __init__(self, thread_id: str, maxsize: int = TURN_QUEUE_SIZE) -> None:
        self._thread_id = thread_id
        self._queue: asyncio.Queue[ChatEvent | None] = asyncio.Queue(maxsize=maxsize)
        self._detached = False
        self._ended = False

    @property
    def detached(self) -> bool:
        """소비자가 분리됐는가(끊김 또는 넘침)."""
        return self._detached

    @property
    def pending(self) -> int:
        """큐에 남은 항목 수(종료 표식 포함)."""
        return self._queue.qsize()

    def send(self, event: ChatEvent) -> None:
        """이벤트를 막히지 않게 넣는다. 분리 뒤면 버리고, 가득 차 있으면 넘침 처리한다."""
        if self._detached or self._ended:
            return
        try:
            self._queue.put_nowait(event)
        except asyncio.QueueFull:
            self._overflow()

    def finish(self) -> None:
        """종료 표식을 넣는다. 가득 차 있으면 넘침 처리한다. 두 번째 호출부터는 무시한다."""
        if self._ended:
            return
        try:
            self._queue.put_nowait(None)
        except asyncio.QueueFull:
            self._overflow()
            return
        self._ended = True

    def detach(self) -> None:
        """소비자가 떠났음을 표시하고 남은 이벤트를 버린다. 이후 `send`는 버린다.

        이미 들어간 종료 표식까지 버리므로 `events()`를 읽는 소비자 자신(SSE 생성기의 `finally`)만
        부른다. 다른 곳에서 부르면 기다리던 소비자가 끝나지 않는다.
        """
        self._detached = True
        self._drain()

    async def events(self) -> AsyncIterator[ChatEvent]:
        """넣은 순서대로 이벤트를 내고 종료 표식에서 끝난다."""
        while True:
            event = await self._queue.get()
            if event is None:
                return
            yield event

    def _overflow(self) -> None:
        # 스레드 ID만 남긴다. 이벤트 본문(질문·환자 정보)은 로그에 넣지 않는다.
        logger.warning("대화 이벤트 큐가 가득 차 소비자를 분리한다: thread_id=%s", self._thread_id)
        self.detach()
        self._queue.put_nowait(None)  # 방금 비웠으므로 자리가 있다
        self._ended = True

    def _drain(self) -> None:
        while not self._queue.empty():
            self._queue.get_nowait()


class SqliteChatCards:
    """환자와 대화에 묶인 업무 DB 카드 접근(`ChatCards` 구현)."""

    def __init__(self, runtime: AppRuntime, patient_id: str, thread_id: str) -> None:
        """읽기·쓰기 모두 `runtime` 쓰기 실행기의 DB를 쓴다. DB 파일은 열지 않는다."""
        self._runtime = runtime
        self._patient_id = patient_id
        self._thread_id = thread_id

    async def current(self) -> RecommendationCard | None:
        """묶인 환자의 현재 카드. 없으면 `None`, 없는 환자면 `PatientNotFoundError`."""
        return await asyncio.to_thread(
            run_in_db,
            self._runtime.writer.db_path,
            lambda conn: rec_service.current_card(conn, self._patient_id),
            mode="read",
        )

    async def save(
        self,
        recommendation_id: str,
        edits: tuple[RecommendationItem, ...],
        expected_updated_at: datetime,
    ) -> RecommendationCard:
        """`edit_by_chat`으로 저장한다. 판정 순서는 `ChatCards.save`와 같다.

        `expected_updated_at`은 저장 문자열로 바꿔 비교한다(시간대 있는 값은 `ValueError`, D3).
        수정 시각은 쓰기 함수 안에서 읽어 쓰기 실행 순서와 시각 순서가 어긋나지 않게 한다.
        """
        expected = format_app_timestamp(expected_updated_at)
        runtime = self._runtime

        def write(conn: sqlite3.Connection) -> WriteResult[RecommendationCard]:
            # 호출 시점에 모듈 속성으로 찾아, 대화 수정이 `edit_by_chat` 한 곳을 거치게 한다.
            return rec_service.edit_by_chat(
                conn,
                self._patient_id,
                recommendation_id,
                edits,
                self._thread_id,
                expected,
                runtime.clock.now(),
            )

        return await runtime.tasks.run_shielded(
            runtime.writer.run_write(write),
            label=f"대화 추천 카드 수정 {recommendation_id}",
        )


class CheckpointerSlot:
    """lifespan이 열고 닫는 체크포인터 자리. 열리기 전·닫힌 뒤 `get()`은 `RuntimeError`."""

    def __init__(self) -> None:
        self._saver: BaseCheckpointSaver[Any] | None = None

    def set(self, saver: BaseCheckpointSaver[Any]) -> None:
        """열린 체크포인터를 둔다."""
        self._saver = saver

    def get(self) -> BaseCheckpointSaver[Any]:
        """열린 체크포인터. 없으면 `RuntimeError`."""
        if self._saver is None:
            raise RuntimeError("대화 체크포인터가 열려 있지 않다")
        return self._saver

    def clear(self) -> None:
        """체크포인터를 비운다(닫기 직전)."""
        self._saver = None


@dataclass(frozen=True)
class ChatDeps:
    """대화 턴 실행에 필요한 의존성. `create_app`이 만들고 체크포인터는 lifespan이 채운다."""

    runtime: AppRuntime
    db_path: Path
    model: BaseChatModel
    patient_data: PatientDataPort
    guideline_search: GuidelineSearch
    busy: BusyThreads
    checkpointer: CheckpointerSlot
    turn_timeout_s: float
