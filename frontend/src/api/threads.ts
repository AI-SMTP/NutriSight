/**
 * 화면 ③ 대화 패널의 스레드·메시지 API 호출.
 *
 * - 정본: 대화 스펙 3.2 'API 함수' 표. 필드 이름은 `docs/data-model.md`를 따른다.
 * - `patients.ts`와 같은 규칙을 따른다: `apiClient`를 공용 요청 도우미(`send`·`readBody`·`segment`·
 *   `CALL_OPTIONS`)로 부르고, 오류는 `ApiError.kind`로 분류한다. 질문 보내기(`postMessage`)만 409
 *   (`thread_busy`)·503(`shutting_down`) 본문 `detail`을 `ApiError.reason`으로 전달한다.
 * - 모든 함수는 `signal`을 요청과 본문 읽기에 넘긴다. 취소되면 `ApiError`로 바꾸지 않고 `AbortError`를
 *   그대로 올린다(구독 해제: 서버 실행은 멈추지 않는다).
 * - 요청·응답 타입은 생성 타입(`generated/schema.d.ts`)의 별칭이다. SSE 이벤트는 `chatEvents.ts`가 읽는다.
 */
import { readChatStream, type ChatEvent, type ChatStreamResult } from "./chatEvents";
import { apiClient } from "./client";
import type { components } from "./generated/schema";
import {
  CALL_OPTIONS,
  callOptions,
  readArrayBody,
  readBody,
  patientParams,
  segment,
  send,
  type ReadOptions,
} from "./provisional";

type Schemas = components["schemas"];

// ── 요청·응답 타입 (생성 타입 별칭) ──────────────────────────────────────

/** 대화 스레드 한 건. `title`은 첫 질문 전 `null`이다 */
export type Thread = Schemas["ThreadOut"];
/** `GET /api/threads/{id}/messages` 200. `running`은 그 스레드에 실행 중인 턴이 있는가다 */
export type ThreadMessages = Schemas["ThreadMessagesOut"];
/** 화면에 보이는 메시지 하나(질문 `user` 또는 답변 `assistant`) */
export type ThreadMessage = Schemas["MessageOut"];

/** `postMessage` 옵션. `onEvent`는 종료 이벤트(`done`·`error`)를 뺀 이벤트를 받는다 */
export interface PostMessageOptions extends ReadOptions {
  onEvent: (event: ChatEvent) => void;
}

// ── 계약 필드 ────────────────────────────────────────────────────────────

const THREAD_KEYS: readonly (keyof Thread & string)[] = [
  "thread_id",
  "patient_id",
  "title",
  "created_at",
];

const THREAD_MESSAGES_KEYS: readonly (keyof ThreadMessages & string)[] = [
  "thread_id",
  "patient_id",
  "running",
  "messages",
];

/** 질문 보내기 호출 옵션. 409 `thread_busy`·503 `shutting_down`을 `reason`으로 읽는다 */
const POST_MESSAGE_CALL_OPTIONS = callOptions({ 409: ["thread_busy"], 503: ["shutting_down"] });

function threadParams(threadId: string): { path: { thread_id: string } } {
  return { path: { thread_id: segment(threadId) } };
}

// ── 호출 함수 (대화 스펙 3.2) ────────────────────────────────────────────

/** `GET /api/patients/{id}/threads` — 그 환자의 스레드(서버 순서: 최근 생성 먼저). 404는 없는 환자 */
export async function listThreads(patientId: string, options: ReadOptions = {}): Promise<Thread[]> {
  const { signal } = options;
  const params = patientParams(patientId);
  const response = await send(
    () => apiClient.GET("/api/patients/{patient_id}/threads", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readArrayBody<Thread>(response, signal);
}

/** `POST /api/patients/{id}/threads` — 새 스레드(201). 404는 없는 환자 */
export async function createThread(patientId: string, options: ReadOptions = {}): Promise<Thread> {
  const { signal } = options;
  const params = patientParams(patientId);
  const response = await send(
    () => apiClient.POST("/api/patients/{patient_id}/threads", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readBody<Thread>(response, THREAD_KEYS, signal);
}

/** `GET /api/threads/{id}/messages` — 지난 질문·답변과 실행 중 여부. 404는 없는 스레드 */
export async function getThreadMessages(
  threadId: string,
  options: ReadOptions = {},
): Promise<ThreadMessages> {
  const { signal } = options;
  const params = threadParams(threadId);
  const response = await send(
    () => apiClient.GET("/api/threads/{thread_id}/messages", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readBody<ThreadMessages>(response, THREAD_MESSAGES_KEYS, signal, ["messages"]);
}

/**
 * `POST /api/threads/{id}/messages` — 질문을 보내고 응답 SSE를 읽는다.
 * 실패 응답은 스트림을 읽지 않고 `ApiError`로 던진다(409 `thread_busy`·503 `shutting_down`은 `reason`).
 * 2xx면 `readChatStream` 결과(`done`·`error`·`dropped`)를 돌려준다. 본문이 없으면 `dropped`다.
 */
export async function postMessage(
  threadId: string,
  text: string,
  options: PostMessageOptions,
): Promise<ChatStreamResult> {
  const { signal, onEvent } = options;
  const params = threadParams(threadId);
  const response = await send(
    () =>
      apiClient.POST("/api/threads/{thread_id}/messages", {
        params,
        body: { text },
        signal,
        ...POST_MESSAGE_CALL_OPTIONS,
      }),
    signal,
  );
  if (response.body === null) return { end: "dropped" };
  return readChatStream(response.body, onEvent, signal);
}
