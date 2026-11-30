/**
 * 화면 ③ 대화 API 4개의 모의 핸들러와 턴 실행기. 브라우저 워커와 Vitest node 서버가 함께 쓴다(`handlers.ts`).
 *
 * - 정본: 대화 스펙 3.8 '상태와 핸들러'·'개발용 전역', D10. 상태 전이는 `chat.ts`의 순수 함수가 만들고,
 *   이 파일은 그 결과를 저장하고 응답 스트림으로 보낸다(`chat.ts` 모듈 주석의 핸들러 계약).
 * - 질문(`POST /api/threads/:id/messages`)은 `http.post` + `ReadableStream` 본문의 `text/event-stream` 응답이다.
 *   msw `sse()`는 GET `EventSource`용이라 쓰지 않는다. 응답을 연 직후 주석 한 줄(`: open`)을 먼저 보낸다.
 *   msw node 인터셉터는 첫 덩어리가 올 때까지 응답을 넘기지 않기 때문이다(`sseHandler.ts`와 같은 이유).
 *   파서는 주석을 버린다. 줄 끝은 백엔드 SSE 응답과 같은 CRLF다.
 * - 턴 실행기는 응답 스트림과 따로 돈다. 이벤트를 차례로 보내고 끝나면 기록(`finishMockTurn`)한다.
 *   스트림 `cancel()`·요청 중단은 구독만 끊고 턴은 끝까지 돈다(소비자가 끊겨도 기록됨).
 * - 이벤트 사이 간격은 `configureMockChat`의 `tokenDelayMs`(기본 20ms, 브라우저는 `VITE_MOCK_CHAT_TOKEN_MS`,
 *   Vitest는 0)다. 첫 이벤트는 바로 보내고, 0이면 기다림 없이 한 번에 이어 보낸다. 종료 이벤트는 마지막
 *   이벤트 바로 뒤에 기록과 함께 보낸다(기록을 먼저 써서 종료 뒤 조회가 `running = false`를 본다).
 * - 수정 분기의 카드 반영(제안): 계획과 같은 스냅샷(`startMockTurn` 결과)으로 `editByChat`을 부르고, 턴을
 *   시작할 때 그 결과를 `saveAndPublish`로 저장·발행한다. 그래서 `card_updated`를 보내기 전에 카드가 이미
 *   고쳐져 있다. 시간이 지난 뒤 오래된 스냅샷을 통째로 저장하면 그 사이 다른 변경(처리 단계 런타임 등)을
 *   덮으므로 시작 때 저장한다. 실제와 달리 `recommendation.updated`가 `draft_prescription`의 `tool_start`보다
 *   먼저 나갈 수 있다(모의 한계).
 * - 개발용 전역 표시(`failNextTurn`·`dropNextStream`)는 턴을 시작할 때 이 핸들러가 소비해 턴 내용(보낼 이벤트,
 *   종료 이벤트, 기록할 답변, 기록 지연)으로 바꾼다. 둘 다 있으면 실패가 먼저다. 실패 턴은 첫 토큰 뒤
 *   `error`로 끝나고 답변을 기록하지 않는다(질문만 남는다). 끊김 턴은 첫 토큰 뒤 스트림을 닫고,
 *   `DROPPED_TURN_FINISH_MS` 뒤 답변 전체를 기록한다. 보류 표시(`holdDroppedTurn`)가 함께 있으면 타이머 대신
 *   `chatHeldTurns.ts`에 마무리를 맡겨 `chat.releaseDroppedTurn()`까지 기록하지 않는다.
 * - `mockState.reset()`이 진행 중 턴의 타이머를 취소하고 연결된 스트림을 닫는다. reset 뒤 같은 스레드 ID가
 *   다시 쓰여도 이전 턴이 새 상태를 건드리지 않는다.
 */
import { http, HttpResponse, type HttpHandler } from "msw";

import type { ChatEvent } from "../api/chatEvents";
import {
  createMockThread,
  finishMockTurn,
  listMockThreads,
  planMockTurn,
  readThreadMessages,
  startMockTurn,
  threadPatientId,
  validateQuestion,
  type ChatFailure,
  type MockTurnPlan,
} from "./chat";
import { CHAT_ERROR_MESSAGES, DEFAULT_CHAT_TOKEN_MS, isChatErrorCode } from "./chatConfig";
import { holdTurnFinish } from "./chatHeldTurns";
import { editByChat } from "./clinicalOutcome";
import { detailResponse as detail } from "./errorHandlers";
import { readJson } from "./requestBody";
import { mockState } from "./state";
import type { MockState } from "./types";
import { saveAndPublish } from "./writeResult";

/** 끊김 턴이 스트림을 닫은 뒤 기록을 마칠 때까지(ms) */
export const DROPPED_TURN_FINISH_MS = 1500;

/** 응답을 열 때 먼저 보내는 주석 */
const OPEN_COMMENT = ": open\r\n\r\n";

// ── 설정 ──────────────────────────────────────────────────────────────────

interface MockChatOptions {
  /** 이벤트 사이 간격(ms). 0이면 기다리지 않는다 */
  readonly tokenDelayMs: number;
}

let tokenDelayMs = DEFAULT_CHAT_TOKEN_MS;

/** 대화 모의 설정을 바꾼다. 이미 시작한 턴은 시작 때의 간격을 그대로 쓴다 */
export function configureMockChat(options: MockChatOptions): void {
  tokenDelayMs = options.tokenDelayMs;
}

/** 지금 설정된 이벤트 사이 간격(ms) */
export function mockChatTokenDelayMs(): number {
  return tokenDelayMs;
}

// ── 응답 스트림 ───────────────────────────────────────────────────────────

/** 턴 실행기가 이벤트를 보내는 곳. 끊긴 뒤의 호출은 아무 일도 하지 않는다 */
export interface EventSink {
  send(event: ChatEvent): void;
  /** 본문을 닫는다(종료 이벤트 뒤 또는 끊김 시나리오) */
  close(): void;
  /** 닫지 않고 구독만 끊는다(소비자가 끊었을 때) */
  detach(): void;
}

/** 이벤트 하나의 SSE 프레임 */
export function frameOf(event: ChatEvent): string {
  return `event: ${event.name}\r\ndata: ${JSON.stringify(event.data)}\r\n\r\n`;
}

/** 주석 한 줄을 먼저 넣은 SSE 본문과 그 본문에 쓰는 곳을 만든다 */
export function openEventStream(): {
  readonly body: ReadableStream<Uint8Array>;
  readonly sink: EventSink;
} {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      c.enqueue(encoder.encode(OPEN_COMMENT));
    },
    // 소비자가 본문을 취소하면 구독만 끊는다. 턴은 계속 돈다.
    cancel() {
      controller = null;
    },
  });
  // 요청 중단으로 스트림이 오류 상태가 되면 `enqueue`·`close`가 TypeError를 던진다. 그때는 구독을 끊는다.
  const withController = (
    action: (c: ReadableStreamDefaultController<Uint8Array>) => void,
  ): void => {
    if (controller === null) return;
    try {
      action(controller);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      controller = null;
    }
  };
  const sink: EventSink = {
    send: (event) => withController((c) => c.enqueue(encoder.encode(frameOf(event)))),
    close: () => {
      withController((c) => c.close());
      controller = null;
    },
    detach: () => {
      controller = null;
    },
  };
  return { body, sink };
}

// ── 턴 실행기 ─────────────────────────────────────────────────────────────

/** 시작한 턴 하나의 실행 내용. 개발용 전역 시나리오도 이 값으로 표현한다 */
interface TurnScript {
  readonly threadId: string;
  /** 보낼 이벤트 차례(종료 이벤트 제외). 시나리오 턴은 첫 토큰까지다 */
  readonly events: readonly ChatEvent[];
  /** 기록 뒤 보낼 종료 이벤트. 없으면(끊김) 보내지 않는다 */
  readonly terminal: ChatEvent | null;
  /** 기록할 답변. 없으면(실패) 질문만 남는다 */
  readonly recorded: string | null;
  /** 마지막 이벤트 뒤 기록까지 기다릴 시간(ms). 0보다 크면 그동안 스트림을 닫아 둔다 */
  readonly finishDelayMs: number;
  /** 참이면 스트림을 닫고 기록을 `chat.releaseDroppedTurn()`까지 미룬다(`finishDelayMs` 대신) */
  readonly holdFinish: boolean;
  /** 이벤트 사이 간격(ms) */
  readonly delayMs: number;
}

/** reset 때 부를 진행 중 턴의 취소 함수 */
const activeTurns = new Set<() => void>();

mockState.onReset(() => {
  const cancels = [...activeTurns];
  activeTurns.clear();
  for (const cancel of cancels) cancel();
});

function errorEvent(code: string): ChatEvent {
  // 개발 전역이 모르는 코드를 막는다. 여기의 대체 문장은 그 검사를 거치지 않은 값에 대한 방어다.
  const message = isChatErrorCode(code)
    ? CHAT_ERROR_MESSAGES[code]!
    : CHAT_ERROR_MESSAGES.internal_error!;
  return { name: "error", data: { code, message } };
}

/** 첫 토큰까지의 이벤트. 토큰이 없으면 전부다 */
function untilFirstToken(events: readonly ChatEvent[]): readonly ChatEvent[] {
  const index = events.findIndex((event) => event.name === "token");
  return index === -1 ? events : events.slice(0, index + 1);
}

/** 계획과 시나리오 표시를 턴 내용으로 바꾼다. 실패가 끊김보다 먼저다 */
function scriptOf(
  threadId: string,
  plan: MockTurnPlan,
  failCode: string | null,
  drop: boolean,
  hold: boolean,
): TurnScript {
  const base = { threadId, delayMs: tokenDelayMs, holdFinish: false };
  if (failCode !== null) {
    const events = untilFirstToken(plan.events);
    return { ...base, events, terminal: errorEvent(failCode), recorded: null, finishDelayMs: 0 };
  }
  if (drop) {
    const events = untilFirstToken(plan.events);
    return {
      ...base,
      events,
      terminal: null,
      recorded: plan.answer,
      finishDelayMs: DROPPED_TURN_FINISH_MS,
      holdFinish: hold,
    };
  }
  const done: ChatEvent = { name: "done", data: { thread_id: threadId } };
  return { ...base, events: plan.events, terminal: done, recorded: plan.answer, finishDelayMs: 0 };
}

/**
 * 턴을 끝까지 돌린다. 첫 이벤트는 바로 보내고 그 뒤는 `delayMs` 간격이다. 마지막 이벤트 뒤(이벤트가 없으면
 * 바로) 기록하고 종료 이벤트를 보낸다. 요청 중단 구독은 턴이 끝나면 함께 해제한다.
 */
function runTurn(script: TurnScript, sink: EventSink, requestSignal: AbortSignal): void {
  const { threadId, events, terminal, recorded, finishDelayMs, delayMs, holdFinish } = script;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unhold: () => void = () => undefined;
  const listening = new AbortController();
  if (requestSignal.aborted) {
    sink.detach();
  } else {
    requestSignal.addEventListener("abort", () => sink.detach(), {
      once: true,
      signal: listening.signal,
    });
  }

  const cancel = (): void => {
    clearTimeout(timer);
    unhold();
    listening.abort();
    sink.close();
  };

  const finish = (): void => {
    activeTurns.delete(cancel);
    listening.abort();
    mockState.update((state) => finishMockTurn(state, threadId, recorded));
    if (terminal !== null) sink.send(terminal);
    sink.close();
  };

  const end = (): void => {
    if (holdFinish) {
      sink.close();
      unhold = holdTurnFinish(finish);
      return;
    }
    if (finishDelayMs <= 0) {
      finish();
      return;
    }
    sink.close();
    timer = setTimeout(finish, finishDelayMs);
  };

  const step = (index: number): void => {
    if (index >= events.length) {
      end();
      return;
    }
    sink.send(events[index]!);
    const next = index + 1;
    if (next < events.length && delayMs > 0) {
      timer = setTimeout(() => step(next), delayMs);
    } else {
      step(next);
    }
  };

  activeTurns.add(cancel);
  step(0);
}

/**
 * 검증을 통과한 질문의 턴을 시작한다: 개발용 전역 표시를 소비하고, 턴 시작 상태로 계획과 `editByChat`을
 * 부른 뒤 결과를 한 번 저장·발행한다(`chat.ts` 핸들러 계약 1·2).
 */
function beginTurn(threadId: string, question: string): TurnScript {
  const current = mockState.get();
  const { failNextTurn, dropNextStream, holdDroppedTurn } = current.chat;
  const consumed: MockState = {
    ...current,
    chat: { ...current.chat, failNextTurn: null, dropNextStream: false, holdDroppedTurn: false },
  };
  const started = startMockTurn(consumed, threadId, question);
  const plan = planMockTurn(started, threadId, question);
  const edited = plan.events.some((event) => event.name === "card_updated")
    ? editByChat(started, threadPatientId(started, threadId), threadId)
    : undefined;
  // 계획과 `editByChat`은 같은 판정(`chatEditableCard`)을 쓰므로 여기서 실패하면 결함이다.
  if (edited === null || (edited !== undefined && !edited.ok)) {
    throw new Error(`대화 카드 수정 실패: ${threadId}`);
  }
  saveAndPublish(edited?.state ?? started, edited?.events ?? []);
  return scriptOf(threadId, plan, failNextTurn, dropNextStream, holdDroppedTurn);
}

// ── 핸들러 ────────────────────────────────────────────────────────────────

function failure(result: ChatFailure): Response {
  return detail(result.status, result.detail);
}

export const chatHandlers: HttpHandler[] = [
  http.get<{ id: string }>("/api/patients/:id/threads", ({ params }) => {
    const result = listMockThreads(mockState.get(), params.id);
    return result.ok ? HttpResponse.json(result.value) : failure(result);
  }),

  http.post<{ id: string }>("/api/patients/:id/threads", ({ params }) => {
    const result = createMockThread(mockState.get(), params.id);
    if (!result.ok) return failure(result);
    mockState.update(() => result.state);
    return HttpResponse.json(result.value, { status: 201 });
  }),

  http.get<{ id: string }>("/api/threads/:id/messages", ({ params }) => {
    const result = readThreadMessages(mockState.get(), params.id);
    return result.ok ? HttpResponse.json(result.value) : failure(result);
  }),

  http.post<{ id: string }>("/api/threads/:id/messages", async ({ params, request }) => {
    const body = await readJson(request);
    const checked = validateQuestion(mockState.get(), params.id, body);
    if (!checked.ok) return failure(checked);
    const script = beginTurn(params.id, checked.value);
    const { body: stream, sink } = openEventStream();
    runTurn(script, sink, request.signal);
    return new HttpResponse(stream, {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
    });
  }),
];
