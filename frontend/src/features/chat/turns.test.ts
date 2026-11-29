// 턴 목록 전환·수신 기준 수·질문 수신 판별(대화 스펙 3.4 전환 표, 3.6 '실행 상태 확인'·'질문 수신 판별', D7)
import type { ChatStreamResult } from "../../api/chatEvents";
import type { ThreadMessage } from "../../api/threads";
import {
  DONE,
  DROPPED,
  assistantMessage as assistant,
  cardUpdated,
  streamError,
  threadMessages as response,
  token,
  toolStart,
  userMessage as user,
} from "../../test/chat";
import type { ProgressEvent } from "./chatReducer";
import {
  applyBaseConfirmation,
  applyTurnEvents,
  canSendWithBase,
  composerAfterReceipt,
  dropLastTurn,
  finishLastTurn,
  isReceived,
  replaceWithServerRecord,
  sendQuestion,
  startCreatedThread,
  type ChatTurnsState,
} from "./turns";

/** 기록 `[user 첫 질문, assistant 답]`을 연 상태 (기준 수 1) */
function openedWithOneTurn(): ChatTurnsState {
  return replaceWithServerRecord(response([user("첫 질문"), assistant("답")]));
}

/** `openedWithOneTurn()`에서 질문을 보내고 이벤트를 반영한 뒤 `result`로 끝낸 상태 */
function afterFirstTurn(
  result: ChatStreamResult,
  events: readonly ProgressEvent[] = [token("a1")],
  question = "q1",
): ChatTurnsState {
  const streamed = applyTurnEvents(sendQuestion(openedWithOneTurn(), question), events).state;
  return finishLastTurn(streamed, result);
}

describe("서버 기록으로 통째로 바꿈 (replaceWithServerRecord)", () => {
  // 스레드 열기·409 뒤 running = false 반영·복구 완료가 모두 이 전환이다. 앞 상태(로컬 턴·기준 수)는
  // 의도적으로 보지 않는다(D7: 서버 기록과 로컬 턴을 짝짓지 않고 통째로 바꾼다).
  it.each([
    ["열기: user 2개", [user("a"), assistant("b"), user("c"), assistant("d")], false, 2],
    ["열기: 빈 기록", [], false, 0],
    ["409 뒤: 다른 탭 질문 포함 user 3개", [user("a"), user("b"), user("c")], false, 3],
    ["복구 완료: user 2개", [user("q1"), assistant("a1"), user("q2"), assistant("a2")], false, 2],
    ["실행 중 열기", [user("a")], true, null],
  ] as const)("%s", (_label, messages, running, userCount) => {
    const record = response([...messages], running);

    const state = replaceWithServerRecord(record);

    expect(state.snapshot).toEqual({ messages: record.messages, running });
    expect(state.localTurns).toEqual([]);
    expect(state.receiptBase).toEqual(
      userCount === null ? { kind: "unknown" } : { kind: "known", userCount },
    );
  });
});

describe("startCreatedThread", () => {
  it("빈 스냅샷·빈 로컬 턴·기준 수 known 0", () => {
    expect(startCreatedThread()).toEqual({
      snapshot: { messages: [], running: false },
      localTurns: [],
      receiptBase: { kind: "known", userCount: 0 },
    });
  });
});

describe("질문을 보냄 (sendQuestion)", () => {
  it("sending 턴을 끝에 더하고 스냅샷·기준 수는 참조까지 그대로다", () => {
    const prev = openedWithOneTurn();

    const next = sendQuestion(prev, "둘째 질문");

    expect(next.localTurns).toEqual([{ question: "둘째 질문", parts: [], phase: "sending" }]);
    expect(next.snapshot).toBe(prev.snapshot);
    expect(next.receiptBase).toBe(prev.receiptBase);
  });
});

describe("진행 이벤트 반영 (applyTurnEvents)", () => {
  it("card_updated가 있으면 알림을 요구한다", () => {
    const prev = sendQuestion(openedWithOneTurn(), "q");

    expect(applyTurnEvents(prev, [toolStart("c1"), cardUpdated]).notifyCardUpdated).toBe(true);
    expect(applyTurnEvents(prev, [token("a")]).notifyCardUpdated).toBe(false);
  });

  it("이벤트는 마지막 턴에만 반영하고 앞 턴 객체·스냅샷·기준 수의 참조가 같다", () => {
    const prev = sendQuestion(afterFirstTurn(DONE), "q2");

    const { state } = applyTurnEvents(prev, [token("a2")]);

    expect(state.localTurns[0]).toBe(prev.localTurns[0]);
    expect(state.localTurns[1]).toMatchObject({ question: "q2", phase: "streaming" });
    expect(state.snapshot).toBe(prev.snapshot);
    expect(state.receiptBase).toBe(prev.receiptBase);
  });

  it("묶어 반영한 결과가 하나씩 반영한 결과와 같다", () => {
    const prev = sendQuestion(openedWithOneTurn(), "q");
    const events = [token("a"), toolStart("c1"), cardUpdated, token("b")];

    const batched = applyTurnEvents(prev, events).state;
    const each = events.reduce((s, e) => applyTurnEvents(s, [e]).state, prev);

    expect(batched).toEqual(each);
  });

  const lateEvents = [token("늦은"), cardUpdated];

  it.each([
    ["로컬 턴 없음", () => openedWithOneTurn(), lateEvents],
    ["마지막 턴 done", () => afterFirstTurn(DONE), lateEvents],
    ["마지막 턴 error", () => afterFirstTurn(streamError()), lateEvents],
    ["빈 이벤트 목록", () => sendQuestion(openedWithOneTurn(), "q"), []],
  ])("%s이면 상태를 그대로 돌려준다", (_label, build, events) => {
    const prev = build();

    const result = applyTurnEvents(prev, events);

    expect(result.state).toBe(prev);
    expect(result.notifyCardUpdated).toBe(false);
  });
});

describe("턴 끝 (finishLastTurn)", () => {
  it("done: 마지막 턴만 done으로 바뀌고 기준 수 +1", () => {
    const prev = applyTurnEvents(sendQuestion(openedWithOneTurn(), "q"), [token("답")]).state;

    const state = finishLastTurn(prev, DONE);

    expect(state.localTurns).toHaveLength(1);
    expect(state.localTurns[0]).toMatchObject({
      phase: "done",
      parts: [{ kind: "text", text: "답" }],
    });
    expect(state.receiptBase).toEqual({ kind: "known", userCount: 2 });
    expect(state.snapshot).toBe(prev.snapshot);
  });

  it("done을 두 번 반영해도 기준 수는 한 번만 +1", () => {
    const once = afterFirstTurn(DONE);

    const twice = finishLastTurn(once, DONE);

    expect(twice).toBe(once);
    expect(twice.receiptBase).toEqual({ kind: "known", userCount: 2 });
  });

  it("기준 수가 unknown이면 done 뒤에도 unknown이다", () => {
    const opened = replaceWithServerRecord(response([user("a")], true));

    const state = finishLastTurn(sendQuestion(opened, "q"), DONE);

    expect(state.localTurns[0]).toMatchObject({ phase: "done" });
    expect(state.receiptBase).toEqual({ kind: "unknown" });
  });

  it("error: 마지막 턴이 error로 남고 기준 수 unknown", () => {
    const state = afterFirstTurn(streamError(), [token("부분")]);

    expect(state.localTurns[0]).toMatchObject({ phase: "error", errorMessage: "실패" });
    expect(state.receiptBase).toEqual({ kind: "unknown" });
  });

  it("dropped: 마지막 턴만 recovering으로 바꾸고 기준 수·스냅샷 그대로", () => {
    const prev = applyTurnEvents(sendQuestion(afterFirstTurn(DONE), "q2"), [token("부분")]).state;

    const next = finishLastTurn(prev, DROPPED);

    expect(next.localTurns[0]).toBe(prev.localTurns[0]);
    expect(next.localTurns[1]).toMatchObject({
      phase: "recovering",
      parts: [{ kind: "text", text: "부분" }],
    });
    expect(next.receiptBase).toBe(prev.receiptBase);
    expect(next.snapshot).toBe(prev.snapshot);
  });

  it("error 턴에 dropped를 반영해도 그대로다(오류 턴의 phase를 바꾸지 않음, 스펙 3.7 절차 1)", () => {
    const prev = afterFirstTurn(streamError());

    expect(finishLastTurn(prev, DROPPED)).toBe(prev);
  });

  it("로컬 턴이 없으면 상태를 그대로 돌려준다", () => {
    const prev = openedWithOneTurn();

    expect(finishLastTurn(prev, DONE)).toBe(prev);
  });
});

describe("스트림 전 실패 (dropLastTurn)", () => {
  it.each([
    ["rejected (422·404·503)", "rejected", { kind: "known", userCount: 2 }],
    ["thread_busy (409)", "thread_busy", { kind: "unknown" }],
  ] as const)("%s: 마지막 턴만 빠지고 기준 수가 정해진 대로 바뀐다", (_label, reason, base) => {
    const prev = sendQuestion(afterFirstTurn(DONE), "q2");

    const next = dropLastTurn(prev, reason);

    expect(next.localTurns).toHaveLength(1);
    expect(next.localTurns[0]).toBe(prev.localTurns[0]);
    expect(next.receiptBase).toEqual(base);
    expect(next.snapshot).toBe(prev.snapshot);
  });

  it("rejected는 기준 수 객체의 참조를 그대로 둔다", () => {
    const prev = sendQuestion(afterFirstTurn(DONE), "q2");

    expect(dropLastTurn(prev, "rejected").receiptBase).toBe(prev.receiptBase);
  });
});

describe("기준 수 모드 확인 응답 (applyBaseConfirmation)", () => {
  it("running = false면 기준 수만 응답 user 수로 정하고 스냅샷·로컬 턴은 참조까지 그대로다", () => {
    const prev = afterFirstTurn(streamError(), [token("부분")], "q");

    const next = applyBaseConfirmation(
      prev,
      response([user("첫 질문"), assistant("답"), user("q")]),
    );

    expect(next.receiptBase).toEqual({ kind: "known", userCount: 2 });
    expect(next.snapshot).toBe(prev.snapshot);
    expect(next.localTurns).toBe(prev.localTurns);
    expect(next.localTurns[0]).toMatchObject({ phase: "error" });
  });
});

describe("연속 질문", () => {
  it("done 뒤 다음 질문: 앞 턴이 그대로 남고 참조가 같다", () => {
    const afterDone = afterFirstTurn(DONE);

    const next = sendQuestion(afterDone, "q2");

    expect(next.localTurns).toHaveLength(2);
    expect(next.localTurns[0]).toBe(afterDone.localTurns[0]);
    expect(next.receiptBase).toEqual({ kind: "known", userCount: 2 });
  });

  it("error 뒤(확인 끝) 다음 질문: error 턴이 그대로 남고 참조가 같다", () => {
    const afterError = afterFirstTurn(streamError());
    const confirmed = applyBaseConfirmation(
      afterError,
      response([user("첫 질문"), assistant("답")]),
    );

    const streamed = applyTurnEvents(sendQuestion(confirmed, "q2"), [token("a2")]).state;
    const next = finishLastTurn(streamed, DONE);

    expect(next.localTurns[0]).toBe(afterError.localTurns[0]);
    expect(next.localTurns[0]).toMatchObject({ phase: "error", errorMessage: "실패" });
    expect(next.localTurns[1]).toMatchObject({ question: "q2", phase: "done" });
    expect(next.receiptBase).toEqual({ kind: "known", userCount: 2 });
  });
});

describe("canSendWithBase", () => {
  it.each([
    [{ kind: "unknown" } as const, false],
    [{ kind: "known", userCount: 0 } as const, true],
    [{ kind: "known", userCount: 3 } as const, true],
  ])("%o → %s", (base, expected) => {
    expect(canSendWithBase(base)).toBe(expected);
  });
});

describe("isReceived", () => {
  const record: ThreadMessage[] = [user("A"), assistant("a"), user("B"), assistant("b")];

  it("base번째 user의 text가 질문 trim()과 같으면 참", () => {
    expect(isReceived(record, 1, "B")).toBe(true);
  });

  it("같은 글자의 이전 질문이 앞 위치에 있어도 위치로 구분한다", () => {
    const repeated = [user("같은 질문"), assistant("a"), user("다른 질문")];

    expect(isReceived(repeated, 1, "같은 질문")).toBe(false);
    expect(isReceived(repeated, 0, "같은 질문")).toBe(true);
  });

  it("앞뒤 공백만 다른 질문은 일치한다", () => {
    expect(isReceived(record, 1, "  B\n")).toBe(true);
  });

  it("그 위치의 user 메시지가 없으면 거짓", () => {
    expect(isReceived(record, 2, "B")).toBe(false);
    expect(isReceived([], 0, "B")).toBe(false);
  });
});

describe("composerAfterReceipt", () => {
  it.each([
    ["수신됨·입력칸 그대로 → 비움", true, "질문 ", "질문 ", "", false],
    ["수신됨·사용자가 고침 → 그대로", true, "고친 질문", "질문", "고친 질문", false],
    ["미수신 → 그대로 + 미수신 안내", false, "질문", "질문", "질문", true],
  ] as const)("%s", (_label, received, composer, sent, expected, showNotReceived) => {
    expect(composerAfterReceipt(received, composer, sent)).toEqual({
      composer: expected,
      showNotReceived,
    });
  });
});

describe("회귀 (대화 스펙 3.9 '질문 수신 판별')", () => {
  it("저장되지 않은 error 턴 뒤 B가 위치 0에서 수신되고 A의 error 턴이 남는다", () => {
    // 서버 기록 user 0개에서 질문 A 보냄 → error
    const opened = replaceWithServerRecord(response([]));
    const streamedA = applyTurnEvents(sendQuestion(opened, "A"), [token("부분 답")]).state;
    const afterError = finishLastTurn(streamedA, streamError());
    expect(afterError.receiptBase).toEqual({ kind: "unknown" });
    expect(canSendWithBase(afterError.receiptBase)).toBe(false);

    // 확인 응답 running = false·user 0개(A는 저장 안 됨) → 기준 수 0
    const confirmed = applyBaseConfirmation(afterError, response([]));
    expect(confirmed.receiptBase).toEqual({ kind: "known", userCount: 0 });
    expect(canSendWithBase(confirmed.receiptBase)).toBe(true);

    // 질문 B 보냄: 기대 위치는 보낼 때의 기준 수 0
    const sentB = sendQuestion(confirmed, "B");
    expect(sentB.localTurns).toHaveLength(2);
    expect(sentB.localTurns[0]).toMatchObject({ question: "A", phase: "error" });
    expect(sentB.localTurns[0]).toBe(afterError.localTurns[0]);

    // 응답 전 네트워크 오류 → 복구로 읽은 기록에서 B는 위치 0으로 수신됨
    const recovering = finishLastTurn(sentB, DROPPED);
    expect(recovering.localTurns[0]).toMatchObject({ question: "A", phase: "error" });
    expect(isReceived([user("B"), assistant("b 답")], 0, "B")).toBe(true);
  });

  it("running = true 확인 응답은 기준 수를 정하지 않는다", () => {
    const opened = replaceWithServerRecord(response([]));
    const afterError = finishLastTurn(sendQuestion(opened, "A"), streamError());

    const stillRunning = applyBaseConfirmation(afterError, response([user("A")], true));
    expect(stillRunning).toBe(afterError);
    expect(stillRunning.receiptBase).toEqual({ kind: "unknown" });

    const finished = applyBaseConfirmation(stillRunning, response([user("A"), assistant("a")]));
    expect(finished.receiptBase).toEqual({ kind: "known", userCount: 1 });
  });

  it("실행 중 열기 뒤 복구 완료가 스냅샷 running과 기준 수를 함께 바꾼다", () => {
    const opened = replaceWithServerRecord(response([user("q1")], true));
    expect(opened.snapshot.running).toBe(true);
    expect(opened.receiptBase).toEqual({ kind: "unknown" });

    const recovered = replaceWithServerRecord(
      response([user("q1"), assistant("a1"), user("q2"), assistant("a2")]),
    );
    expect(recovered.snapshot.running).toBe(false);
    expect(recovered.receiptBase).toEqual({ kind: "known", userCount: 2 });
  });
});
