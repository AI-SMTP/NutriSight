/**
 * 대화 질문(`POST /api/threads/{id}/messages`) 응답 스트림의 이벤트 6종과 읽기 함수.
 *
 * - 정본: 백엔드 `backend/app/recommender/agent/events.py`의 이벤트 생성자. 응답 스트림 이벤트는 OpenAPI에 없어
 *   이름·데이터 타입을 이 파일에만 손으로 둔다.
 * - 본문은 `TextDecoderStream`으로 문자열로 바꾸고 `eventsource-parser`에 넣는다. 청크 경계·CRLF·주석(ping)·
 *   여러 `data:` 줄은 파서가 처리한다.
 * - 이름을 모르거나 데이터 모양이 틀린 이벤트는 경고 없이 버린다. 첫 종료 이벤트(`done`·`error`)가 결과이고,
 *   그 뒤 이벤트는 읽지 않는다.
 */
import { createParser } from "eventsource-parser";

/** `token`: 답변 글자 조각 */
export interface TokenEvent {
  text: string;
}

/** `tool_start`: 도구 실행 시작 */
export interface ToolStartEvent {
  tool: string;
  call_id: string;
}

/** `tool_end`: 도구 실행 끝. `ok`가 거짓이면 실패다 */
export interface ToolEndEvent {
  tool: string;
  call_id: string;
  ok: boolean;
  summary: string;
}

/** `card_updated`: 대화로 추천 카드를 고친 커밋 뒤 */
export interface CardUpdatedEvent {
  recommendation_id: string;
}

/** `done`: 턴이 정상으로 끝남 */
export interface DoneEvent {
  thread_id: string;
}

/** `error`: 턴이 실패로 끝남. `message`는 코드별 고정 문장이다 */
export interface ErrorEvent {
  code: string;
  message: string;
}

/** 이벤트 이름 6종의 데이터 타입 (백엔드 `EventName` 순서) */
export type ChatEventDataMap = {
  token: TokenEvent;
  tool_start: ToolStartEvent;
  tool_end: ToolEndEvent;
  card_updated: CardUpdatedEvent;
  done: DoneEvent;
  error: ErrorEvent;
};

export type ChatEventName = keyof ChatEventDataMap;

/** 이름으로 구분되는 이벤트 유니온 */
export type ChatEvent = {
  [N in ChatEventName]: { name: N; data: ChatEventDataMap[N] };
}[ChatEventName];

/** 스트림 읽기 결과. `dropped`는 종료 이벤트 없이 본문이 끝났거나 읽는 중 오류가 난 경우다 */
export type ChatStreamResult =
  { end: "done" } | { end: "error"; code: string; message: string } | { end: "dropped" };

type FieldKind = "string" | "boolean";

/** 이벤트마다 필드 이름 → 타입. 이 필드만 꺼내 새 객체로 만든다 */
const EVENT_FIELDS: { [N in ChatEventName]: { [K in keyof ChatEventDataMap[N]]: FieldKind } } = {
  token: { text: "string" },
  tool_start: { tool: "string", call_id: "string" },
  tool_end: { tool: "string", call_id: "string", ok: "boolean", summary: "string" },
  card_updated: { recommendation_id: "string" },
  done: { thread_id: "string" },
  error: { code: "string", message: "string" },
};

function isChatEventName(name: string): name is ChatEventName {
  return Object.hasOwn(EVENT_FIELDS, name);
}

/**
 * 이벤트 이름과 `data` 문자열을 이벤트 값으로 바꾼다. 이름을 모르거나, JSON 오류이거나, 객체가 아니거나,
 * 필드 타입이 틀리면 `null`을 돌려준다.
 */
export function parseChatEvent(name: string, data: string): ChatEvent | null {
  if (!isChatEventName(name)) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const [field, kind] of Object.entries(EVENT_FIELDS[name])) {
    if (typeof record[field] !== kind) return null;
    picked[field] = record[field];
  }
  // 필드 모양은 위에서 `EVENT_FIELDS[name]`으로 확인했다. 이름과 데이터의 짝은 타입 검사기가 따라가지 못해 단언한다.
  return { name, data: picked } as unknown as ChatEvent;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "name" in error && error.name === "AbortError"
  );
}

/** 취소 신호의 이유가 `AbortError`면 그대로, 아니면 새 `AbortError`를 돌려준다 */
function abortErrorOf(signal: AbortSignal): unknown {
  return isAbortError(signal.reason)
    ? signal.reason
    : new DOMException("The operation was aborted.", "AbortError");
}

/**
 * 응답 본문을 끝까지(또는 첫 종료 이벤트까지) 읽어 이벤트를 `onEvent`로 넘기고 결과를 돌려준다.
 *
 * - 첫 종료 이벤트를 받으면 읽기를 멈추고 본문을 취소한다. 종료 이벤트는 `onEvent`로 넘기지 않는다.
 * - `signal`이 취소되면(또는 본문이 `AbortError`로 끝나면) `AbortError`를 던진다. 그 밖의 읽기 오류는 `dropped`다.
 */
export async function readChatStream(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<ChatStreamResult> {
  if (signal?.aborted) throw abortErrorOf(signal);

  let result: ChatStreamResult | null = null;
  const parser = createParser({
    onEvent(message) {
      if (result !== null) return;
      // 이름 없는 이벤트는 SSE 기본값 `message`이고 이 스트림은 쓰지 않으므로 버린다.
      const event = parseChatEvent(message.event ?? "", message.data);
      if (event === null) return;
      if (event.name === "done") {
        result = { end: "done" };
      } else if (event.name === "error") {
        result = { end: "error", ...event.data };
      } else {
        onEvent(event);
      }
    },
  });

  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  // 취소되면 대기 중인 읽기를 끝내도록 리더를 취소한다. 취소 판정은 읽기가 끝난 뒤 `signal.aborted`로 한다.
  const onAbort = (): void => {
    reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (result === null) {
      // 취소 오류는 그대로 올리고, 그 밖의 읽기 오류는 본문 끝(dropped)으로 본다.
      const chunk = await reader.read().catch((error: unknown) => {
        if (signal?.aborted || isAbortError(error)) throw error;
        return { done: true, value: undefined } as const;
      });
      if (signal?.aborted) break;
      if (chunk.done) break;
      parser.feed(chunk.value);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // 종료 이벤트·`onEvent` 예외·취소 어느 경로든 본문을 정리한다. 이미 닫힌 스트림이면 아무 일도 없다.
    await reader.cancel().catch(() => undefined);
  }

  // 같은 청크 안에서 취소 뒤 종료 이벤트가 와도 취소가 우선이다.
  if (signal?.aborted) throw abortErrorOf(signal);
  return result ?? { end: "dropped" };
}
