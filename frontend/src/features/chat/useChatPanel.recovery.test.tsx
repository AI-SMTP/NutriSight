// 대화 패널 상태 훅 테스트 ③ 끊김 복구·실행 중 스레드 열기·구독 해제(대화 스펙 3.4 '구독 해제', 3.7, D11,
// 스펙 해석 메모 12·15). 1초 간격 폴링은 가짜 타이머로 진행한다.
import { act } from "@testing-library/react";
import { HttpResponse } from "msw";

import type { Thread } from "../../api/threads";
import { createMockControls } from "../../mocks/devGlobal";
import { mockState } from "../../mocks/state";
import { assistantMessage, threadMessages, token, userMessage } from "../../test/chat";
import {
  A,
  A_RECORD,
  advance,
  B,
  B_RECORD,
  countOf,
  failNextQuestion,
  failWith,
  holdChatStream,
  holdCreate,
  holdCreateResponse,
  installPollingTimers,
  MESSAGES_A,
  OTHER_PATIENT,
  PASS,
  PATIENT,
  POST_QUESTION,
  queueMessages,
  renderChatPanel,
  renderPanelHost,
  reply,
  seedThreads,
  typeAndSend,
  until,
} from "../../test/chatPanel";
import { holdGet, recordRequests } from "../../test/heldRequests";
import { CHAT_BLOCK, CHAT_NOTICES, CHAT_STATUS } from "./messages";

describe("끊김 복구", () => {
  it("dropNextStream 뒤 질문: recovering·보내기 막힘 → 기록이 끝나면 서버 기록으로 교체, 로컬 턴 비움, 기준 수는 그 기록의 user 수", async () => {
    installPollingTimers();
    seedThreads([{ id: A, messages: A_RECORD }]);
    const { panel, onCardUpdated } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    createMockControls().chat.dropNextStream();

    typeAndSend(panel, "질문");

    await until(
      () => panel().localTurns[0]?.phase === "recovering" && panel().recoveryStatus === "polling",
    );
    act(() => panel().setComposer("다음"));
    expect(panel().canSend).toBe(false);
    expect(panel().liveStatus).toBe(CHAT_STATUS.reconnecting);
    expect(panel().blockNotice).toBe(CHAT_BLOCK.busy);
    expect(onCardUpdated).not.toHaveBeenCalled();
    await advance(2_000);

    await until(() => panel().localTurns.length === 0);
    expect(panel().messages).toHaveLength(4);
    expect(panel().messages[2]).toEqual(userMessage("질문"));
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
    expect(panel().recoveryStatus).toBe("idle");
    expect(panel().canSend).toBe(true);
    expect(onCardUpdated).toHaveBeenCalledTimes(1);
  });

  it("card_updated를 받으면 onCardUpdated 한 번, 복구가 끝날 때 한 번 더", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    const { panel, onCardUpdated } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    const streaming = holdChatStream();
    typeAndSend(panel, "카드에 추가해 줘");
    const stream = await streaming;

    stream.push(
      { name: "tool_start", data: { tool: "draft_prescription", call_id: "c1" } },
      {
        name: "tool_end",
        data: { tool: "draft_prescription", call_id: "c1", ok: true, summary: "s" },
      },
      { name: "card_updated", data: { recommendation_id: "rec_1" } },
    );
    await until(() => onCardUpdated.mock.calls.length === 1);
    stream.close();

    await until(() => panel().localTurns.length === 0);
    expect(onCardUpdated).toHaveBeenCalledTimes(2);
  });

  it("우리 신호가 아닌 AbortError로 스트림이 끝나도 턴을 끝내고 복구한다(보내기가 잠긴 채 남지 않음)", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    const { panel } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    // 모의 서버를 거치면 본문 오류가 다른 오류로 바뀌므로 질문 POST만 fetch에서 직접 응답한다
    let fail: (() => void) | null = null;
    const original = globalThis.fetch;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.method !== "POST") return original(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(": open\r\n\r\n"));
          fail = () => c.error(new DOMException("다른 곳에서 취소", "AbortError"));
        },
      });
      return Promise.resolve(
        new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
      );
    });
    onTestFinished(() => spy.mockRestore());
    typeAndSend(panel, "질문");
    await until(() => fail !== null);

    act(() => fail!());

    await until(() => panel().notice === CHAT_NOTICES.notReceived);
    expect(panel().localTurns).toEqual([]);
    expect(panel().composer).toBe("질문");
    expect(panel().canSend).toBe(true);
  });

  it("복구 폴링 중 언마운트하면 더 읽지 않고 콜백도 부르지 않는다", async () => {
    installPollingTimers();
    seedThreads([{ id: A, messages: A_RECORD }]);
    const { requests } = recordRequests();
    const { panel, onCardUpdated, unmount } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    createMockControls().chat.dropNextStream();
    typeAndSend(panel, "질문");
    await until(() => panel().recoveryStatus === "polling" && countOf(requests, MESSAGES_A) === 2);

    unmount();
    await advance(5_000);

    expect(countOf(requests, MESSAGES_A)).toBe(2);
    expect(onCardUpdated).not.toHaveBeenCalled();
  });
});

describe("실행 중 스레드 열기(스펙 3.7 시작 조건 3, 스펙 해석 메모 15)", () => {
  const FINAL = [
    userMessage("u1"),
    assistantMessage("a1"),
    userMessage("u2"),
    assistantMessage("a2"),
  ];

  /** 실행 중 스레드를 열고 폴링이 끝나 보내기가 열릴 때까지 단계별로 확인한다 */
  async function openRunningThread() {
    installPollingTimers();
    seedThreads([{ id: A, messages: [userMessage("u1")], running: true }]);
    const polls = queueMessages(A, [
      PASS,
      reply(threadMessages([userMessage("u1")], true, A, PATIENT)),
      reply(threadMessages(FINAL, false, A, PATIENT)),
    ]);
    const { requests } = recordRequests();
    const view = renderChatPanel();
    const { panel, onCardUpdated } = view;

    // (1) 초기 잠금: 유효한 입력이 있어도 보내기 막힘, send()는 질문 POST를 보내지 않음
    await until(() => panel().messagesView === "ready" && polls.count() === 2);
    act(() => panel().setComposer("질문"));
    expect(panel().canSend).toBe(false);
    expect(panel().blockNotice).toBe(CHAT_BLOCK.busy);
    act(() => panel().send());
    expect(countOf(requests, POST_QUESTION)).toBe(0);
    expect(panel().composer).toBe("질문");

    // (2) 1초 간격 폴링 GET
    await advance(999);
    expect(countOf(requests, MESSAGES_A)).toBe(2);
    await advance(1);
    await until(() => countOf(requests, MESSAGES_A) === 3);

    // (3) 마지막 응답 뒤 기록 교체와 onCardUpdated 한 번
    await until(() => panel().messages.length === 4);
    expect(panel().messages).toEqual(FINAL);
    expect(onCardUpdated).toHaveBeenCalledTimes(1);

    // (4) 자원 data.running은 여전히 true인 채 보내기가 열림(판정은 서버 스냅샷을 읽는다)
    expect(panel().canSend).toBe(true);
    expect(panel().messageResource.data?.running).toBe(true);
    expect(panel().running).toBe(false);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
    return view;
  }

  it("(5) 다음 질문의 응답 전 네트워크 오류 뒤 복구 기록의 위치 2에 질문이 있으면 수신됨", async () => {
    const { panel } = await openRunningThread();
    failNextQuestion(() => HttpResponse.error());
    queueMessages(A, [
      reply(
        threadMessages([...FINAL, userMessage("질문"), assistantMessage("답")], false, A, PATIENT),
      ),
    ]);

    act(() => panel().send());

    await until(() => panel().messages.length === 6);
    expect(panel().composer).toBe("");
    expect(panel().notice).toBeNull();
  });

  it("(5) 위치 1에만 같은 글자가 있으면 미수신 안내와 입력 유지", async () => {
    const { panel } = await openRunningThread();
    failNextQuestion(() => HttpResponse.error());
    queueMessages(A, [
      reply(
        threadMessages(
          [userMessage("u1"), assistantMessage("a1"), userMessage("질문"), assistantMessage("a2")],
          false,
          A,
          PATIENT,
        ),
      ),
    ]);

    act(() => panel().send());

    await until(() => panel().notice === CHAT_NOTICES.notReceived);
    expect(panel().composer).toBe("질문");
  });

  it("실행 중 열기의 확인 조회가 404면 메시지 조회 404 처리를 한다", async () => {
    seedThreads([
      { id: A, messages: [userMessage("u1")], running: true },
      { id: B, messages: B_RECORD },
    ]);
    queueMessages(A, [PASS, failWith("not_found")]);
    const { panel } = renderChatPanel();

    await until(() => panel().selectedThreadId === B);
    expect(panel().notice).toBe(CHAT_NOTICES.threadNotFound);
    await until(() => panel().messagesView === "ready");
    expect(panel().messages).toEqual(B_RECORD);
    expect(panel().recoveryStatus).toBe("idle");
  });
});

describe("조회 취소", () => {
  function fakeThread(id: string): Thread {
    return { thread_id: id, patient_id: PATIENT, title: "늦은", created_at: "2026-11-20T00:00:00" };
  }

  it("스레드 목록 GET을 붙잡은 채 환자를 바꾸면 그 요청이 취소되고 늦은 응답은 반영되지 않는다", async () => {
    const { held } = holdGet("/api/patients/:id/threads");
    const { panel, rerender, props } = renderChatPanel();
    await until(() => held.length === 1);

    rerender({ ...props, patientId: OTHER_PATIENT });

    expect(held[0]!.signal.aborted).toBe(true);
    await until(() => held.length === 2);
    act(() => held[1]!.pass());
    await until(() => panel().isEmptyThread);
    act(() => held[0]!.respond([fakeThread("thr_late")]));
    await until(() => panel().threads.view === "ready");
    expect(panel().threads.data).toEqual([]);
    expect(panel().selectedThreadId).toBeNull();
  });

  it("스레드 목록 GET을 붙잡은 채 언마운트하면 그 요청이 취소된다", async () => {
    const { held } = holdGet("/api/patients/:id/threads");
    const { unmount } = renderChatPanel();
    await until(() => held.length === 1);

    unmount();

    expect(held[0]!.signal.aborted).toBe(true);
  });

  it("메시지 GET을 붙잡은 채 다른 스레드를 고르면 그 요청이 취소되고 늦은 응답은 반영되지 않는다", async () => {
    seedThreads([
      { id: A, messages: A_RECORD },
      { id: B, messages: B_RECORD },
    ]);
    const { held } = holdGet("/api/threads/:id/messages");
    const { panel } = renderChatPanel();
    await until(() => held.length === 1);

    act(() => panel().selectThread(B));

    expect(held[0]!.signal.aborted).toBe(true);
    await until(() => held.length === 2);
    act(() => held[1]!.pass());
    await until(() => panel().messagesView === "ready");
    act(() => held[0]!.respond(threadMessages([userMessage("늦은 A")], false, A, PATIENT)));
    await act(async () => {});
    expect(panel().messages).toEqual(B_RECORD);
  });

  it.each(["실행 중 열기 폴링", "409 뒤 실행 상태 확인"] as const)(
    "%s GET도 스레드 전환 때 취소되고 폴링이 멈춘다",
    async (scenario) => {
      installPollingTimers();
      const running = scenario === "실행 중 열기 폴링";
      seedThreads([
        { id: A, messages: A_RECORD, running },
        { id: B, messages: B_RECORD },
      ]);
      const { requests } = recordRequests();
      const { held } = holdGet("/api/threads/:id/messages");
      const { panel } = renderChatPanel();
      await until(() => held.length === 1);
      act(() => held[0]!.pass());
      if (!running) {
        await until(() => panel().messagesView === "ready");
        failNextQuestion(() => HttpResponse.json({ detail: "thread_busy" }, { status: 409 }));
        typeAndSend(panel, "질문");
      }
      await until(() => held.length === 2);

      act(() => panel().selectThread(B));

      expect(held[1]!.signal.aborted).toBe(true);
      expect(panel().recoveryStatus).toBe("idle");
      await until(() => held.length === 3);
      act(() => held[2]!.pass());
      await advance(5_000);
      expect(countOf(requests, MESSAGES_A)).toBe(2);
      expect(panel().messages).toEqual(B_RECORD);
    },
  );
});

describe("생성 취소", () => {
  /** 빈 대화에서 첫 질문을 보내고 스레드 생성 POST를 붙잡는다 */
  async function sendFirstWithHeldCreate() {
    const { requests } = recordRequests();
    const view = renderChatPanel();
    await until(() => view.panel().isEmptyThread);
    const holding = holdCreate();
    typeAndSend(view.panel, "첫 질문");
    const created = await holding;
    return { ...view, requests, created };
  }

  /** 붙잡힌 생성을 풀고, 모의 서버가 스레드를 만든 뒤 클라이언트 쪽 후속 처리가 반영될 시간을 준다 */
  async function releaseAndSettle(release: () => void): Promise<void> {
    const before = mockState.get().chat.threads.length;
    release();
    await until(() => mockState.get().chat.threads.length === before + 1);
    await act(async () => {});
  }

  it("첫 질문의 생성 중 환자를 바꾸면 그 요청이 취소되고 늦은 201이 선택·질문 전송으로 이어지지 않는다", async () => {
    const { panel, rerender, props, requests, created } = await sendFirstWithHeldCreate();

    rerender({ ...props, patientId: OTHER_PATIENT });

    expect(created.signal.aborted).toBe(true);
    await releaseAndSettle(created.release);
    await until(() => panel().isEmptyThread);
    expect(panel().selectedThreadId).toBeNull();
    expect(panel().localTurns).toEqual([]);
    expect(panel().notice).toBeNull();
    expect(countOf(requests, POST_QUESTION)).toBe(0);
  });

  it("첫 질문의 생성 중 언마운트하면 그 요청이 취소되고 질문 POST가 나가지 않는다", async () => {
    const { unmount, requests, created } = await sendFirstWithHeldCreate();

    unmount();

    expect(created.signal.aborted).toBe(true);
    await releaseAndSettle(created.release);
    expect(countOf(requests, POST_QUESTION)).toBe(0);
  });

  it("'새 대화' 생성 중 다른 스레드를 고르면 그 요청이 취소되고 늦은 201이 선택을 바꾸지 않는다", async () => {
    seedThreads([
      { id: A, messages: A_RECORD },
      { id: B, messages: B_RECORD },
    ]);
    const { panel } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    const holding = holdCreate();
    act(() => panel().newThread());
    const created = await holding;

    act(() => panel().selectThread(B));

    expect(created.signal.aborted).toBe(true);
    expect(panel().creatingThread).toBe(false);
    await releaseAndSettle(created.release);
    expect(panel().selectedThreadId).toBe(B);
    expect(panel().notice).toBeNull();
    await until(() => panel().messagesView === "ready");
    expect(panel().messages).toEqual(B_RECORD);
  });
});

describe("같은 틱에 도착한 생성 응답(201)", () => {
  /** 빈 대화에서 첫 질문을 보내고 생성 POST가 클라이언트를 떠날 때까지 기다린다 */
  async function firstQuestionAwaitingCreate() {
    const created = holdCreateResponse();
    const host = renderPanelHost(() => created.respond());
    await until(() => host.panel()?.isEmptyThread === true);
    typeAndSend(host.panel, "첫 질문");
    await created.arrived;
    return { ...host, requests: created.fetched };
  }

  it("환자를 바꾸는 커밋과 같은 틱의 201은 질문 POST·이전 환자 스레드 선택으로 이어지지 않는다", async () => {
    const { panel, switchPatient, requests } = await firstQuestionAwaitingCreate();

    switchPatient(OTHER_PATIENT);

    await until(() => panel().threads.view === "ready" && panel().isEmptyThread);
    await act(async () => {});
    expect(panel().selectedThreadId).toBeNull();
    expect(panel().localTurns).toEqual([]);
    expect(countOf(requests, POST_QUESTION)).toBe(0);
  });

  it("언마운트하는 커밋과 같은 틱의 201은 질문 POST로 이어지지 않는다", async () => {
    const { hide, committed, requests } = await firstQuestionAwaitingCreate();

    hide();

    await until(() => committed() === 1);
    await act(async () => {});
    expect(countOf(requests, POST_QUESTION)).toBe(0);
  });
});

describe("질문 스트림 중 전환·언마운트", () => {
  it("스레드를 바꾸면 진행 중 질문 요청을 취소하고 늦은 이벤트를 버리며 복구하지 않는다", async () => {
    seedThreads([
      { id: A, messages: A_RECORD },
      { id: B, messages: B_RECORD },
    ]);
    const { requests } = recordRequests();
    const { panel, onCardUpdated } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    const streaming = holdChatStream();
    typeAndSend(panel, "질문");
    const stream = await streaming;

    act(() => panel().selectThread(B));

    expect(stream.signal.aborted).toBe(true);
    stream.push(token("늦은"), { name: "card_updated", data: { recommendation_id: "r" } });
    await until(() => panel().messagesView === "ready");
    expect(panel().localTurns).toEqual([]);
    expect(panel().messages).toEqual(B_RECORD);
    expect(panel().notice).toBeNull();
    expect(onCardUpdated).not.toHaveBeenCalled();
    expect(panel().recoveryStatus).toBe("idle");
    expect(countOf(requests, MESSAGES_A)).toBe(1);
  });

  it("언마운트하면 진행 중 질문 요청을 취소한다", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    const { panel, unmount } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    const streaming = holdChatStream();
    typeAndSend(panel, "질문");
    const stream = await streaming;

    unmount();

    expect(stream.signal.aborted).toBe(true);
  });

  it("환자를 바꾸면 진행 중 질문 요청을 취소하고 이전 환자의 기록·턴을 같은 렌더에서 지운다", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    const { panel, rerender, props } = renderChatPanel();
    await until(() => panel().messagesView === "ready");
    const streaming = holdChatStream();
    typeAndSend(panel, "질문");
    const stream = await streaming;

    rerender({ ...props, patientId: OTHER_PATIENT });

    expect(panel().messages).toEqual([]);
    expect(panel().localTurns).toEqual([]);
    expect(panel().selectedThreadId).toBeNull();
    expect(stream.signal.aborted).toBe(true);
  });
});
