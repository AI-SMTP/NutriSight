// 대화 패널 상태 훅(useChatPanel) 테스트 공용 도우미: 모의 스레드와 공용 상수, 요청 수 세기, 프레임 스케줄러, 훅 렌더,
// 붙잡는 질문 스트림·스레드 생성, 차례대로 응답하는 메시지 조회, 가짜 타이머 진행, 화면(ChatPanel) 렌더와 찾기.
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Profiler, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { ChatEvent } from "../api/chatEvents";
import type { ApiErrorKind } from "../api/provisional";
import type { Thread, ThreadMessage, ThreadMessages } from "../api/threads";
import {
  useChatPanel,
  type ChatPanel,
  type ChatPanelOptions,
  type FrameScheduler,
} from "../features/chat/useChatPanel";
import { frameOf, openEventStream } from "../mocks/chatHandlers";
import { errorResponse } from "../mocks/errorHandlers";
import { server } from "../mocks/server";
import { mockState } from "../mocks/state";
import { ChatPanel as ChatPanelScreen } from "../features/chat/ChatPanel";
import { CHAT_NOTICES } from "../features/chat/messages";
import { assistantMessage, userMessage } from "./chat";
import { deferred, type Deferred } from "./deferred";

/** 테스트 기본 환자(모의 픽스처에 있는 환자) */
export const PATIENT = "NS10";
/** 두 번째 환자(환자 전환 테스트) */
export const OTHER_PATIENT = "NS09";

export const A = "thr_a";
export const B = "thr_b";
export const A_RECORD: readonly ThreadMessage[] = [userMessage("q1"), assistantMessage("a1")];
export const B_RECORD: readonly ThreadMessage[] = [userMessage("b1"), assistantMessage("b2")];
export const MESSAGES_A = `GET /api/threads/${A}/messages`;
export const LIST = `GET /api/patients/${PATIENT}/threads`;
/** 질문 POST 요청(기록의 접두사) */
export const POST_QUESTION = "POST /api/threads/";

// 폴링 테스트가 켠 가짜 타이머를 사례마다 되돌린다
afterEach(() => {
  vi.useRealTimers();
});

// ── 모의 스레드 준비 ──────────────────────────────────────────────────────

export interface SeedThread {
  readonly id: string;
  readonly title?: string | null;
  readonly messages?: readonly ThreadMessage[];
  readonly running?: boolean;
  readonly patientId?: string;
}

/**
 * 모의 상태에 스레드를 넣는다. 앞에 둔 스레드일수록 최근에 만든 것이다(목록 첫 항목). 시각은 시연일
 * 전날이라 테스트 중 새로 만든 스레드가 목록 맨 앞에 온다.
 */
export function seedThreads(threads: readonly SeedThread[]): void {
  const count = threads.length;
  const made: Thread[] = threads.map((t, index) => ({
    thread_id: t.id,
    patient_id: t.patientId ?? PATIENT,
    title: t.title ?? null,
    created_at: `2026-11-20T09:00:${String(count - index).padStart(2, "0")}.000000`,
  }));
  mockState.update((s) => ({
    ...s,
    chat: {
      ...s.chat,
      threads: [...s.chat.threads, ...made],
      messages: {
        ...s.chat.messages,
        ...Object.fromEntries(threads.filter((t) => t.messages).map((t) => [t.id, t.messages!])),
      },
      running: [...s.chat.running, ...threads.filter((t) => t.running).map((t) => t.id)],
    },
  }));
}

// ── 요청 기록 ─────────────────────────────────────────────────────────────

/** 기록에서 `prefix`로 시작하는 요청 수(`"POST"`·`"POST /api/threads/"`·요청 하나 전체) */
export function countOf(requests: readonly string[], prefix: string): number {
  return requests.filter((r) => r.startsWith(prefix)).length;
}

// ── 프레임 스케줄러 ───────────────────────────────────────────────────────

/** 테스트 기본 스케줄러: 마이크로태스크로 곧바로 반영한다(가짜 타이머가 건드리지 않는다) */
const microtaskFrames: FrameScheduler = (callback) => {
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) callback();
  });
  return () => {
    cancelled = true;
  };
};

/** 테스트가 직접 돌리는 프레임 스케줄러 */
export function manualFrames(): {
  readonly schedule: FrameScheduler;
  pending: () => number;
  run: () => void;
} {
  let queue: (() => void)[] = [];
  const schedule: FrameScheduler = (callback) => {
    queue = [...queue, callback];
    return () => {
      queue = queue.filter((c) => c !== callback);
    };
  };
  const run = () => {
    const current = queue;
    queue = [];
    current.forEach((callback) => callback());
  };
  return { schedule, pending: () => queue.length, run };
}

// ── 훅 렌더 ───────────────────────────────────────────────────────────────

export type Panel = () => ChatPanel;

/** 입력칸에 쓰고 보낸다 */
export function typeAndSend(panel: Panel, text: string): void {
  act(() => panel().setComposer(text));
  act(() => panel().send());
}

/** 훅을 그린다. 렌더(커밋) 횟수는 `commits()`로 센다 */
export function renderChatPanel(options: Partial<ChatPanelOptions> = {}) {
  const onCardUpdated = vi.fn();
  let commitCount = 0;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Profiler
      id="chat"
      onRender={() => {
        commitCount += 1;
      }}
    >
      {children}
    </Profiler>
  );
  const initialProps: ChatPanelOptions = {
    patientId: PATIENT,
    onCardUpdated,
    scheduleFrame: microtaskFrames,
    ...options,
  };
  const view = renderHook((props: ChatPanelOptions) => useChatPanel(props), {
    initialProps,
    wrapper,
  });
  return {
    ...view,
    onCardUpdated,
    commits: () => commitCount,
    panel: () => view.result.current,
    props: initialProps,
  };
}

/**
 * 훅을 그린 패널을 부모 아래에 두고, 환자 전환·숨김(언마운트)을 `act` 밖에서 일으킨다. 실제 화면처럼 커밋과 수동
 * 이펙트 사이에 마이크로태스크가 돌 수 있게 하려는 것이다(`act` 안에서는 수동 이펙트까지 한 번에 비운다).
 * `onCommit`은 전환·숨김을 커밋하는 layout 단계에서 불린다(패널의 layout 정리 뒤, 수동 이펙트 전).
 */
export function renderPanelHost(onCommit: () => void) {
  const latest: { panel: ChatPanel | null } = { panel: null };
  const controls: { set: ((host: HostState) => void) | null; committed: number } = {
    set: null,
    committed: 0,
  };
  interface HostState {
    readonly patientId: string;
    readonly shown: boolean;
  }
  function PanelChild({ patientId }: { readonly patientId: string }) {
    const panel = useChatPanel({
      patientId,
      onCardUpdated: () => {},
      scheduleFrame: microtaskFrames,
    });
    useLayoutEffect(() => {
      latest.panel = panel;
    });
    return null;
  }
  function Host() {
    const [host, setHost] = useState<HostState>({ patientId: PATIENT, shown: true });
    const first = useRef(true);
    useLayoutEffect(() => {
      controls.set = setHost;
    }, []);
    useLayoutEffect(() => {
      if (first.current) {
        first.current = false;
        return;
      }
      controls.committed += 1;
      onCommit();
    }, [host]);
    return host.shown ? <PanelChild patientId={host.patientId} /> : null;
  }
  render(<Host />);
  /** `act` 밖에서 상태를 바꾼다. 테스트가 끝나면 act 환경 표시를 되돌린다 */
  const outsideAct = (host: HostState) => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    onTestFinished(() => {
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    });
    controls.set!(host);
  };
  return {
    panel: (): ChatPanel => latest.panel!,
    /** 전환·숨김을 커밋한 횟수 */
    committed: () => controls.committed,
    switchPatient: (patientId: string) => outsideAct({ patientId, shown: true }),
    hide: () => outsideAct({ patientId: PATIENT, shown: false }),
  };
}

// ── 질문 스트림 붙잡기 ────────────────────────────────────────────────────

export interface HeldStream {
  readonly threadId: string;
  readonly text: string;
  readonly signal: AbortSignal;
  /** 이벤트 여러 개를 한 덩어리로 보낸다 */
  push: (...events: ChatEvent[]) => void;
  /** 본문을 닫는다(종료 이벤트 없이 닫으면 `dropped`) */
  close: () => void;
}

/** 다음 질문 POST 한 건을 200 SSE 응답으로 열어 두고, 테스트가 이벤트를 보낸다 */
export function holdChatStream(): Promise<HeldStream> {
  const opened = deferred<HeldStream>();
  server.use(
    http.post<{ id: string }>(
      "/api/threads/:id/messages",
      async ({ request, params }) => {
        const { text } = (await request.json()) as { text: string };
        const { body, sink } = openEventStream();
        opened.resolve({
          threadId: params.id,
          text,
          signal: request.signal,
          push: (...events) => events.forEach((event) => sink.send(event)),
          close: () => sink.close(),
        });
        return new HttpResponse(body, { headers: { "Content-Type": "text/event-stream" } });
      },
      { once: true },
    ),
  );
  return opened.promise;
}

/** 다음 질문 POST 한 건을 `response`로 끝낸다(오류 응답·연결 오류 등) */
export function failNextQuestion(response: () => Response): void {
  server.use(http.post("/api/threads/:id/messages", () => response(), { once: true }));
}

/** 다음 질문 POST 한 건을 진행 이벤트 뒤 `error` 종료 이벤트로 끝내고 기록하지 않는다 */
export function errorNextQuestion(events: readonly ChatEvent[], message = "오류 문장"): void {
  const body = [...events, { name: "error", data: { code: "timeout", message } } as ChatEvent]
    .map(frameOf)
    .join("");
  server.use(
    http.post(
      "/api/threads/:id/messages",
      () => new HttpResponse(body, { headers: { "Content-Type": "text/event-stream" } }),
      { once: true },
    ),
  );
}

// ── 스레드 생성 붙잡기 ────────────────────────────────────────────────────

export interface HeldCreate {
  readonly signal: AbortSignal;
  /** 기본 핸들러로 넘겨 201로 끝낸다 */
  release: () => void;
}

/** 다음 스레드 생성 POST 한 건을 붙잡는다 */
export function holdCreate(): Promise<HeldCreate> {
  const arrived = deferred<HeldCreate>();
  server.use(
    http.post(
      "/api/patients/:id/threads",
      async ({ request }) => {
        const gate = deferred<void>();
        // 클라이언트가 취소하면 붙잡은 핸들러도 풀어 테스트 뒤에 남지 않게 한다
        request.signal.addEventListener("abort", () => gate.resolve(), { once: true });
        arrived.resolve({ signal: request.signal, release: () => gate.resolve() });
        await gate.promise;
        return undefined;
      },
      { once: true },
    ),
  );
  return arrived.promise;
}

/**
 * 다음 스레드 생성 POST의 응답(201)을 테스트가 직접 넘긴다. 모의 서버를 거치지 않으므로 `respond()` 뒤
 * 마이크로태스크만으로 클라이언트에 닿는다(같은 틱에 도착한 응답). 다른 요청은 그대로 모의 서버로 간다.
 * `fetched`는 클라이언트가 `fetch`를 부른 순서의 기록이다(곧바로 취소돼 모의 서버에 닿지 않은 요청도 남는다).
 */
export function holdCreateResponse(): {
  arrived: Promise<void>;
  respond: () => void;
  fetched: readonly string[];
} {
  const original = globalThis.fetch;
  const arrived = deferred<void>();
  const gate = deferred<Response>();
  const fetched: string[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    fetched.push(`${request.method} ${path}`);
    if (request.method !== "POST" || !/^\/api\/patients\/[^/]+\/threads$/.test(path)) {
      return original(input, init);
    }
    arrived.resolve();
    return gate.promise;
  });
  onTestFinished(() => spy.mockRestore());
  const thread: Thread = {
    thread_id: "thr_same_tick",
    patient_id: PATIENT,
    title: null,
    created_at: "2026-11-21T09:00:00.000000",
  };
  return {
    arrived: arrived.promise,
    respond: () => gate.resolve(HttpResponse.json(thread, { status: 201 })),
    fetched,
  };
}

// ── 메시지 조회 차례 응답 ─────────────────────────────────────────────────

/** 메시지 조회 하나의 응답. `undefined`면 기본 핸들러(그 시점의 모의 상태)로 넘긴다 */
export type MessagesStep = () => Response | undefined | Promise<Response | undefined>;

export const PASS: MessagesStep = () => undefined;

export function reply(body: ThreadMessages): MessagesStep {
  return () => HttpResponse.json(body);
}

export function failWith(kind: ApiErrorKind): MessagesStep {
  return () => errorResponse(kind);
}

/** 테스트가 정한 때에 `step`으로 응답한다 */
export function gated(gate: Deferred<MessagesStep>): MessagesStep {
  return async () => (await gate.promise)();
}

/**
 * 이후 `threadId`의 메시지 조회를 `steps` 차례대로 응답한다. 다 쓰면 `rest`(기본: 기본 핸들러)로 응답한다.
 * `count()`는 지금까지 받은 조회 수다.
 */
export function queueMessages(
  threadId: string,
  steps: readonly MessagesStep[],
  rest: MessagesStep = PASS,
): { count: () => number } {
  let received = 0;
  server.use(
    http.get<{ id: string }>("/api/threads/:id/messages", ({ params }) => {
      if (params.id !== threadId) return undefined;
      const step = steps[received] ?? rest;
      received += 1;
      return step();
    }),
  );
  return { count: () => received };
}

/** 404 처리 뒤 목록을 다시 읽고 B(404가 아닌 첫 스레드)를 골랐는지 확인한다 */
export async function expectReselectedB(panel: Panel, requests: readonly string[]): Promise<void> {
  await until(() => panel().selectedThreadId === B);
  expect(panel().notice).toBe(CHAT_NOTICES.threadNotFound);
  expect(countOf(requests, LIST)).toBe(2);
}

// ── 시간 진행 ─────────────────────────────────────────────────────────────

/**
 * 폴링용 가짜 타이머. `setImmediate`는 실제로 둔다: 모의 요청 처리가 `setImmediate`를 거치는데, 가짜 시계의 진행
 * 중(`advance`)에 예약된 0ms 작업은 1ms 뒤로 밀려 시계를 더 진행하지 않으면 요청이 나가지 않기 때문이다.
 */
export function installPollingTimers(): void {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}

/** 가짜 시계를 `ms`만큼 진행한다(그 사이 응답·렌더를 반영한다) */
export async function advance(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** 조건이 맞을 때까지 시계를 진행하지 않고 대기 중인 응답·렌더를 반영한다(가짜 타이머용) */
async function settleUntil(check: () => boolean, limit = 200): Promise<void> {
  for (let i = 0; i < limit; i += 1) {
    if (check()) return;
    await act(() => vi.advanceTimersByTimeAsync(0));
  }
  if (!check()) throw new Error("응답·렌더를 반영해도 조건이 맞지 않는다");
}

/**
 * 조건이 맞을 때까지 기다린다. 가짜 타이머면 시계를 진행하지 않고(`settleUntil`), 아니면 `waitFor`로 기다린다.
 * 실패하면 마지막 조건 검사의 오류를 그대로 던진다.
 */
export async function until(check: () => boolean): Promise<void> {
  if (vi.isFakeTimers()) {
    await settleUntil(check);
    return;
  }
  await waitFor(
    () => {
      if (!check()) throw new Error("조건이 아직 맞지 않는다");
    },
    { interval: 5 },
  );
}

// ── 화면(ChatPanel) ───────────────────────────────────────────────────────

/** 대화 패널 화면을 그린다(기본 환자, 기본 프레임 스케줄러) */
export function renderPanelScreen() {
  const onCardUpdated = vi.fn();
  render(<ChatPanelScreen patientId={PATIENT} onCardUpdated={onCardUpdated} />);
  return { onCardUpdated };
}

/** A(기록 `A_RECORD`)만 둔 패널을 그리고 그 기록이 보일 때까지 기다린다 */
export async function openThreadA() {
  seedThreads([{ id: A, messages: A_RECORD }]);
  const view = renderPanelScreen();
  await screen.findByText("a1");
  return view;
}

export function questionInput(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "질문" });
}

export function sendButton(): HTMLElement {
  return screen.getByRole("button", { name: "보내기" });
}

export function statusRegion(): HTMLElement {
  return screen.getByRole("status");
}

/** 글자를 담은 말풍선 요소 */
export function bubble(text: string): HTMLElement {
  const element = screen.getByText(text).closest<HTMLElement>("[data-role]");
  if (element === null) throw new Error(`"${text}" 말풍선이 없다`);
  return element;
}

/** 도구 이름을 담은 도구 줄 요소 */
export function toolLine(label: string): HTMLElement {
  const element = screen.getByText(label).closest<HTMLElement>("[data-tool-status]");
  if (element === null) throw new Error(`"${label}" 도구 줄이 없다`);
  return element;
}

/** 목록 안 말풍선의 [역할, 글자] 쌍(문서 순서) */
export function bubblePairs(): [string | undefined, string | null][] {
  return [...screen.getByRole("log").querySelectorAll<HTMLElement>("[data-role]")].map((el) => [
    el.dataset.role,
    el.textContent,
  ]);
}

/** `first`가 문서 순서에서 `second`보다 앞에 있다 */
export function expectBefore(first: Node, second: Node): void {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}
