// 대화 패널 상태 훅 테스트 ② 스트림 전 오류·실행 상태 확인·메시지 조회 404·입력 막기(대화 스펙 3.4 전환 표,
// 3.6 '오류'·'실행 상태 확인'·'질문 수신 판별'·'막기', 3.7 절차 3·4, 스펙 해석 메모 2·14·15·16).
// 1초 간격 폴링이 필요한 사례는 가짜 타이머로 진행한다(`advance`). 그 밖에는 실제 타이머와 `until`로 기다린다.
import { act } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import type { Thread, ThreadMessage } from "../../api/threads";
import { detailResponse, errorResponse } from "../../mocks/errorHandlers";
import { mockState } from "../../mocks/state";
import { assistantMessage, threadMessages, token, userMessage } from "../../test/chat";
import {
  A,
  A_RECORD,
  advance,
  B,
  B_RECORD,
  countOf,
  errorNextQuestion,
  expectReselectedB,
  failNextQuestion,
  failWith,
  gated,
  holdChatStream,
  installPollingTimers,
  MESSAGES_A,
  PASS,
  PATIENT,
  queueMessages,
  renderChatPanel,
  reply,
  seedThreads,
  typeAndSend,
  until,
  type MessagesStep,
  type SeedThread,
} from "../../test/chatPanel";
import { deferred } from "../../test/deferred";
import { holdGet, recordRequests } from "../../test/heldRequests";
import { server } from "../../mocks/server";
import { CHAT_BLOCK, CHAT_NOTICES } from "./messages";

const C = "thr_c";

/** A(가장 최근, 기록 `seed`)와 `extra`(기본: B)를 준비하고 A를 연다 */
async function openA(
  seed: readonly ThreadMessage[] = A_RECORD,
  extra: readonly SeedThread[] = [{ id: B, messages: B_RECORD }],
) {
  seedThreads([{ id: A, messages: seed }, ...extra]);
  const { requests } = recordRequests();
  const view = renderChatPanel();
  await until(() => view.panel().selectedThreadId === A && view.panel().messagesView === "ready");
  return { ...view, requests };
}

describe("스트림 전 오류 표", () => {
  it.each([
    ["422", () => detailResponse(422, [{ type: "string_too_long" }]), CHAT_NOTICES.invalid],
    ["503 shutting_down", () => detailResponse(503, "shutting_down"), CHAT_NOTICES.shuttingDown],
  ])(
    "%s: 마지막 턴을 빼고 질문을 입력칸에 되돌리고 안내한다. 복구하지 않는다",
    async (_, response, notice) => {
      const { panel, requests } = await openA();
      failNextQuestion(response);

      typeAndSend(panel, "질문");

      await until(() => panel().notice === notice);
      expect(panel().composer).toBe("질문");
      expect(panel().localTurns).toEqual([]);
      expect(panel().receiptBase).toEqual({ kind: "known", userCount: 1 });
      expect(panel().recoveryStatus).toBe("idle");
      expect(panel().canSend).toBe(true);
      expect(countOf(requests, MESSAGES_A)).toBe(1);
    },
  );

  it("질문 POST 404: 안내, 입력 유지, 목록 재조회 뒤 404가 아닌 첫 스레드로 바꾼다", async () => {
    const { panel, requests } = await openA();
    failNextQuestion(() => errorResponse("not_found"));

    typeAndSend(panel, "질문");

    await expectReselectedB(panel, requests);
    expect(panel().composer).toBe("질문");
    await until(() => panel().messages.length === 2 && panel().messages[0]!.text === "b1");
  });

  it("스레드 목록 404는 '환자를 찾을 수 없습니다.'이고 보내기를 막는다", async () => {
    const { panel } = renderChatPanel({ patientId: "NS99" });

    await until(() => panel().threads.view === "not_found");
    expect(panel().notice).toBe(CHAT_NOTICES.patientNotFound);
    act(() => panel().setComposer("질문"));
    expect(panel().canSend).toBe(false);
  });

  it("스레드 생성 404는 '환자를 찾을 수 없습니다.'이고 질문을 입력칸에 되돌린다", async () => {
    server.use(http.post("/api/patients/:id/threads", () => errorResponse("not_found")));
    const { panel } = renderChatPanel();
    await until(() => panel().isEmptyThread);

    typeAndSend(panel, "첫 질문");

    await until(() => panel().notice === CHAT_NOTICES.patientNotFound);
    expect(panel().composer).toBe("첫 질문");
    expect(panel().localTurns).toEqual([]);
  });
});

describe("응답 전 네트워크 오류·5xx", () => {
  it.each([
    ["네트워크 오류", () => HttpResponse.error()],
    ["500", () => errorResponse("server")],
    ["원인 없는 503", () => detailResponse(503, "unavailable")],
  ])("%s: 안내 + 복구, 기록에 질문이 없으면 미수신 안내와 입력 유지", async (_, response) => {
    const { panel } = await openA();
    const gate = deferred<MessagesStep>();
    failNextQuestion(response);
    queueMessages(A, [gated(gate)]);

    typeAndSend(panel, "질문");

    await until(() => panel().notice === CHAT_NOTICES.unreachable);
    expect(panel().localTurns).toMatchObject([{ question: "질문", phase: "recovering" }]);
    expect(panel().composer).toBe("질문");
    expect(panel().canSend).toBe(false);
    gate.resolve(PASS);
    await until(() => panel().notice === CHAT_NOTICES.notReceived);
    expect(panel().composer).toBe("질문");
    expect(panel().localTurns).toEqual([]);
    expect(panel().messages).toEqual(A_RECORD);
  });

  it("복구 기록의 기대 위치에 질문이 있으면 수신됨이다(입력칸 비움, 안내 없음)", async () => {
    const { panel } = await openA();
    failNextQuestion(() => HttpResponse.error());
    queueMessages(A, [
      reply(
        threadMessages(
          [...A_RECORD, userMessage("질문"), assistantMessage("답")],
          false,
          A,
          PATIENT,
        ),
      ),
    ]);

    typeAndSend(panel, "질문");

    await until(() => panel().messages.length === 4);
    expect(panel().composer).toBe("");
    expect(panel().notice).toBeNull();
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
  });
});

describe("409 뒤 실행 상태 확인(409 모드)", () => {
  /** 다른 탭이 질문 두 개를 더 남긴 기록(user 3개) */
  const OTHER_TAB = [
    ...A_RECORD,
    userMessage("다른 탭 1"),
    assistantMessage("다른 답 1"),
    userMessage("다른 탭 2"),
    assistantMessage("다른 답 2"),
  ];

  /** 앞선 done 턴 하나를 만든 뒤 409로 끝나는 질문을 보낸다 */
  async function conflictAfterDoneTurn(steps: readonly MessagesStep[], rest?: MessagesStep) {
    const view = await openA();
    const { panel } = view;
    typeAndSend(panel, "앞 질문");
    await until(() => panel().localTurns[0]?.phase === "done");
    failNextQuestion(() => detailResponse(409, "thread_busy"));
    queueMessages(A, steps, rest);
    typeAndSend(panel, "질문");
    return view;
  }

  it("running = false: 기록 교체, 로컬 턴 비움, 입력 유지, 409 안내 지움, 보내기 열림, onCardUpdated 한 번, 다음 판별은 갱신된 기록 기준", async () => {
    const gate = deferred<MessagesStep>();
    const { panel, onCardUpdated } = await conflictAfterDoneTurn([gated(gate)]);

    await until(() => panel().notice === CHAT_NOTICES.threadBusy);
    expect(panel().localTurns).toMatchObject([{ question: "앞 질문", phase: "done" }]);
    expect(panel().composer).toBe("질문");
    expect(panel().receiptBase).toEqual({ kind: "unknown" });
    expect(panel().canSend).toBe(false);
    gate.resolve(reply(threadMessages(OTHER_TAB, false, A, PATIENT)));

    await until(() => panel().canSend);
    expect(panel().messages).toEqual(OTHER_TAB);
    expect(panel().localTurns).toEqual([]);
    expect(panel().composer).toBe("질문");
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 3 });
    expect(panel().notice).toBeNull();
    expect(onCardUpdated).toHaveBeenCalledTimes(1);

    // 다음 질문의 기대 위치는 갱신된 기준 수(user 3개 뒤, 위치 3)다
    failNextQuestion(() => HttpResponse.error());
    queueMessages(A, [
      reply(
        threadMessages(
          [...OTHER_TAB, userMessage("질문"), assistantMessage("답")],
          false,
          A,
          PATIENT,
        ),
      ),
    ]);
    act(() => panel().send());
    await until(() => panel().messages.length === 8);
    expect(panel().composer).toBe("");
    expect(panel().notice).toBeNull();
  });

  it("running = true → false: 그동안 막기 안내와 보내기 막힘, onCardUpdated는 완료 때 정확히 한 번", async () => {
    installPollingTimers();
    const { panel, onCardUpdated } = await conflictAfterDoneTurn([
      reply(threadMessages([...A_RECORD, userMessage("다른 탭")], true, A, PATIENT)),
      reply(threadMessages(OTHER_TAB, false, A, PATIENT)),
    ]);

    await until(() => panel().blockNotice === CHAT_BLOCK.busy);
    expect(panel().canSend).toBe(false);
    expect(onCardUpdated).not.toHaveBeenCalled();
    await advance(1_000);

    await until(() => panel().canSend);
    expect(panel().messages).toEqual(OTHER_TAB);
    expect(panel().localTurns).toEqual([]);
    expect(panel().blockNotice).toBeNull();
    expect(onCardUpdated).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["500", "running = true", "server", true],
    ["500", "running = false", "server", false],
    ["네트워크 오류", "running = true", "network", true],
    ["네트워크 오류", "running = false", "network", false],
  ] as const)(
    "확인 조회 %s 뒤 재시도가 %s: 자원에 데이터가 있어도 보내기 막힘, 결과대로 폴링·반영",
    async (_, __, kind, runningFirst) => {
      installPollingTimers();
      const next = runningFirst
        ? [
            reply(threadMessages(A_RECORD, true, A, PATIENT)),
            reply(threadMessages(OTHER_TAB, false, A, PATIENT)),
          ]
        : [reply(threadMessages(OTHER_TAB, false, A, PATIENT))];
      const { panel } = await conflictAfterDoneTurn([failWith(kind), ...next]);

      await until(() => panel().recoveryStatus === "retrying");
      expect(panel().messageResource.view).toBe("ready");
      expect(panel().canSend).toBe(false);
      expect(panel().composer).toBe("질문");
      await advance(1_000);
      if (runningFirst) {
        await until(() => panel().recoveryStatus === "polling" && panel().blockNotice !== null);
        expect(panel().canSend).toBe(false);
        await advance(1_000);
      }

      await until(() => panel().canSend);
      expect(panel().messages).toEqual(OTHER_TAB);
    },
  );

  describe("상한까지 실패한 뒤 '다시 확인'", () => {
    async function timedOut() {
      installPollingTimers();
      const view = await conflictAfterDoneTurn([], failWith("server"));
      await until(() => view.panel().recoveryStatus === "retrying");
      await advance(150_000);
      await until(() => view.panel().recoveryStatus === "timed_out");
      // 상한 안내는 화면이 recoveryStatus로 보이고, 막기 안내는 비운다
      expect(view.panel().blockNotice).toBeNull();
      expect(view.panel().liveStatus).toBeNull();
      expect(view.panel().canSend).toBe(false);
      return view;
    }

    it("응답이 running = true면 폴링을 잇는다", async () => {
      const { panel } = await timedOut();
      queueMessages(A, [reply(threadMessages(A_RECORD, true, A, PATIENT))]);

      act(() => panel().recheck());

      await until(() => panel().blockNotice === CHAT_BLOCK.busy);
      expect(panel().recoveryStatus).toBe("polling");
      expect(panel().canSend).toBe(false);
    });

    it("앞서 running = true를 받았어도 '다시 확인'의 첫 응답 전에는 막기 안내를 지운다", async () => {
      installPollingTimers();
      const view = await conflictAfterDoneTurn(
        [reply(threadMessages(A_RECORD, true, A, PATIENT))],
        failWith("server"),
      );
      const { panel } = view;
      await until(() => panel().blockNotice === CHAT_BLOCK.busy);
      await advance(150_000);
      await until(() => panel().recoveryStatus === "timed_out");
      queueMessages(A, [gated(deferred<MessagesStep>())]);

      act(() => panel().recheck());

      expect(panel().recoveryStatus).toBe("polling");
      expect(panel().blockNotice).toBeNull();
      expect(panel().canSend).toBe(false);
    });

    it("응답이 running = false면 기록을 반영하고 보내기를 연다", async () => {
      const { panel } = await timedOut();
      queueMessages(A, [reply(threadMessages(OTHER_TAB, false, A, PATIENT))]);

      act(() => panel().recheck());

      await until(() => panel().canSend);
      expect(panel().messages).toEqual(OTHER_TAB);
      expect(panel().blockNotice).toBeNull();
    });
  });

  it("확인 조회 404 뒤 목록 재조회도 실패하면 안내를 두고 보내기를 풀어 둔다(잠긴 채 두지 않음)", async () => {
    const view = await openA();
    const { panel } = view;
    typeAndSend(panel, "앞 질문");
    await until(() => panel().localTurns[0]?.phase === "done");
    failNextQuestion(() => detailResponse(409, "thread_busy"));
    queueMessages(A, [failWith("not_found")]);
    server.use(
      http.get("/api/patients/:id/threads", () => errorResponse("server"), { once: true }),
    );

    typeAndSend(panel, "질문");

    await until(() => panel().threads.refreshError);
    await until(() => panel().canSend);
    expect(panel().notice).toBe(CHAT_NOTICES.threadNotFound);
    expect(panel().selectedThreadId).toBe(A);
    expect(panel().composer).toBe("질문");
    expect(panel().recoveryStatus).toBe("idle");
    expect(panel().blockNotice).toBeNull();
  });

  it("확인 조회 404: 메시지 조회 404 처리(목록 재조회·첫 항목 선택, 입력 유지)", async () => {
    const { panel, requests } = await conflictAfterDoneTurn([failWith("not_found")]);

    await expectReselectedB(panel, requests);
    expect(panel().composer).toBe("질문");
  });
});

describe("error 뒤 실행 상태 확인(기준 수 모드)", () => {
  /** A를 열고 `error`로 끝나는 질문을 보낸다. `waitForError`면 오류 턴이 보일 때까지 기다린다 */
  async function errorTurn(
    steps: readonly MessagesStep[],
    seed: readonly ThreadMessage[] = A_RECORD,
    waitForError = true,
  ) {
    const view = await openA(seed);
    errorNextQuestion([token("부분")], "오류 문장");
    queueMessages(A, steps);
    typeAndSend(view.panel, "질문");
    if (waitForError) await until(() => view.panel().localTurns[0]?.phase === "error");
    return view;
  }

  it("error → running = true → running = false: 첫 응답 뒤 질문 POST 0건, 마지막 응답 뒤 오류 턴이 보이고 다음 판별은 갱신된 기준 수", async () => {
    installPollingTimers();
    const errored = [...A_RECORD, userMessage("질문")];
    const { panel, requests, onCardUpdated } = await errorTurn([
      reply(threadMessages(errored, true, A, PATIENT)),
      reply(threadMessages(errored, false, A, PATIENT)),
    ]);
    const errorTurnValue = panel().localTurns[0];
    expect(errorTurnValue).toMatchObject({
      phase: "error",
      errorMessage: "오류 문장",
      parts: [{ kind: "text", text: "부분" }],
    });

    await until(() => panel().blockNotice === CHAT_BLOCK.busy);
    typeAndSend(panel, "다음");
    expect(panel().canSend).toBe(false);
    expect(countOf(requests, "POST")).toBe(1);
    expect(onCardUpdated).not.toHaveBeenCalled();
    expect(panel().localTurns).toEqual([errorTurnValue]);
    await advance(1_000);

    await until(() => panel().canSend);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
    expect(panel().localTurns).toEqual([errorTurnValue]);
    expect(panel().messages).toEqual(A_RECORD);
    expect(onCardUpdated).toHaveBeenCalledTimes(1);

    failNextQuestion(() => HttpResponse.error());
    queueMessages(A, [
      reply(
        threadMessages(
          [...errored, userMessage("다음"), assistantMessage("답")],
          false,
          A,
          PATIENT,
        ),
      ),
    ]);
    act(() => panel().send());
    await until(() => panel().localTurns.length === 0);
    expect(panel().composer).toBe("");
    expect(panel().notice).toBeNull();
  });

  it("저장되지 않은 오류 턴(회귀): 복구 전까지 A의 오류 턴이 보이고, 복구 뒤 B가 위치 0에서 수신된다", async () => {
    const gate = deferred<MessagesStep>();
    const { panel } = await errorTurn(
      [reply(threadMessages([], false, A, PATIENT)), gated(gate)],
      [],
    );
    await until(() => panel().canSend === false && panel().receiptBase.kind === "known");
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 0 });

    failNextQuestion(() => HttpResponse.error());
    typeAndSend(panel, "B");
    await until(() => panel().notice === CHAT_NOTICES.unreachable);
    expect(panel().localTurns).toMatchObject([
      { question: "질문", phase: "error", errorMessage: "오류 문장" },
      { question: "B", phase: "recovering" },
    ]);
    expect(panel().localTurns[0]!.parts).toEqual([{ kind: "text", text: "부분" }]);
    gate.resolve(
      reply(threadMessages([userMessage("B"), assistantMessage("b 답")], false, A, PATIENT)),
    );

    await until(() => panel().localTurns.length === 0);
    expect(panel().composer).toBe("");
    expect(panel().notice).toBeNull();
    expect(panel().messages).toEqual([userMessage("B"), assistantMessage("b 답")]);
  });

  it("확인 조회 500 → 자동 재시도 running = false: 그동안 보내기 막힘, 기록·로컬 턴은 그대로, 재시도 뒤 열림", async () => {
    installPollingTimers();
    const { panel } = await errorTurn([
      failWith("server"),
      reply(threadMessages([...A_RECORD, userMessage("질문")], false, A, PATIENT)),
    ]);
    const turns = panel().localTurns;

    await until(() => panel().recoveryStatus === "retrying");
    act(() => panel().setComposer("다음"));
    expect(panel().canSend).toBe(false);
    expect(panel().messages).toEqual(A_RECORD);
    expect(panel().localTurns).toEqual(turns);
    await advance(1_000);

    await until(() => panel().canSend);
    expect(panel().localTurns).toEqual(turns);
    expect(panel().receiptBase).toEqual({ kind: "known", userCount: 2 });
  });

  it("확인 조회 404: 목록 재조회·첫 항목 선택", async () => {
    const { panel, requests } = await errorTurn([failWith("not_found")], A_RECORD, false);

    await expectReselectedB(panel, requests);
  });
});

describe("메시지 조회 404(스레드 열기)", () => {
  it("안내, 입력 유지, 목록 재조회 뒤 404가 아닌 첫 스레드로 바꾼다", async () => {
    seedThreads([
      { id: A, messages: A_RECORD },
      { id: B, messages: B_RECORD },
    ]);
    const gate = deferred<MessagesStep>();
    queueMessages(A, [gated(gate)]);
    const { requests } = recordRequests();
    const { panel } = renderChatPanel();
    await until(() => panel().selectedThreadId === A);
    act(() => panel().setComposer("쓰던 질문"));

    gate.resolve(failWith("not_found"));

    await expectReselectedB(panel, requests);
    expect(panel().composer).toBe("쓰던 질문");
    await until(() => panel().messagesView === "ready");
    expect(panel().messages).toEqual(B_RECORD);
  });

  it("다시 읽은 목록에 다른 스레드가 없으면 빈 대화다", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    queueMessages(A, [failWith("not_found")]);
    const { panel } = renderChatPanel();

    await until(() => panel().isEmptyThread);
    expect(panel().notice).toBe(CHAT_NOTICES.threadNotFound);
    expect(panel().selectedThreadId).toBeNull();
  });
});

describe("404 뒤 선택 보존(스펙 해석 메모 16)", () => {
  it("목록 재조회가 늦는 동안 B를 고르면, 첫 항목이 C인 목록이 와도 선택·기록·입력이 그대로다", async () => {
    seedThreads([
      { id: A, messages: A_RECORD },
      { id: B, messages: B_RECORD },
      { id: C, messages: [userMessage("c")] },
    ]);
    queueMessages(A, [failWith("not_found")]);
    const { held } = holdGet("/api/patients/:id/threads");
    const { requests } = recordRequests();
    const { panel } = renderChatPanel();
    await until(() => held.length === 1);
    act(() => held[0]!.pass());
    await until(() => held.length === 2);

    act(() => panel().selectThread(B));
    await until(() => panel().messagesView === "ready");
    act(() => panel().setComposer("B에 쓰는 질문"));
    const before = panel();
    const threads = mockState.get().chat.threads;
    const byId = (id: string): Thread => threads.find((t) => t.thread_id === id)!;
    act(() => held[1]!.respond([byId(C), byId(A), byId(B)]));

    await until(() => panel().threads.data?.[0]?.thread_id === C);
    expect(panel().selectedThreadId).toBe(B);
    expect(panel().messages).toBe(before.messages);
    expect(panel().composer).toBe("B에 쓰는 질문");
    expect(panel().canSend).toBe(before.canSend);
    expect(panel().canSend).toBe(true);
    expect(countOf(requests, `GET /api/threads/${C}/messages`)).toBe(0);
  });
});

describe("입력 막기", () => {
  it("로컬 턴이 sending·streaming이면 보내기가 막힌다", async () => {
    const { panel } = await openA();
    const streaming = holdChatStream();
    typeAndSend(panel, "질문");
    const stream = await streaming;
    act(() => panel().setComposer("다음"));
    expect(panel().canSend).toBe(false);

    stream.push(token("답"));
    await until(() => panel().localTurns[0]?.phase === "streaming");
    expect(panel().canSend).toBe(false);
    stream.close();
  });

  it("스레드 목록을 읽는 중에는 보내기가 막힌다", async () => {
    const { held } = holdGet("/api/patients/:id/threads");
    const { panel } = renderChatPanel();
    await until(() => held.length === 1);

    act(() => panel().setComposer("질문"));

    expect(panel().canSend).toBe(false);
    expect(panel().threads.view).toBe("loading");
  });

  it("서버 스냅샷이 running = true면 막기 안내와 함께 보내기가 막힌다", async () => {
    installPollingTimers();
    seedThreads([{ id: A, messages: [userMessage("q")], running: true }]);
    const { panel } = renderChatPanel();
    await until(() => panel().messagesView === "ready");

    act(() => panel().setComposer("질문"));

    expect(panel().running).toBe(true);
    expect(panel().canSend).toBe(false);
    expect(panel().blockNotice).toBe(CHAT_BLOCK.busy);
  });
});

describe("조회 실패", () => {
  it("스레드 목록 조회의 그 밖의 실패는 unreachable이고 다시 시도로 읽는다", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    server.use(
      http.get("/api/patients/:id/threads", () => errorResponse("server"), { once: true }),
    );
    const { panel } = renderChatPanel();

    await until(() => panel().threads.view === "unreachable");
    act(() => panel().setComposer("질문"));
    expect(panel().canSend).toBe(false);
    await act(async () => {
      await panel().threads.refetch();
    });

    await until(() => panel().messagesView === "ready");
    expect(panel().selectedThreadId).toBe(A);
  });

  it("메시지 조회의 그 밖의 실패는 unreachable이고 다시 시도로 연다", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    queueMessages(A, [failWith("server")]);
    const { panel } = renderChatPanel();

    await until(() => panel().messagesView === "unreachable");
    act(() => panel().setComposer("질문"));
    expect(panel().canSend).toBe(false);
    await act(async () => {
      await panel().messageResource.refetch();
    });

    await until(() => panel().messagesView === "ready");
    expect(panel().messages).toEqual(A_RECORD);
    expect(panel().canSend).toBe(true);
  });
});
