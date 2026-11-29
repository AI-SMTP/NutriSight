// 대화 스레드·메시지 호출(threads.ts) 테스트. 대화 기본 모의 핸들러가 아직 없으므로 테스트마다
// 공용 MSW 서버에 핸들러를 얹는다.
import { http, HttpResponse } from "msw";

import { server } from "../mocks/server";
import { expectAbortError, expectApiError, failureOf } from "../test/apiError";
import { deferred } from "../test/deferred";
import { abortAfterHeaders, openBody, untilAborted } from "../test/heldBody";
import type { ChatEvent } from "./chatEvents";
import type { components } from "./generated/schema";
import {
  createThread,
  getThreadMessages,
  listThreads,
  postMessage,
  type Thread,
  type ThreadMessage,
  type ThreadMessages,
} from "./threads";

type Schemas = components["schemas"];

const PATIENT_ID = "NS03";
const THREAD_ID = "th_1";

const threadA: Thread = {
  thread_id: "th_2",
  patient_id: PATIENT_ID,
  title: null,
  created_at: "2026-11-29T10:00:00+09:00",
};
const threadB: Thread = {
  thread_id: "th_1",
  patient_id: PATIENT_ID,
  title: "단백질 보충",
  created_at: "2026-11-28T10:00:00+09:00",
};

const threadMessages: ThreadMessages = {
  thread_id: THREAD_ID,
  patient_id: PATIENT_ID,
  running: false,
  messages: [
    { role: "user", text: "단백질을 늘려 줘" },
    { role: "assistant", text: "보충 음료를 더했습니다." },
  ],
};

/** SSE 이벤트 한 건의 본문 조각 */
function sse(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sseResponse(body: string): HttpResponse<string> {
  return new HttpResponse(body, { headers: { "Content-Type": "text/event-stream" } });
}

describe("listThreads", () => {
  it("200 배열을 응답 순서 그대로 돌려준다", async () => {
    let patientParam: unknown;
    server.use(
      http.get("/api/patients/:id/threads", ({ params }) => {
        patientParam = params.id;
        return HttpResponse.json([threadA, threadB]);
      }),
    );

    await expect(listThreads(PATIENT_ID)).resolves.toEqual([threadA, threadB]);
    expect(patientParam).toBe(PATIENT_ID);
  });

  it("본문이 배열이 아니면 server로 던진다", async () => {
    server.use(http.get("/api/patients/:id/threads", () => HttpResponse.json({ threads: [] })));

    await expectApiError(listThreads(PATIENT_ID), "server", 200);
  });

  it("404 → not_found", async () => {
    server.use(
      http.get("/api/patients/:id/threads", () =>
        HttpResponse.json({ detail: "patient not found" }, { status: 404 }),
      ),
    );

    await expectApiError(listThreads(PATIENT_ID), "not_found", 404);
  });
});

describe("createThread", () => {
  it("201 ThreadOut을 돌려준다", async () => {
    let method: string | undefined;
    server.use(
      http.post("/api/patients/:id/threads", ({ request }) => {
        method = request.method;
        return HttpResponse.json(threadA, { status: 201 });
      }),
    );

    await expect(createThread(PATIENT_ID)).resolves.toEqual(threadA);
    expect(method).toBe("POST");
  });

  it("201 본문에 계약 필드가 없으면 server로 던진다", async () => {
    server.use(
      http.post("/api/patients/:id/threads", () =>
        HttpResponse.json({ thread_id: "th_3" }, { status: 201 }),
      ),
    );

    await expectApiError(createThread(PATIENT_ID), "server", 201);
  });

  it("404 → not_found", async () => {
    server.use(
      http.post("/api/patients/:id/threads", () => new HttpResponse(null, { status: 404 })),
    );

    await expectApiError(createThread(PATIENT_ID), "not_found", 404);
  });
});

describe("getThreadMessages", () => {
  it("thread_id·patient_id·running·messages를 돌려준다", async () => {
    let threadParam: unknown;
    server.use(
      http.get("/api/threads/:id/messages", ({ params }) => {
        threadParam = params.id;
        return HttpResponse.json(threadMessages);
      }),
    );

    await expect(getThreadMessages(THREAD_ID)).resolves.toEqual(threadMessages);
    expect(threadParam).toBe(THREAD_ID);
  });

  it("messages가 배열이 아니면 server로 던진다", async () => {
    server.use(
      http.get("/api/threads/:id/messages", () =>
        HttpResponse.json({ ...threadMessages, messages: null }),
      ),
    );

    await expectApiError(getThreadMessages(THREAD_ID), "server", 200);
  });

  it("running이 없으면 server로 던진다", async () => {
    const withoutRunning = { thread_id: THREAD_ID, patient_id: PATIENT_ID, messages: [] };
    server.use(http.get("/api/threads/:id/messages", () => HttpResponse.json(withoutRunning)));

    await expectApiError(getThreadMessages(THREAD_ID), "server", 200);
  });

  it("404 → not_found", async () => {
    server.use(
      http.get("/api/threads/:id/messages", () => new HttpResponse(null, { status: 404 })),
    );

    await expectApiError(getThreadMessages(THREAD_ID), "not_found", 404);
  });
});

describe("조회·생성 취소", () => {
  const readers = [
    [
      "listThreads",
      "get",
      "/api/patients/:id/threads",
      (signal: AbortSignal) => listThreads(PATIENT_ID, { signal }),
    ],
    [
      "getThreadMessages",
      "get",
      "/api/threads/:id/messages",
      (signal: AbortSignal) => getThreadMessages(THREAD_ID, { signal }),
    ],
    [
      "createThread",
      "post",
      "/api/patients/:id/threads",
      (signal: AbortSignal) => createThread(PATIENT_ID, { signal }),
    ],
  ] as const;

  it.each(readers)(
    "%s 응답을 기다리는 중에 취소하면 AbortError를 던지고 서버가 받은 요청도 끊긴다",
    async (_name, method, path, call) => {
      let serverSignal: AbortSignal | undefined;
      const arrived = deferred<void>();
      server.use(
        http[method](path, async ({ request }) => {
          serverSignal = request.signal;
          arrived.resolve();
          await untilAborted(request);
          return HttpResponse.json(null);
        }),
      );
      const controller = new AbortController();

      const pending = failureOf(call(controller.signal));
      await arrived.promise;
      expect(serverSignal?.aborted).toBe(false);
      controller.abort();

      expectAbortError(await pending);
      await vi.waitFor(() => expect(serverSignal?.aborted).toBe(true));
    },
  );

  it.each(readers)(
    "%s 본문을 읽는 중에 취소하면 AbortError를 그대로 던진다",
    async (_name, method, path, call) => {
      server.use(
        http[method](
          path,
          () =>
            new HttpResponse(openBody("{"), {
              status: method === "post" ? 201 : 200,
              headers: { "Content-Type": "application/json" },
            }),
        ),
      );
      const controller = new AbortController();

      expectAbortError(await abortAfterHeaders(() => call(controller.signal), controller));
    },
  );
});

describe("postMessage", () => {
  /** 같은 스레드에 같은 질문을 보낸다. 이벤트는 `onEvent`(없으면 버림)로 받는다 */
  function ask(
    signal?: AbortSignal,
    onEvent: (event: ChatEvent) => void = () => undefined,
  ): ReturnType<typeof postMessage> {
    return postMessage(THREAD_ID, "질문", { signal, onEvent });
  }

  it("질문 본문 {text}를 보내고 2xx 스트림의 이벤트를 onEvent로 넘긴 뒤 done을 돌려준다", async () => {
    let sentBody: unknown;
    let threadParam: unknown;
    server.use(
      http.post("/api/threads/:id/messages", async ({ request, params }) => {
        sentBody = await request.json();
        threadParam = params.id;
        return sseResponse(
          sse("token", { text: "보충" }) +
            sse("card_updated", { recommendation_id: "rec_1" }) +
            sse("done", { thread_id: THREAD_ID }),
        );
      }),
    );
    const events: ChatEvent[] = [];

    const result = await postMessage(THREAD_ID, "단백질을 늘려 줘", {
      onEvent: (event) => events.push(event),
    });

    expect(result).toEqual({ end: "done" });
    expect(sentBody).toEqual({ text: "단백질을 늘려 줘" });
    expect(threadParam).toBe(THREAD_ID);
    expect(events).toEqual([
      { name: "token", data: { text: "보충" } },
      { name: "card_updated", data: { recommendation_id: "rec_1" } },
    ]);
  });

  it("error 이벤트면 code·message를 담은 error 결과를 돌려준다", async () => {
    server.use(
      http.post("/api/threads/:id/messages", () =>
        sseResponse(sse("error", { code: "agent_failed", message: "실패" })),
      ),
    );

    await expect(ask()).resolves.toEqual({
      end: "error",
      code: "agent_failed",
      message: "실패",
    });
  });

  it("종료 이벤트 없이 본문이 끝나면 dropped를 돌려준다", async () => {
    server.use(
      http.post("/api/threads/:id/messages", () => sseResponse(sse("token", { text: "보" }))),
    );

    await expect(ask()).resolves.toEqual({ end: "dropped" });
  });

  it("2xx인데 본문이 없으면 dropped를 돌려준다", async () => {
    server.use(http.post("/api/threads/:id/messages", () => new HttpResponse(null)));

    await expect(ask()).resolves.toEqual({ end: "dropped" });
  });

  it.each([
    [409, "conflict", "thread_busy"],
    [503, "server", "shutting_down"],
  ] as const)("%i %s 본문 detail %s를 reason에 담는다", async (status, kind, detail) => {
    server.use(
      http.post("/api/threads/:id/messages", () => HttpResponse.json({ detail }, { status })),
    );

    const error = await expectApiError(ask(), kind, status);

    expect(error.reason).toBe(detail);
  });

  it("다른 상태 코드의 원인(409 shutting_down)이면 reason이 없다", async () => {
    server.use(
      http.post("/api/threads/:id/messages", () =>
        HttpResponse.json({ detail: "shutting_down" }, { status: 409 }),
      ),
    );

    const error = await expectApiError(ask(), "conflict", 409);

    expect(error.reason).toBeUndefined();
  });

  it.each([
    [422, "invalid"],
    [404, "not_found"],
    [500, "server"],
  ] as const)("HTTP %i → %s", async (status, kind) => {
    server.use(
      http.post("/api/threads/:id/messages", () =>
        HttpResponse.json({ detail: "무시되는 본문" }, { status }),
      ),
    );

    await expectApiError(ask(), kind, status);
  });

  it("실패 응답이면 onEvent가 한 번도 불리지 않는다", async () => {
    server.use(
      http.post(
        "/api/threads/:id/messages",
        () =>
          new HttpResponse(sse("token", { text: "x" }) + sse("done", { thread_id: THREAD_ID }), {
            status: 409,
            headers: { "Content-Type": "text/event-stream" },
          }),
      ),
    );
    const onEvent = vi.fn();

    await expectApiError(ask(undefined, onEvent), "conflict", 409);

    expect(onEvent).not.toHaveBeenCalled();
  });

  it("연결 실패 → network", async () => {
    server.use(http.post("/api/threads/:id/messages", () => HttpResponse.error()));

    await expectApiError(ask(), "network", undefined);
  });

  it("응답을 기다리는 중에 취소하면 AbortError를 그대로 던진다", async () => {
    const arrived = deferred<void>();
    server.use(
      http.post("/api/threads/:id/messages", async ({ request }) => {
        arrived.resolve();
        await untilAborted(request);
        return new HttpResponse(null);
      }),
    );
    const controller = new AbortController();

    const pending = failureOf(ask(controller.signal));
    // 요청이 서버에 닿은 뒤(응답 전)에 취소한다
    await arrived.promise;
    controller.abort();

    expectAbortError(await pending);
  });

  it("스트림을 읽는 중에 취소하면 AbortError를 그대로 던진다", async () => {
    server.use(
      http.post(
        "/api/threads/:id/messages",
        () =>
          new HttpResponse(openBody(sse("token", { text: "보" })), {
            headers: { "Content-Type": "text/event-stream" },
          }),
      ),
    );
    const controller = new AbortController();
    const firstEvent = deferred<void>();

    const pending = failureOf(ask(controller.signal, () => firstEvent.resolve()));
    await firstEvent.promise;
    controller.abort();

    expectAbortError(await pending);
  });

  it.each([
    [409, "thread_busy"],
    [503, "shutting_down"],
  ] as const)(
    "%i 오류 본문을 읽는 중에 취소하면 원인 없는 ApiError가 아니라 AbortError를 던진다",
    async (status, detail) => {
      // 헤더는 바로 보내고 본문은 원인 문자열을 닫기 전에서 붙잡아 둔다
      server.use(
        http.post(
          "/api/threads/:id/messages",
          () =>
            new HttpResponse(openBody(`{"detail":"${detail}`), {
              status,
              headers: { "Content-Type": "application/json" },
            }),
        ),
      );
      const controller = new AbortController();

      expectAbortError(await abortAfterHeaders(() => ask(controller.signal), controller));
    },
  );
});

describe("경로 조각 검증", () => {
  it.each([".", ".."])("조각이 %s이면 요청 없이 invalid로 막는다", async (bad) => {
    await expectApiError(listThreads(bad), "invalid", undefined);
    await expectApiError(createThread(bad), "invalid", undefined);
    await expectApiError(getThreadMessages(bad), "invalid", undefined);
    await expectApiError(
      postMessage(bad, "질문", { onEvent: () => undefined }),
      "invalid",
      undefined,
    );
  });
});

describe("생성 타입 별칭", () => {
  it("응답 타입이 생성 스키마 타입과 같다", () => {
    expectTypeOf<Thread>().toEqualTypeOf<Schemas["ThreadOut"]>();
    expectTypeOf<ThreadMessages>().toEqualTypeOf<Schemas["ThreadMessagesOut"]>();
    expectTypeOf<ThreadMessage>().toEqualTypeOf<Schemas["MessageOut"]>();
  });
});
