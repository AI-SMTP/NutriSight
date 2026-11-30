// 대화 이벤트 파서·스트림 읽기(api/chatEvents.ts) 테스트.
import {
  parseChatEvent,
  readChatStream,
  type ChatEvent,
  type ChatEventName,
  type ChatStreamResult,
} from "./chatEvents";

/** 이벤트 이름마다 백엔드(`backend/app/recommender/agent/events.py`) 생성자와 같은 모양의 데이터 */
const VALID: { [N in ChatEventName]: Extract<ChatEvent, { name: N }>["data"] } = {
  token: { text: "단백질" },
  tool_start: { tool: "get_patient_summary", call_id: "call_1" },
  tool_end: { tool: "get_patient_summary", call_id: "call_1", ok: true, summary: "환자 요약 조회" },
  card_updated: { recommendation_id: "rec_1" },
  done: { thread_id: "thread_1" },
  error: { code: "timeout", message: "응답 시간이 초과되었습니다. 다시 질문해 주세요." },
};

const EVENT_NAMES = Object.keys(VALID) as ChatEventName[];

/** 이벤트마다 필드 타입이 틀린 데이터 */
const WRONG_TYPE: { [N in ChatEventName]: Record<string, unknown> } = {
  token: { text: 1 },
  tool_start: { tool: "get_patient_summary", call_id: null },
  tool_end: { tool: "get_patient_summary", call_id: "call_1", ok: "true", summary: "요약" },
  card_updated: { recommendation_id: 7 },
  done: {},
  error: { code: "timeout", message: false },
};

/** 문자열을 SSE 본문 스트림으로 바꾼다. 각 청크는 UTF-8 바이트 조각이다 */
function streamOf(
  chunks: readonly Uint8Array<ArrayBuffer>[],
): ReadableStream<Uint8Array<ArrayBuffer>> {
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text);
}

async function collect(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  signal?: AbortSignal,
): Promise<{ events: ChatEvent[]; result: ChatStreamResult }> {
  const events: ChatEvent[] = [];
  const result = await readChatStream(body, (event) => events.push(event), signal);
  return { events, result };
}

/** 한글 토큰·주석·도구·카드 갱신·종료를 담은 고정 스트림 */
const FIXED_STREAM = [
  ": ping",
  "",
  "event: token",
  'data: {"text":"안녕하세요, "}',
  "",
  "event: tool_start",
  'data: {"tool":"update_card","call_id":"c1"}',
  "",
  "event: tool_end",
  'data: {"tool":"update_card","call_id":"c1","ok":true,"summary":"카드 수정"}',
  "",
  "event: card_updated",
  'data: {"recommendation_id":"rec_1"}',
  "",
  "event: token",
  'data: {"text":"단백질을 늘렸습니다."}',
  "",
  "event: done",
  'data: {"thread_id":"t1"}',
  "",
  "",
].join("\n");

const FIXED_EVENTS: ChatEvent[] = [
  { name: "token", data: { text: "안녕하세요, " } },
  { name: "tool_start", data: { tool: "update_card", call_id: "c1" } },
  {
    name: "tool_end",
    data: { tool: "update_card", call_id: "c1", ok: true, summary: "카드 수정" },
  },
  { name: "card_updated", data: { recommendation_id: "rec_1" } },
  { name: "token", data: { text: "단백질을 늘렸습니다." } },
];

const FIXED_BYTES = bytesOf(FIXED_STREAM);

/** 바이트 분할에 쓰는 줄바꿈별 인코딩. 백엔드(sse-starlette)는 CRLF를 보낸다 */
const SPLIT_ENCODINGS = [
  { label: "LF", bytes: FIXED_BYTES },
  { label: "CRLF", bytes: bytesOf(FIXED_STREAM.replaceAll("\n", "\r\n")) },
];

describe("parseChatEvent", () => {
  it.each(EVENT_NAMES)("%s 정상 데이터를 유니온 값으로 바꾼다", (name) => {
    expect(parseChatEvent(name, JSON.stringify(VALID[name]))).toEqual({
      name,
      data: VALID[name],
    });
  });

  it.each(EVENT_NAMES)("%s 필드 타입이 틀리면 null", (name) => {
    expect(parseChatEvent(name, JSON.stringify(WRONG_TYPE[name]))).toBeNull();
  });

  it.each(["not json", "", "null", "[]", '"text"', "42"])(
    "데이터가 객체 JSON이 아니면 null: %s",
    (data) => {
      expect(parseChatEvent("token", data)).toBeNull();
    },
  );

  it.each(["unknown", "message", "", "toString", "__proto__"])(
    "모르는 이름이면 null: %s",
    (name) => {
      expect(parseChatEvent(name, JSON.stringify({ text: "x" }))).toBeNull();
    },
  );

  it("알려진 필드만 꺼내 새 객체로 돌려준다", () => {
    const parsed = parseChatEvent("done", JSON.stringify({ thread_id: "t1", extra: 1 }));
    expect(parsed).toEqual({ name: "done", data: { thread_id: "t1" } });
  });
});

describe("readChatStream", () => {
  it("고정 스트림의 이벤트를 차례로 넘기고 done으로 끝난다", async () => {
    const { events, result } = await collect(streamOf([FIXED_BYTES]));
    expect(events).toEqual(FIXED_EVENTS);
    expect(result).toEqual({ end: "done" });
  });

  it("고정 스트림은 여러 바이트 한글을 담는다(바이트 길이 > 문자열 길이)", () => {
    expect(FIXED_BYTES.length).toBeGreaterThan(FIXED_STREAM.length);
  });

  describe.each(SPLIT_ENCODINGS)("$label 인코딩", ({ bytes }) => {
    it.each([...bytes.keys()])("바이트 %i 위치에서 둘로 나눠도 결과가 같다", async (position) => {
      const { events, result } = await collect(
        streamOf([bytes.slice(0, position), bytes.slice(position)]),
      );
      expect(events).toEqual(FIXED_EVENTS);
      expect(result).toEqual({ end: "done" });
    });
  });

  it("여러 data: 줄은 줄바꿈으로 이어 한 데이터로 읽는다", async () => {
    const text = [
      "event: token",
      'data: {"text":',
      'data: "x"}',
      "",
      "event: done",
      'data: {"thread_id":"t1"}',
      "",
      "",
    ].join("\n");
    const { events, result } = await collect(streamOf([bytesOf(text)]));
    expect(events).toEqual([{ name: "token", data: { text: "x" } }]);
    expect(result).toEqual({ end: "done" });
  });

  it("주석만 있는 본문은 이벤트 없이 dropped다", async () => {
    const { events, result } = await collect(streamOf([bytesOf(": ping\n\n: ping\n\n")]));
    expect(events).toEqual([]);
    expect(result).toEqual({ end: "dropped" });
  });

  it("모르는 이벤트·잘못된 데이터는 버리고 다음 이벤트를 계속 읽는다", async () => {
    const text = [
      "event: unknown",
      'data: {"text":"x"}',
      "",
      "event: token",
      "data: not json",
      "",
      "event: tool_end",
      'data: {"tool":"t","call_id":"c","ok":"yes","summary":"s"}',
      "",
      "data: 이름 없는 메시지",
      "",
      "event: token",
      'data: {"text":"살아남음"}',
      "",
      "event: done",
      'data: {"thread_id":"t1"}',
      "",
      "",
    ].join("\n");
    const { events, result } = await collect(streamOf([bytesOf(text)]));
    expect(events).toEqual([{ name: "token", data: { text: "살아남음" } }]);
    expect(result).toEqual({ end: "done" });
  });

  it("error를 받으면 code·message를 결과로 돌려주고 뒤 이벤트는 무시한다", async () => {
    const text = [
      "event: token",
      'data: {"text":"앞"}',
      "",
      "event: error",
      'data: {"code":"model_error","message":"모델 오류"}',
      "",
      "event: token",
      'data: {"text":"뒤"}',
      "",
      "event: done",
      'data: {"thread_id":"t1"}',
      "",
      "",
    ].join("\n");
    const { events, result } = await collect(streamOf([bytesOf(text)]));
    expect(events).toEqual([{ name: "token", data: { text: "앞" } }]);
    expect(result).toEqual({ end: "error", code: "model_error", message: "모델 오류" });
  });

  it("done 뒤 이벤트·종료 이벤트는 무시한다(첫 종료 이벤트가 결과)", async () => {
    const text = [
      "event: done",
      'data: {"thread_id":"t1"}',
      "",
      "event: token",
      'data: {"text":"뒤"}',
      "",
      "event: error",
      'data: {"code":"timeout","message":"늦음"}',
      "",
      "",
    ].join("\n");
    const { events, result } = await collect(streamOf([bytesOf(text)]));
    expect(events).toEqual([]);
    expect(result).toEqual({ end: "done" });
  });

  it("첫 종료 이벤트를 받으면 읽기를 멈추고 본문을 취소한다", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(bytesOf('event: done\ndata: {"thread_id":"t1"}\n\n'));
        // 닫지 않는다: 취소하지 않으면 읽기가 끝나지 않는다.
      },
      cancel,
    });
    const { result } = await collect(body);
    expect(result).toEqual({ end: "done" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("종료 이벤트 없이 본문이 끝나면 dropped다", async () => {
    const { events, result } = await collect(
      streamOf([bytesOf('event: token\ndata: {"text":"중간"}\n\n')]),
    );
    expect(events).toEqual([{ name: "token", data: { text: "중간" } }]);
    expect(result).toEqual({ end: "dropped" });
  });

  it("마지막 빈 줄 없이 끝난 종료 이벤트는 받지 않은 것으로 본다(dropped)", async () => {
    const { result } = await collect(
      streamOf([bytesOf('event: done\ndata: {"thread_id":"t1"}\n')]),
    );
    expect(result).toEqual({ end: "dropped" });
  });

  it("읽는 중 스트림 오류면 dropped다", async () => {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(bytesOf('event: token\ndata: {"text":"중간"}\n\n'));
        controller.error(new TypeError("network error"));
      },
    });
    const { result } = await collect(body);
    expect(result).toEqual({ end: "dropped" });
  });

  it("본문이 AbortError로 끝나면 그 오류를 던진다", async () => {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.error(new DOMException("The operation was aborted.", "AbortError"));
      },
    });
    await expect(collect(body)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("읽는 중 signal을 취소하면 AbortError를 던진다", async () => {
    const controller = new AbortController();
    const events: ChatEvent[] = [];
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(stream) {
        stream.enqueue(bytesOf('event: token\ndata: {"text":"중간"}\n\n'));
        // 닫지 않는다: 취소 전까지 읽기가 기다린다.
      },
    });
    const reading = readChatStream(
      body,
      (event) => {
        events.push(event);
        controller.abort();
      },
      controller.signal,
    );
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toEqual([{ name: "token", data: { text: "중간" } }]);
  });

  it("빈 본문에서 읽기를 기다리는 중 밖에서 취소하면 AbortError를 던진다", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    // 닫지도 넣지도 않는다: 읽기가 계속 기다린다.
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ cancel });
    const reading = readChatStream(body, vi.fn(), controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  });

  it("같은 청크에서 취소 뒤 done이 와도 AbortError를 던진다", async () => {
    const controller = new AbortController();
    const text = 'event: token\ndata: {"text":"앞"}\n\nevent: done\ndata: {"thread_id":"t1"}\n\n';
    const reading = readChatStream(
      streamOf([bytesOf(text)]),
      () => controller.abort(),
      controller.signal,
    );
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  });

  it("onEvent가 던지면 본문을 취소하고 그 오류를 그대로 던진다", async () => {
    const failure = new Error("onEvent 실패");
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(bytesOf('event: token\ndata: {"text":"앞"}\n\n'));
        // 닫지 않는다: 취소하지 않으면 본문이 열린 채 남는다.
      },
      cancel,
    });
    await expect(
      readChatStream(body, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("이미 취소된 signal이면 읽지 않고 AbortError를 던진다", async () => {
    const controller = new AbortController();
    controller.abort();
    const onEvent = vi.fn();
    await expect(
      readChatStream(streamOf([FIXED_BYTES]), onEvent, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(onEvent).not.toHaveBeenCalled();
  });
});
