// 대화 모의 핸들러(chatHandlers.ts) 테스트. 공용 서버의 기본 핸들러를 `fetch`로 부르고, 질문 응답 본문은
// `readChatStream`으로 읽는다. 토큰 간격은 공용 설정이 0으로 두며, 시간이 필요한 사례만 간격을 주고
// 가짜 타이머로 진행한다. 모의 상태는 공용 설정의 afterEach에서 픽스처 초기값으로 되돌아간다.
import { readChatStream, type ChatEvent, type ChatStreamResult } from "../api/chatEvents";
import type { SystemEvent } from "../api/systemEvents";
import type { Thread, ThreadMessages } from "../api/threads";
import { cardOf, NS10_CARD } from "../test/clinicalApi";
import { configureMockChat } from "./chatHandlers";
import { createMockControls } from "./devGlobal";
import { eventBus } from "./eventBus";
import { mockState } from "./state";

/** 백엔드 `ERROR_MESSAGES[ErrorCode.TIMEOUT]` */
const TIMEOUT_MESSAGE = "응답 시간이 초과되었습니다. 다시 질문해 주세요.";

function url(path: string): string {
  return `${location.origin}${path}`;
}

async function newThread(patientId = "NS10"): Promise<Thread> {
  const response = await fetch(url(`/api/patients/${patientId}/threads`), { method: "POST" });
  expect(response.status).toBe(201);
  return (await response.json()) as Thread;
}

async function messagesOf(threadId: string): Promise<ThreadMessages> {
  const response = await fetch(url(`/api/threads/${threadId}/messages`));
  expect(response.status).toBe(200);
  return (await response.json()) as ThreadMessages;
}

function ask(threadId: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(url(`/api/threads/${threadId}/messages`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

interface Turn {
  readonly events: ChatEvent[];
  readonly reading: Promise<ChatStreamResult>;
}

/** 질문을 보내고 본문 읽기를 시작한다. 이벤트는 받는 대로 `events`에 쌓인다 */
async function startTurn(threadId: string, text: string): Promise<Turn> {
  const response = await ask(threadId, { text });
  expect(response.status).toBe(200);
  const events: ChatEvent[] = [];
  const reading = readChatStream(response.body!, (event) => events.push(event));
  return { events, reading };
}

async function askAll(threadId: string, text: string) {
  const { events, reading } = await startTurn(threadId, text);
  return { events, result: await reading };
}

function toolsOf(events: readonly ChatEvent[]): string[] {
  return events.flatMap((e) => (e.name === "tool_start" ? [e.data.tool] : []));
}

function tokensOf(events: readonly ChatEvent[]): string[] {
  return events.flatMap((e) => (e.name === "token" ? [e.data.text] : []));
}

/** 조건이 맞을 때까지 가짜 시계를 다음 타이머까지 한 번씩 진행한다(시계가 조건 시점을 넘지 않는다) */
async function stepTimersUntil(done: () => boolean, limit = 100): Promise<void> {
  for (let steps = 0; !done(); steps += 1) {
    if (steps >= limit) throw new Error("타이머를 진행해도 조건이 맞지 않는다");
    await vi.advanceTimersToNextTimerAsync();
  }
}

let systemEvents: SystemEvent[] = [];
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  systemEvents = [];
  unsubscribe = eventBus.subscribeSystem((event) => {
    systemEvents = [...systemEvents, event];
  });
});

afterEach(() => unsubscribe());

describe("스레드 핸들러", () => {
  it("POST는 201로 제목 없는 스레드를 만들고 GET 목록이 최근 생성 먼저 돌려준다", async () => {
    const first = await newThread("NS10");
    const second = await newThread("NS10");

    const response = await fetch(url("/api/patients/NS10/threads"));

    expect(first.title).toBeNull();
    expect(((await response.json()) as Thread[]).map((t) => t.thread_id)).toEqual([
      second.thread_id,
      first.thread_id,
    ]);
  });

  it("없는 환자의 목록·생성과 없는 스레드의 메시지 조회는 404다", async () => {
    const list = await fetch(url("/api/patients/NS99/threads"));
    const create = await fetch(url("/api/patients/NS99/threads"), { method: "POST" });
    const messages = await fetch(url("/api/threads/thr_missing/messages"));

    expect([list.status, create.status, messages.status]).toEqual([404, 404, 404]);
    expect(mockState.get().chat.threads).toEqual([]);
  });
});

describe("질문 판정 순서", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["본문 위반은 없는 스레드보다 먼저 422다", "   ", 422],
    ["본문이 맞으면 없는 스레드는 404다", "안녕", 404],
  ])("%s", async (_, text, status) => {
    const response = await ask("thr_missing", { text });

    expect(response.status).toBe(status);
  });

  it("실행 중인 스레드에 두 번째 질문을 보내면 409 thread_busy다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    configureMockChat({ tokenDelayMs: 20 });
    const { thread_id } = await newThread();
    await startTurn(thread_id, "상태 어때");

    const second = await ask(thread_id, { text: "다시" });

    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ detail: "thread_busy" });
    // 진행 중 턴을 끝내 타이머가 실제 시계로 넘어가지 않게 한다
    await vi.advanceTimersByTimeAsync(5000);
  });

  it("통과하면 주석 한 줄로 연 text/event-stream 응답이고 이벤트는 백엔드와 같은 CRLF event·data 형식이다", async () => {
    const { thread_id } = await newThread();

    const response = await ask(thread_id, { text: "상태 어때" });
    const raw = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    expect(raw.startsWith(": open\r\n\r\n")).toBe(true);
    expect(raw).toContain('event: tool_start\r\ndata: {"tool":"get_intake_summary"');
    expect(raw.match(/event: done\r\n/g)).toHaveLength(1);
    expect(raw.endsWith(`event: done\r\ndata: ${JSON.stringify({ thread_id })}\r\n\r\n`)).toBe(
      true,
    );
  });
});

describe("모의 답변 분기", () => {
  it("수정 분기: 도구 두 개 → card_updated → 답변 토큰 → done, 카드가 고쳐지고 recommendation.updated가 card_updated 전에 발행된다", async () => {
    const { thread_id } = await newThread("NS10");
    let publishedBeforeCardUpdated = false;
    const response = await ask(thread_id, { text: "카드에 추가해 줘" });
    const events: ChatEvent[] = [];

    const result = await readChatStream(response.body!, (event) => {
      if (event.name === "card_updated") {
        publishedBeforeCardUpdated = systemEvents.some((e) => e.name === "recommendation.updated");
      }
      events.push(event);
    });

    expect(result).toEqual({ end: "done" });
    expect(toolsOf(events)).toEqual(["get_intake_summary", "draft_prescription"]);
    const cardIndex = events.findIndex((e) => e.name === "card_updated");
    expect(events[cardIndex - 1]).toMatchObject({
      name: "tool_end",
      data: { tool: "draft_prescription" },
    });
    expect(events[cardIndex]).toEqual({
      name: "card_updated",
      data: { recommendation_id: NS10_CARD },
    });
    expect(events.slice(cardIndex + 1).every((e) => e.name === "token")).toBe(true);
    expect(tokensOf(events).join("")).toMatch(/^\[모의 응답\] /);
    expect(publishedBeforeCardUpdated).toBe(true);
    const card = cardOf(mockState.get(), NS10_CARD);
    expect(card.items.at(-1)?.item_id).toBe("chat_followup");
    expect(card.last_modified_by).toBe("chat");
    expect(systemEvents).toEqual([
      {
        name: "recommendation.updated",
        data: {
          recommendation_id: NS10_CARD,
          patient_id: "NS10",
          modified_by: "chat",
          thread_id,
          at: card.updated_at,
        },
      },
    ]);
  });

  it("근거 분기: search_guidelines 뒤 문서 ID·절을 나열하는 답변으로 done", async () => {
    const { thread_id } = await newThread();

    const { events, result } = await askAll(thread_id, "근거가 뭐야");

    expect(result).toEqual({ end: "done" });
    expect(toolsOf(events)).toEqual(["search_guidelines"]);
    expect(tokensOf(events).join("")).toContain("espen_geriatrics R20");
    expect(systemEvents).toEqual([]);
  });

  it("그 밖 분기: get_intake_summary 뒤 경고 수준을 넣은 답변으로 done, 기록에 질문·답변이 남고 running = false", async () => {
    const { thread_id } = await newThread();

    const { events, result } = await askAll(thread_id, "  상태   어때  ");

    expect(result).toEqual({ end: "done" });
    expect(toolsOf(events)).toEqual(["get_intake_summary"]);
    const answer = tokensOf(events).join("");
    expect(answer).toContain("경고 수준은");
    await expect(messagesOf(thread_id)).resolves.toMatchObject({
      running: false,
      messages: [
        { role: "user", text: "상태   어때" },
        { role: "assistant", text: answer },
      ],
    });
  });
});

describe("시간이 걸리는 턴 (가짜 타이머)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    configureMockChat({ tokenDelayMs: 20 });
  });
  afterEach(() => vi.useRealTimers());

  it("실행 중에는 메시지 조회가 running = true다", async () => {
    const { thread_id } = await newThread();
    const turn = await startTurn(thread_id, "상태 어때");

    await expect(messagesOf(thread_id)).resolves.toMatchObject({ running: true });

    await vi.advanceTimersByTimeAsync(5000);
    await expect(turn.reading).resolves.toEqual({ end: "done" });
    await expect(messagesOf(thread_id)).resolves.toMatchObject({ running: false });
  });

  it("소비자가 첫 이벤트 뒤 끊어도 턴은 끝까지 돌아 질문·답변이 기록된다", async () => {
    const { thread_id } = await newThread();
    const controller = new AbortController();
    const response = await ask(thread_id, { text: "상태 어때" }, controller.signal);
    const events: ChatEvent[] = [];

    const reading = readChatStream(
      response.body!,
      (event) => {
        events.push(event);
        controller.abort();
      },
      controller.signal,
    );

    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    const after = await messagesOf(thread_id);
    expect(after.running).toBe(false);
    expect(after.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(after.messages[1]?.text).toMatch(/^\[모의 응답\] /);
  });

  it("fetch 신호 없이 본문만 취소해도 턴은 끝까지 돌아 질문·답변이 기록된다", async () => {
    const { thread_id } = await newThread();
    const response = await ask(thread_id, { text: "상태 어때" });

    await response.body!.cancel();
    await vi.advanceTimersByTimeAsync(5000);

    const after = await messagesOf(thread_id);
    expect(after.running).toBe(false);
    expect(after.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("토큰 간격이 20ms면 19ms에는 다음 토큰이 없고 20ms에 있다", async () => {
    const { thread_id } = await newThread();
    const turn = await startTurn(thread_id, "근거가 뭐야");

    await stepTimersUntil(() => tokensOf(turn.events).length === 1);
    await vi.advanceTimersByTimeAsync(19);
    expect(tokensOf(turn.events)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tokensOf(turn.events)).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(5000);
    await expect(turn.reading).resolves.toEqual({ end: "done" });
  });

  it("토큰 간격이 0이면 시계를 진행하지 않아도 done까지 이어진다", async () => {
    configureMockChat({ tokenDelayMs: 0 });
    const { thread_id } = await newThread();

    const { result } = await askAll(thread_id, "상태 어때");

    expect(result).toEqual({ end: "done" });
  });

  it("failNextTurn이면 첫 토큰 뒤 백엔드와 같은 고정 문장의 error로 끝나고 표시를 소비한다", async () => {
    createMockControls().chat.failNextTurn("timeout");
    const { thread_id } = await newThread();
    const turn = await startTurn(thread_id, "상태 어때");

    await vi.advanceTimersByTimeAsync(5000);

    await expect(turn.reading).resolves.toEqual({
      end: "error",
      code: "timeout",
      message: TIMEOUT_MESSAGE,
    });
    expect(tokensOf(turn.events)).toHaveLength(1);
    expect(mockState.get().chat.failNextTurn).toBeNull();
    await expect(messagesOf(thread_id)).resolves.toMatchObject({
      running: false,
      messages: [{ role: "user", text: "상태 어때" }],
    });
  });

  it("dropNextStream이면 첫 토큰 뒤 종료 이벤트 없이 닫히고, 약 1.5초 뒤 기록이 끝난다", async () => {
    createMockControls().chat.dropNextStream();
    const { thread_id } = await newThread();
    const turn = await startTurn(thread_id, "상태 어때");
    let result: ChatStreamResult | null = null;
    void turn.reading.then((r) => (result = r));

    await stepTimersUntil(() => result !== null);

    expect(result).toEqual({ end: "dropped" });
    expect(tokensOf(turn.events)).toHaveLength(1);
    expect(mockState.get().chat.dropNextStream).toBe(false);
    await expect(messagesOf(thread_id)).resolves.toMatchObject({ running: true });
    await vi.advanceTimersByTimeAsync(1499);
    await expect(messagesOf(thread_id)).resolves.toMatchObject({ running: true });
    await vi.advanceTimersByTimeAsync(1);
    const after = await messagesOf(thread_id);
    expect(after.running).toBe(false);
    expect(after.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  /** 끊김 턴을 시작해 스트림이 닫힐 때까지 진행한다 */
  async function startDroppedTurn(threadId: string): Promise<void> {
    const turn = await startTurn(threadId, "상태 어때");
    let result: ChatStreamResult | null = null;
    void turn.reading.then((r) => (result = r));
    await stepTimersUntil(() => result !== null);
    expect(result).toEqual({ end: "dropped" });
  }

  it("dropNextStream({ hold: true })이면 1.5초를 훨씬 넘겨도 기록하지 않고, releaseDroppedTurn() 뒤에 기록이 끝난다", async () => {
    const controls = createMockControls();
    controls.chat.dropNextStream({ hold: true });
    const { thread_id } = await newThread();
    await startDroppedTurn(thread_id);

    // E2E가 복구 중 상태를 기록 타이머와 경쟁하지 않고 보려는 계약
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(messagesOf(thread_id)).resolves.toMatchObject({
      running: true,
      messages: [{ role: "user", text: "상태 어때" }],
    });

    controls.chat.releaseDroppedTurn();
    const after = await messagesOf(thread_id);
    expect(after.running).toBe(false);
    expect(after.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(mockState.get().chat).toMatchObject({ dropNextStream: false, holdDroppedTurn: false });
  });

  it("releaseDroppedTurn()은 보류된 끊김 턴이 없으면 던진다", () => {
    expect(() => createMockControls().chat.releaseDroppedTurn()).toThrow("보류된 끊김 턴");
  });

  it("reset()은 보류된 끊김 턴을 지워 같은 ID의 새 스레드를 건드리지 않는다", async () => {
    const controls = createMockControls();
    controls.chat.dropNextStream({ hold: true });
    const { thread_id } = await newThread();
    await startDroppedTurn(thread_id);

    controls.reset();
    const again = await newThread();

    expect(again.thread_id).toBe(thread_id);
    expect(() => controls.chat.releaseDroppedTurn()).toThrow("보류된 끊김 턴");
    expect(mockState.get().chat.running).toEqual([]);
    await expect(messagesOf(thread_id)).resolves.toMatchObject({ running: false, messages: [] });
  });

  it("reset 뒤에는 진행 중 턴의 타이머가 같은 ID의 새 스레드를 건드리지 않는다", async () => {
    const { thread_id } = await newThread();
    await startTurn(thread_id, "상태 어때");

    mockState.reset();
    const again = await newThread();
    await vi.advanceTimersByTimeAsync(5000);

    expect(again.thread_id).toBe(thread_id);
    expect(mockState.get().chat.running).toEqual([]);
    await expect(messagesOf(thread_id)).resolves.toMatchObject({ running: false, messages: [] });
  });
});
