"""대화 스레드 라우터 (대화 스펙 3.3: 스레드 목록·생성·지난 메시지).

목록·생성은 `def` 라우터다(FastAPI 스레드풀). 읽기는 요청 스레드에서 `read_db`로, 생성은
`write_db`(쓰기 실행기)로 실행하며 생성 시각은 쓰기 함수 안에서 시계를 읽어 정한다. 메시지 조회는
lifespan이 연 비동기 체크포인터를 읽으므로 `async def`이고, 스레드 존재 확인은 `read_db_async`로
스레드에 넘겨 이벤트 루프를 막지 않는다. 메시지는 체크포인트 순서대로 질문과 본문 있는 답변만
낸다(`visible_messages`). 체크포인트가 없으면 빈 대화다. 서비스 예외는 `http_errors`가 상태
코드로 바꾼다.
"""

from __future__ import annotations

from fastapi import APIRouter, Request, status
from langchain_core.runnables import RunnableConfig

from app.api.deps import chat_deps, deps, read_db, read_db_async, write_db
from app.api.schemas import MessageOut, ThreadMessagesOut, ThreadOut
from app.recommender.agent.history import checkpoint_messages, visible_messages
from app.services.threads import create_thread, get_thread, list_threads

router = APIRouter(prefix="/api", tags=["threads"])


@router.get("/patients/{patient_id}/threads")
def get_threads(request: Request, patient_id: str) -> list[ThreadOut]:
    """그 환자의 스레드, `created_at` 내림차순(같으면 ID 내림차순). 없는 환자 → 404."""
    rows = read_db(request, lambda conn: list_threads(conn, patient_id))
    return [ThreadOut.model_validate(row) for row in rows]


@router.post("/patients/{patient_id}/threads", status_code=status.HTTP_201_CREATED)
def post_thread(request: Request, patient_id: str) -> ThreadOut:
    """그 환자의 새 스레드를 제목 없이 만든다(본문 없음). 없는 환자 → 404."""
    clock = deps(request).runtime.clock
    row = write_db(request, lambda conn: create_thread(conn, patient_id, clock.now()))
    return ThreadOut.model_validate(row)


@router.get("/threads/{thread_id}/messages")
async def get_thread_messages(request: Request, thread_id: str) -> ThreadMessagesOut:
    """스레드의 지난 질문·답변과 실행 중 여부. 없는 스레드 → 404.

    `running`은 체크포인트를 읽기 전에 본다. 턴은 체크포인트를 쓴 뒤 예약을 풀므로
    `running=false`면 끝난 턴의 메시지가 모두 응답에 있다. 체크포인터가 열려 있지 않으면
    (lifespan 밖) `RuntimeError`로 500이다.
    """
    chat = chat_deps(request)
    thread = await read_db_async(request, lambda conn: get_thread(conn, thread_id))
    running = chat.busy.is_running(thread_id)
    config: RunnableConfig = {"configurable": {"thread_id": thread_id}}
    saved = await chat.checkpointer.get().aget_tuple(config)
    messages = visible_messages(checkpoint_messages(saved)) if saved is not None else []
    return ThreadMessagesOut(
        thread_id=thread.thread_id,
        patient_id=thread.patient_id,
        running=running,
        messages=[MessageOut.model_validate(message) for message in messages],
    )
