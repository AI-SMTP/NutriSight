// 대화 패널 상태 훅 테스트 ① 스레드 선택·첫 질문·새 대화·프레임 묶음(대화 스펙 3.4·3.5, 스펙 해석 메모 4·5).
// 기본 모의 핸들러(Story 4)를 쓰고 필요한 경우만 `server.use`로 얹는다. 토큰 간격은 공용 설정이 0으로 둔다.
import { act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import { deferred } from "../../test/deferred";
import { holdGet, recordRequests } from "../../test/heldRequests";
import {
  countOf,
  failNextQuestion,
  gated,
  holdChatStream,
  holdCreate,
  manualFrames,
  PATIENT,
  queueMessages,
  renderChatPanel,
  reply,
  seedThreads,
  typeAndSend,
  type MessagesStep,
  type Panel,
} from "../../test/chatPanel";
import { assistantMessage, threadMessages, token, userMessage } from "../../test/chat";
import { errorResponse } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { CHAT_NOTICES } from "./messages";
import type { FrameScheduler } from "./useChatPanel";

/** 마지막 로컬 턴의 단계가 `phase`가 될 때까지 기다린다 */
async function waitForLastPhase(panel: Panel, phase: string): Promise<void> {
  await waitFor(() => expect(panel().localTurns.at(-1)?.phase).toBe(phase));
}

describe("스레드 선택", () => {
  it("목록을 처음 읽으면 첫 항목(가장 최근)을 열고 그 기록과 기준 수를 패널 상태에 둔다", async () => {
    seedThreads([
      {
        id: "thr_new",
        title: "새 것",
        messages: [
          userMessage("q1"),
          assistantMessage("a1"),
          userMessage("q2"),
          assistantMessage("a2"),
        ],
      },
      { id: "thr_old", title: "옛 것", messages: [userMessage("old")] },
    ]);

    const { panel } = renderChatPanel();

    await waitFor(() => expect(panel().messages).toHaveLength(4));
    expect(panel().selectedThreadId).toBe("thr_new");
    expect(panel().threads.data?.map((t) => t.thread_id)).toEqual(["thr_new", "thr_old"]);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
    expect(panel().messagesView).toBe("ready");
    act(() => panel().setComposer("다음 질문"));
    expect(panel().canSend).toBe(true);
  });

  it("목록이 비면 빈 대화다(메시지 조회 없음, 보내기 열림)", async () => {
    const { requests } = recordRequests();

    const { panel } = renderChatPanel();

    await waitFor(() => expect(panel().isEmptyThread).toBe(true));
    expect(panel().selectedThreadId).toBeNull();
    expect(panel().messagesView).toBe("ready");
    expect(requests.filter((r) => r.includes("/messages"))).toEqual([]);
    act(() => panel().setComposer("첫 질문"));
    expect(panel().canSend).toBe(true);
  });

  it("목록에서 다른 스레드를 고르면 그 기록으로 바꾼다", async () => {
    seedThreads([
      { id: "thr_a", messages: [userMessage("a")] },
      { id: "thr_b", messages: [userMessage("b1"), assistantMessage("b2")] },
    ]);
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().messages).toHaveLength(1));

    act(() => panel().selectThread("thr_b"));

    expect(panel().selectedThreadId).toBe("thr_b");
    await waitFor(() =>
      expect(panel().messages).toEqual([userMessage("b1"), assistantMessage("b2")]),
    );
  });
});

describe("반환값의 참조", () => {
  it("같은 props로 다시 그리면 반환 객체와 함수의 참조가 그대로다", async () => {
    seedThreads([{ id: "thr_a", messages: [userMessage("a")] }]);
    const { panel, rerender, props } = renderChatPanel();
    await waitFor(() => expect(panel().messagesView).toBe("ready"));
    const before = panel();

    rerender({ ...props });

    expect(panel()).toBe(before);
    act(() => panel().setComposer("질문"));
    expect(panel().setComposer).toBe(before.setComposer);
    expect(panel().send).toBe(before.send);
    expect(panel().threads).toBe(before.threads);
  });
});

describe("빈 대화의 첫 질문", () => {
  it("createThread → 그 스레드 선택 → postMessage 순서로 보내고, 첫 턴이 끝나면 목록을 다시 읽어 제목을 반영한다", async () => {
    const { requests } = recordRequests();
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().isEmptyThread).toBe(true));

    typeAndSend(panel, "  섭취 요약 알려 줘  ");

    await waitForLastPhase(panel, "done");
    const threadId = mockState.get().chat.threads[0]!.thread_id;
    expect(panel().selectedThreadId).toBe(threadId);
    const create = requests.indexOf(`POST /api/patients/${PATIENT}/threads`);
    const post = requests.indexOf(`POST /api/threads/${threadId}/messages`);
    expect(create).toBeGreaterThanOrEqual(0);
    expect(post).toBeGreaterThan(create);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 1 });
    await waitFor(() => expect(panel().threads.data?.[0]?.title).toBe("섭취 요약 알려 줘"));
    expect(countOf(requests, `GET /api/patients/${PATIENT}/threads`)).toBe(2);
  });

  it("createThread가 실패하면 질문을 보내지 않고 안내와 함께 질문을 입력칸에 되돌린다", async () => {
    const { requests } = recordRequests();
    server.use(http.post("/api/patients/:id/threads", () => errorResponse("server")));
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().isEmptyThread).toBe(true));

    typeAndSend(panel, "첫 질문");

    await waitFor(() => expect(panel().notice).toBe(CHAT_NOTICES.unreachable));
    expect(panel().composer).toBe("첫 질문");
    expect(panel().localTurns).toEqual([]);
    expect(panel().isEmptyThread).toBe(true);
    expect(requests.filter((r) => r.endsWith("/messages"))).toEqual([]);
    expect(panel().canSend).toBe(true);
  });
});

describe("새 대화", () => {
  it("생성 성공 뒤 목록을 다시 읽고 새 스레드를 고른다. 요청 중에는 버튼이 막힌다", async () => {
    seedThreads([{ id: "thr_a", messages: [userMessage("a"), assistantMessage("b")] }]);
    const { requests } = recordRequests();
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().messages).toHaveLength(2));
    const held = holdCreate();

    act(() => panel().newThread());
    const create = await held;
    expect(panel().creatingThread).toBe(true);
    act(() => panel().newThread());
    expect(countOf(requests, `POST /api/patients/${PATIENT}/threads`)).toBe(1);

    create.release();

    await waitFor(() => expect(panel().selectedThreadId).not.toBe("thr_a"));
    const created = mockState.get().chat.threads.find((t) => t.thread_id !== "thr_a")!;
    expect(panel().selectedThreadId).toBe(created.thread_id);
    expect(panel().creatingThread).toBe(false);
    expect(countOf(requests, `GET /api/patients/${PATIENT}/threads`)).toBe(2);
    await waitFor(() => expect(panel().messagesView).toBe("ready"));
    expect(panel().messages).toEqual([]);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 0 });
  });

  it.each([
    ["404로", "not_found", CHAT_NOTICES.patientNotFound],
    ["500으로", "server", CHAT_NOTICES.unreachable],
  ] as const)("생성이 %s 실패하면 안내를 보이고 선택을 그대로 둔다", async (_, kind, notice) => {
    seedThreads([{ id: "thr_a", messages: [userMessage("a")] }]);
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().messagesView).toBe("ready"));
    server.use(http.post("/api/patients/:id/threads", () => errorResponse(kind)));

    act(() => panel().newThread());

    await waitFor(() => expect(panel().notice).toBe(notice));
    expect(panel().creatingThread).toBe(false);
    expect(panel().selectedThreadId).toBe("thr_a");
    expect(panel().messages).toEqual([userMessage("a")]);
  });
});

describe("첫 질문용 스레드의 늦은 메시지 조회(스펙 해석 메모 4)", () => {
  /** 빈 대화에서 첫 질문을 보내고, 그 스레드의 자동 GET을 붙잡은 채 첫 턴이 `done`으로 끝날 때까지 진행한다 */
  async function firstTurnWithHeldGet() {
    const { held } = holdGet("/api/threads/:id/messages");
    const view = renderChatPanel();
    const { panel } = view;
    await waitFor(() => expect(panel().isEmptyThread).toBe(true));
    typeAndSend(panel, "첫 질문");
    await waitForLastPhase(panel, "done");
    await waitFor(() => expect(held).toHaveLength(1));
    const threadId = panel().selectedThreadId!;
    return { ...view, held, threadId };
  }

  it("done 뒤 도착한 빈 기록 응답은 첫 턴과 기준 수 1을 바꾸지 않고, 둘째 질문은 위치 1로 수신 판별된다", async () => {
    const { panel, held, threadId } = await firstTurnWithHeldGet();
    const firstTurn = panel().localTurns[0];

    act(() => held[0]!.respond(threadMessages([], false, threadId, PATIENT)));
    await waitFor(() => expect(panel().messageResource.view).toBe("ready"));

    expect(panel().localTurns).toEqual([firstTurn]);
    expect(panel().localTurns[0]!.phase).toBe("done");
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 1 });
    expect(panel().messages).toEqual([]);

    failNextQuestion(() => HttpResponse.error());
    typeAndSend(panel, "둘째 질문");
    await waitFor(() => expect(held).toHaveLength(2));
    act(() =>
      held[1]!.respond(
        threadMessages(
          [
            userMessage("첫 질문"),
            assistantMessage("답 1"),
            userMessage("둘째 질문"),
            assistantMessage("답 2"),
          ],
          false,
          threadId,
          PATIENT,
        ),
      ),
    );

    await waitFor(() => expect(panel().messages).toHaveLength(4));
    expect(panel().composer).toBe("");
    expect(panel().notice).toBeNull();
    expect(panel().localTurns).toEqual([]);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
  });

  it.each(["not_found", "server"] as const)(
    "그 GET이 %s로 끝나도 안내·자원 상태 표시가 나타나지 않는다",
    async (kind) => {
      const { panel, held, requests } = { ...(await firstTurnWithHeldGet()), ...recordRequests() };

      act(() => held[0]!.fail(kind));
      const settled = kind === "not_found" ? "not_found" : "unreachable";
      await waitFor(() => expect(panel().messageResource.view).toBe(settled));

      expect(panel().notice).toBeNull();
      expect(panel().messagesView).toBe("ready");
      expect(panel().localTurns[0]!.phase).toBe("done");
      expect(panel().receiptBase).toEqual({ kind: "known", userCount: 1 });
      expect(requests.filter((r) => r.startsWith("GET /api/patients/"))).toEqual([]);
    },
  );
});

describe("프레임 묶음 반영", () => {
  /**
   * 빈 기록의 스레드를 `scheduleFrame`으로 열고 질문 하나를 붙잡은 스트림으로 보낸다. `priorQuestion`을 주면 그
   * 질문의 턴을 먼저 끝낸다.
   */
  async function startHeldTurn(scheduleFrame: FrameScheduler | undefined, priorQuestion?: string) {
    seedThreads([{ id: "thr_a", messages: [] }]);
    const view = renderChatPanel({ scheduleFrame });
    const { panel } = view;
    await waitFor(() => expect(panel().messagesView).toBe("ready"));
    if (priorQuestion !== undefined) {
      typeAndSend(panel, priorQuestion);
      await waitForLastPhase(panel, "done");
    }
    const streaming = holdChatStream();
    typeAndSend(panel, "질문");
    return { ...view, stream: await streaming };
  }

  it("스케줄러를 주지 않으면 requestAnimationFrame으로 반영한다", async () => {
    const raf = vi.spyOn(globalThis, "requestAnimationFrame");
    const { panel, stream } = await startHeldTurn(undefined);

    stream.push(token("답"));

    await waitFor(() =>
      expect(panel().localTurns[0]!.parts).toEqual([{ kind: "text", text: "답" }]),
    );
    expect(raf).toHaveBeenCalled();
    stream.close();
    raf.mockRestore();
  });

  it("같은 프레임의 토큰 3개를 한 번의 렌더로 반영하고, card_updated 알림은 프레임을 기다리지 않는다", async () => {
    const frames = manualFrames();
    const { panel, commits, onCardUpdated, stream } = await startHeldTurn(frames.schedule);

    stream.push(token("가"), token("나"), token("다"));
    await waitFor(() => expect(frames.pending()).toBe(1));
    const before = commits();
    expect(panel().localTurns[0]).toMatchObject({ phase: "sending", parts: [] });

    act(() => frames.run());

    expect(commits()).toBe(before + 1);
    expect(panel().localTurns[0]).toMatchObject({
      phase: "streaming",
      parts: [{ kind: "text", text: "가나다" }],
    });

    stream.push({ name: "card_updated", data: { recommendation_id: "rec_1" } });
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledTimes(1));
    expect(frames.pending()).toBe(1);
    stream.close();
  });

  it("턴 도중 onCardUpdated가 바뀌면 card_updated는 마지막 렌더의 함수를 부른다", async () => {
    const { onCardUpdated, rerender, props, stream } = await startHeldTurn(manualFrames().schedule);
    const latest = vi.fn();

    rerender({ ...props, onCardUpdated: latest });
    stream.push({ name: "card_updated", data: { recommendation_id: "rec_1" } });

    await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
    expect(onCardUpdated).not.toHaveBeenCalled();
    stream.close();
  });

  it("종료 이벤트를 받으면 남은 버퍼를 프레임을 기다리지 않고 반영한 뒤 턴을 끝낸다", async () => {
    const { panel, stream } = await startHeldTurn(manualFrames().schedule);

    stream.push(token("끝"), { name: "done", data: { thread_id: "thr_a" } });

    await waitForLastPhase(panel, "done");
    expect(panel().localTurns[0]!.parts).toEqual([{ kind: "text", text: "끝" }]);
  });

  it("두 번째 턴에 토큰을 반영해도 첫 턴과 그 parts 객체의 참조가 그대로다", async () => {
    const frames = manualFrames();
    const { panel, stream } = await startHeldTurn(frames.schedule, "첫 질문");
    const first = panel().localTurns[0]!;

    stream.push(token("새 답"));
    await waitFor(() => expect(frames.pending()).toBe(1));
    act(() => frames.run());

    expect(panel().localTurns[1]!.parts).toEqual([{ kind: "text", text: "새 답" }]);
    expect(panel().localTurns[0]).toBe(first);
    expect(panel().localTurns[0]!.parts).toBe(first.parts);
    stream.close();
  });
});

describe("질문 보내기 기본", () => {
  it("보내면 입력칸을 비우고 sending 턴을 더하며, done이면 기준 수를 1 올린다", async () => {
    seedThreads([{ id: "thr_a", messages: [userMessage("q"), assistantMessage("a")] }]);
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().messages).toHaveLength(2));
    const streaming = holdChatStream();

    typeAndSend(panel, "질문");
    const stream = await streaming;

    expect(panel().composer).toBe("");
    expect(panel().localTurns).toMatchObject([{ question: "질문", phase: "sending" }]);
    expect(panel().canSend).toBe(false);
    expect(stream.text).toBe("질문");
    stream.push(token("답"), { name: "done", data: { thread_id: "thr_a" } });
    await waitForLastPhase(panel, "done");
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
  });

  it("빈 입력·2,000자 초과는 보내기가 막혀 send()가 요청을 보내지 않는다", async () => {
    seedThreads([{ id: "thr_a", messages: [] }]);
    const { requests } = recordRequests();
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().messagesView).toBe("ready"));

    act(() => panel().setComposer("   "));
    expect(panel().canSend).toBe(false);
    act(() => panel().send());
    act(() => panel().setComposer("가".repeat(2001)));
    expect(panel().canSend).toBe(false);
    act(() => panel().send());
    act(() => panel().setComposer(` ${"가".repeat(2000)} `));
    expect(panel().canSend).toBe(true);

    expect(requests.filter((r) => r.startsWith("POST"))).toEqual([]);
  });

  it("목록 첫 열기 뒤 메시지 응답을 패널 상태로 옮기므로, 응답 전 send()는 아무것도 보내지 않는다", async () => {
    seedThreads([{ id: "thr_a", messages: [] }]);
    const gate = deferred<MessagesStep>();
    queueMessages("thr_a", [gated(gate)]);
    const { requests } = recordRequests();
    const { panel } = renderChatPanel();
    await waitFor(() => expect(panel().selectedThreadId).toBe("thr_a"));

    act(() => panel().setComposer("질문"));
    expect(panel().canSend).toBe(false);
    act(() => panel().send());
    expect(requests.filter((r) => r.startsWith("POST"))).toEqual([]);

    gate.resolve(reply(threadMessages([], false, "thr_a", PATIENT)));
    await waitFor(() => expect(panel().canSend).toBe(true));
  });
});
