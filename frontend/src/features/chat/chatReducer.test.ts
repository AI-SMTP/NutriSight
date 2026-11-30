// 대화 스트림 표시 규칙(대화 스펙 3.5 표, 3.4 '화면 메시지 모델')
import {
  DONE,
  DROPPED,
  cardUpdated,
  streamError,
  token,
  toolEnd,
  toolStart,
} from "../../test/chat";
import {
  applyChatEvents,
  chatReducer,
  finishTurn,
  newTurn,
  type LocalTurn,
  type ProgressEvent,
} from "./chatReducer";

/** 이벤트를 하나씩 반영한 턴 */
function applyEach(turn: LocalTurn, events: readonly ProgressEvent[]): LocalTurn {
  return events.reduce((current, event) => chatReducer(current, event).turn, turn);
}

describe("newTurn", () => {
  it("빈 부분과 sending 단계로 시작한다", () => {
    expect(newTurn("단백질 섭취는?")).toEqual({
      question: "단백질 섭취는?",
      parts: [],
      phase: "sending",
    });
  });
});

describe("chatReducer", () => {
  it("첫 토큰은 text 부분을 열고 단계를 streaming으로 바꾼다", () => {
    const { turn, notifyCardUpdated } = chatReducer(newTurn("질문"), token("안녕"));

    expect(turn.phase).toBe("streaming");
    expect(turn.parts).toEqual([{ kind: "text", text: "안녕" }]);
    expect(notifyCardUpdated).toBe(false);
  });

  it("열린 text 부분에 토큰을 이어 붙인다", () => {
    const turn = applyEach(newTurn("질문"), [token("안녕"), token("하세요")]);

    expect(turn.parts).toEqual([{ kind: "text", text: "안녕하세요" }]);
  });

  it("tool_start는 running tool 부분을 더하고 그 뒤 토큰은 새 text 부분이 된다", () => {
    const turn = applyEach(newTurn("질문"), [
      token("찾아볼게요"),
      toolStart("c1"),
      token("결과는"),
    ]);

    expect(turn.parts).toEqual([
      { kind: "text", text: "찾아볼게요" },
      {
        kind: "tool",
        call_id: "c1",
        tool: "search_guidelines",
        status: "running",
        cardUpdated: false,
      },
      { kind: "text", text: "결과는" },
    ]);
  });

  it.each([
    [true, "ok"],
    [false, "failed"],
  ] as const)(
    "tool_end(ok=%s)는 같은 call_id의 tool 부분을 %s와 summary로 바꾼다",
    (ok, status) => {
      const turn = applyEach(newTurn("질문"), [
        toolStart("c1"),
        toolStart("c2", "get_intake_summary"),
        toolEnd("c1", ok, "3건 찾음"),
      ]);

      expect(turn.parts[0]).toEqual({
        kind: "tool",
        call_id: "c1",
        tool: "search_guidelines",
        status,
        summary: "3건 찾음",
        cardUpdated: false,
      });
      expect(turn.parts[1]).toMatchObject({ call_id: "c2", status: "running" });
    },
  );

  it("짝 없는 tool_end는 턴을 그대로 돌려준다", () => {
    const prev = applyEach(newTurn("질문"), [toolStart("c1")]);

    const { turn, notifyCardUpdated } = chatReducer(prev, toolEnd("zz", true, "요약"));

    expect(turn).toBe(prev);
    expect(notifyCardUpdated).toBe(false);
  });

  it("card_updated는 마지막 tool 부분에 cardUpdated를 표시하고 알림을 요구한다", () => {
    const prev = applyEach(newTurn("질문"), [
      toolStart("c1"),
      toolEnd("c1", true, "a"),
      toolStart("c2", "draft_prescription"),
      toolEnd("c2", true, "b"),
      token("고쳤습니다"),
    ]);

    const { turn, notifyCardUpdated } = chatReducer(prev, cardUpdated);

    expect(notifyCardUpdated).toBe(true);
    expect(turn.parts[0]).toMatchObject({ call_id: "c1", cardUpdated: false });
    expect(turn.parts[1]).toMatchObject({ call_id: "c2", cardUpdated: true });
    // 바뀌지 않은 부분은 참조가 같다
    expect(turn.parts[0]).toBe(prev.parts[0]);
    expect(turn.parts[2]).toBe(prev.parts[2]);
  });

  it("tool 부분이 없을 때 card_updated는 부분을 그대로 두고 알림만 요구한다", () => {
    const prev = applyEach(newTurn("질문"), [token("답변")]);

    const { turn, notifyCardUpdated } = chatReducer(prev, cardUpdated);

    expect(notifyCardUpdated).toBe(true);
    expect(turn).toBe(prev);
  });

  it("입력 턴을 제자리 수정하지 않는다", () => {
    const prev = applyEach(newTurn("질문"), [token("앞"), toolStart("c1")]);
    const snapshot = structuredClone(prev);

    applyEach(prev, [toolEnd("c1", true, "s"), cardUpdated, token("뒤")]);
    applyChatEvents(prev, [token("a"), toolEnd("c1", false, "s"), token("b")]);

    expect(prev).toEqual(snapshot);
  });
});

describe("finishTurn", () => {
  it("done: done 단계로 바꾸고 부분을 참조까지 그대로 남긴다", () => {
    const prev = applyEach(newTurn("질문"), [toolStart("c1"), token("끝")]);

    const turn = finishTurn(prev, DONE);

    expect(turn.phase).toBe("done");
    expect(turn.parts).toBe(prev.parts);
  });

  it("부분 답변 뒤 error: error 단계로 바꾸고 받은 text 부분과 message를 남긴다", () => {
    const prev = applyEach(newTurn("질문"), [token("부분 답")]);

    const turn = finishTurn(prev, streamError("답변을 만들지 못했습니다."));

    expect(turn.phase).toBe("error");
    expect(turn.errorMessage).toBe("답변을 만들지 못했습니다.");
    expect(turn.parts).toBe(prev.parts);
  });

  it("dropped: recovering 단계로 바꾸고 부분을 그대로 남긴다", () => {
    const prev = applyEach(newTurn("질문"), [token("부분")]);

    const turn = finishTurn(prev, DROPPED);

    expect(turn.phase).toBe("recovering");
    expect(turn.parts).toBe(prev.parts);
  });
});

describe("applyChatEvents", () => {
  const events: ProgressEvent[] = [
    token("안"),
    token("녕"),
    toolStart("c1", "draft_prescription"),
    toolEnd("c1", true, "카드 수정"),
    cardUpdated,
    token("고쳤"),
    token("습니다"),
    toolEnd("zz", false, "짝 없음"),
  ];

  it("여러 이벤트를 한 번에 반영한 결과가 하나씩 반영한 결과와 같다", () => {
    const start = newTurn("질문");

    const batched = applyChatEvents(start, events);

    expect(batched.turn).toEqual(applyEach(start, events));
    expect(batched.notifyCardUpdated).toBe(true);
  });

  it.each([0, 1, 2, 3, 5, 8])("앞 %i개를 먼저 반영한 뒤 나머지를 묶어도 같다", (split) => {
    const start = newTurn("질문");
    const head = applyChatEvents(start, events.slice(0, split)).turn;

    expect(applyChatEvents(head, events.slice(split)).turn).toEqual(applyEach(start, events));
  });

  it("card_updated가 없으면 알림을 요구하지 않는다", () => {
    expect(applyChatEvents(newTurn("질문"), [token("a")]).notifyCardUpdated).toBe(false);
  });

  it("빈 목록이면 턴을 그대로 돌려준다", () => {
    const start = newTurn("질문");

    const result = applyChatEvents(start, []);

    expect(result.turn).toBe(start);
    expect(result.notifyCardUpdated).toBe(false);
  });

  it.each([
    ["하나씩", (turn: LocalTurn) => chatReducer(turn, token("c")).turn],
    ["묶어서", (turn: LocalTurn) => applyChatEvents(turn, [token("a"), token("b")]).turn],
  ])("토큰을 %s 반영해도 앞 부분 객체의 참조가 같다", (_label, apply) => {
    const prev = applyEach(newTurn("질문"), [token("앞"), toolStart("c1"), token("뒤")]);

    const next = apply(prev);

    expect(next.parts[0]).toBe(prev.parts[0]);
    expect(next.parts[1]).toBe(prev.parts[1]);
    expect(next.parts[2]).not.toBe(prev.parts[2]);
    expect(next.parts[2]).toMatchObject({ kind: "text" });
  });

  it("같은 call_id의 tool 부분이 여럿이면 tool_end는 마지막 것을 바꾼다", () => {
    const turn = applyEach(newTurn("질문"), [
      toolStart("c1"),
      toolStart("c1"),
      toolEnd("c1", true, "s"),
    ]);

    expect(turn.parts[0]).toMatchObject({ status: "running" });
    expect(turn.parts[1]).toMatchObject({ status: "ok", summary: "s" });
  });
});
