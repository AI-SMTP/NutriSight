// 모의 대화 상태 전이(chat.ts) 테스트: 스레드 생성·목록, 제목, 메시지 조회, 질문 검증 순서, 답변 분기.
import type { ChatEvent } from "../api/chatEvents";
import { cardOf, expectOk, initial, NS10_CARD, withCardStatus } from "../test/clinicalApi";
import {
  createMockThread,
  finishMockTurn,
  listMockThreads,
  planMockTurn,
  readThreadMessages,
  startMockTurn,
  validateQuestion,
} from "./chat";
import { mockState } from "./state";
import type { MockState } from "./types";

const THREAD_ID = /^thr_[0-9a-f]{32}$/;

/** 그 환자의 새 스레드를 만든 상태와 스레드 ID */
function withThread(state: MockState, patientId = "NS10"): [MockState, string] {
  const created = expectOk(createMockThread(state, patientId));
  return [created.state, created.value.thread_id];
}

/** 도구 이벤트 이름(`tool_start`만, 차례대로) */
function toolsOf(events: readonly ChatEvent[]): string[] {
  return events.flatMap((e) => (e.name === "tool_start" ? [e.data.tool] : []));
}

function answerOf(events: readonly ChatEvent[]): string {
  return events.map((e) => (e.name === "token" ? e.data.text : "")).join("");
}

describe("스레드 생성과 목록", () => {
  it("ID는 thr_ + 32자 16진수, 제목은 null, 환자 ID와 모의 시각을 담는다", () => {
    const state = initial();

    const created = expectOk(createMockThread(state, "NS10"));

    expect(created.value.thread_id).toMatch(THREAD_ID);
    expect(created.value).toMatchObject({ patient_id: "NS10", title: null });
    expect(created.value.created_at.slice(0, 10)).toBe(state.demoDate);
    expect(created.state.chat.threads).toEqual([created.value]);
    expect(state.chat.threads).toEqual([]);
  });

  it("환자별 목록은 created_at 내림차순이고 다른 환자의 스레드는 빠진다", () => {
    let state = initial();
    const ids: string[] = [];
    for (const patientId of ["NS10", "NS02", "NS10", "NS10"]) {
      const created = expectOk(createMockThread(state, patientId));
      state = created.state;
      if (patientId === "NS10") ids.push(created.value.thread_id);
    }

    const listed = expectOk(listMockThreads(state, "NS10")).value;

    expect(listed.map((t) => t.thread_id)).toEqual([...ids].reverse());
    expect(new Set(ids).size).toBe(3);
    const times = listed.map((t) => t.created_at);
    expect([...times].sort().reverse()).toEqual(times);
    expect(expectOk(listMockThreads(state, "NS03")).value).toEqual([]);
  });

  it("없는 환자면 생성·목록 모두 404이고 상태를 바꾸지 않는다", () => {
    const state = initial();

    expect(createMockThread(state, "NS99")).toMatchObject({ ok: false, status: 404 });
    expect(listMockThreads(state, "NS99")).toMatchObject({ ok: false, status: 404 });
  });
});

describe("제목", () => {
  it("첫 질문의 연속 공백을 한 칸으로 줄이고 앞뒤를 뗀다", () => {
    const [state, threadId] = withThread(initial());

    const next = startMockTurn(state, threadId, "  a   b  ");

    expect(next.chat.threads[0]?.title).toBe("a b");
  });

  it("41자 질문은 앞 40자가 제목이다", () => {
    const [state, threadId] = withThread(initial());
    const question = "가".repeat(41);

    const next = startMockTurn(state, threadId, question);

    expect(next.chat.threads[0]?.title).toBe("가".repeat(40));
  });

  it("두 번째 질문은 제목을 바꾸지 않는다", () => {
    const [state, threadId] = withThread(initial());
    const first = finishMockTurn(startMockTurn(state, threadId, "첫 질문"), threadId, "답");

    const second = startMockTurn(first, threadId, "둘째 질문");

    expect(second.chat.threads[0]?.title).toBe("첫 질문");
  });
});

describe("턴 시작·종료와 메시지 조회", () => {
  it("턴 시작은 질문을 저장하고 실행 중으로 만든다. 조회의 running이 참이다", () => {
    const [state, threadId] = withThread(initial());

    const started = startMockTurn(state, threadId, "질문");

    expect(expectOk(readThreadMessages(started, threadId)).value).toEqual({
      thread_id: threadId,
      patient_id: "NS10",
      running: true,
      messages: [{ role: "user", text: "질문" }],
    });
    expect(state.chat.running).toEqual([]);
    expect(state.chat.messages).toEqual({});
  });

  it("턴 종료는 답변을 저장하고 실행 중 집합에서 뺀다", () => {
    const [state, threadId] = withThread(initial());

    const finished = finishMockTurn(startMockTurn(state, threadId, "질문"), threadId, "답변");

    expect(expectOk(readThreadMessages(finished, threadId)).value).toMatchObject({
      running: false,
      messages: [
        { role: "user", text: "질문" },
        { role: "assistant", text: "답변" },
      ],
    });
  });

  it("본문 없는 답변(null·빈 문자열)은 기록하지 않는다", () => {
    const [state, threadId] = withThread(initial());
    const started = startMockTurn(state, threadId, "질문");

    for (const answer of [null, ""]) {
      const finished = finishMockTurn(started, threadId, answer);
      expect(expectOk(readThreadMessages(finished, threadId)).value).toMatchObject({
        running: false,
        messages: [{ role: "user", text: "질문" }],
      });
    }
  });

  it("없는 스레드(reset 뒤 늦은 타이머)의 턴 종료는 상태를 그대로 돌려준다", () => {
    const [state, threadId] = withThread(initial());
    const started = startMockTurn(state, threadId, "질문");
    const fresh = initial();

    expect(finishMockTurn(fresh, threadId, "답변")).toBe(fresh);
    expect(finishMockTurn(started, "thr_missing", "답변")).toBe(started);
  });

  it("빈 스레드는 빈 기록이고 running이 거짓, 없는 스레드는 404다", () => {
    const [state, threadId] = withThread(initial());

    expect(expectOk(readThreadMessages(state, threadId)).value).toMatchObject({
      running: false,
      messages: [],
    });
    expect(readThreadMessages(state, "thr_missing")).toMatchObject({ ok: false, status: 404 });
  });

  it("running을 기록보다 먼저 읽는다: 실행 중 집합에 있으면 기록과 무관하게 running이 참이다", () => {
    const [state, threadId] = withThread(initial());
    const runningOnly: MockState = { ...state, chat: { ...state.chat, running: [threadId] } };

    expect(expectOk(readThreadMessages(runningOnly, threadId)).value).toMatchObject({
      running: true,
      messages: [],
    });
  });
});

describe("질문 검증 순서", () => {
  const LONG = "가".repeat(2001);
  const NOT_OBJECT = "Input should be a valid dictionary or object to extract fields from";

  /** 모르는 필드 `key`(값 1)의 `extra_forbidden` */
  function extra(key: string): unknown {
    return {
      type: "extra_forbidden",
      loc: ["body", key],
      msg: "Extra inputs are not permitted",
      input: 1,
    };
  }

  /** `text` 필드 오류. `ctx`는 길이 제약 오류에만 있다 */
  function textIssue(type: string, msg: string, input: unknown, ctx?: object): unknown {
    return { type, loc: ["body", "text"], msg, input, ...(ctx ? { ctx } : {}) };
  }

  function notObject(input: unknown): unknown {
    return { type: "model_attributes_type", loc: ["body"], msg: NOT_OBJECT, input };
  }

  it.each<[string, unknown, unknown[]]>([
    ["본문이 객체가 아님", "질문", [notObject("질문")]],
    ["본문이 배열", [{ text: "질문" }], [notObject([{ text: "질문" }])]],
    ["text 없음", {}, [textIssue("missing", "Field required", {})]],
    [
      "text 없음 + 모르는 필드(필드 오류가 먼저)",
      { extra: 1 },
      [textIssue("missing", "Field required", { extra: 1 }), extra("extra")],
    ],
    ["모르는 필드", { text: "질문", extra: 1 }, [extra("extra")]],
    [
      "text가 문자열이 아님 + 모르는 필드",
      { text: 1, x: 1 },
      [textIssue("string_type", "Input should be a valid string", 1), extra("x")],
    ],
    [
      "공백 제거 후 0자 + 모르는 필드",
      { text: "  ", x: 1 },
      [
        textIssue("string_too_short", "String should have at least 1 character", "  ", {
          min_length: 1,
        }),
        extra("x"),
      ],
    ],
    [
      "2,001자",
      { text: LONG },
      [
        textIssue("string_too_long", "String should have at most 2000 characters", LONG, {
          max_length: 2000,
        }),
      ],
    ],
  ])("%s → 422 FastAPI 본문 (없는 스레드·실행 중보다 먼저)", (_label, body, detail) => {
    const [state, threadId] = withThread(initial());
    const running = startMockTurn(state, threadId, "앞 질문");

    expect(validateQuestion(running, threadId, body)).toEqual({ ok: false, status: 422, detail });
    expect(validateQuestion(state, "thr_missing", body)).toEqual({
      ok: false,
      status: 422,
      detail,
    });
  });

  it("2,000자는 통과하고 앞뒤 공백을 뗀 질문을 돌려준다", () => {
    const [state, threadId] = withThread(initial());

    expect(expectOk(validateQuestion(state, threadId, { text: "가".repeat(2000) })).value).toBe(
      "가".repeat(2000),
    );
    expect(expectOk(validateQuestion(state, threadId, { text: "  질문 \n" })).value).toBe("질문");
  });

  it("본문이 맞으면 없는 스레드 404가 실행 중 409보다 먼저다", () => {
    const state = initial();

    expect(validateQuestion(state, "thr_missing", { text: "질문" })).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("실행 중인 스레드면 409 thread_busy", () => {
    const [state, threadId] = withThread(initial());
    const running = startMockTurn(state, threadId, "앞 질문");

    expect(validateQuestion(running, threadId, { text: "질문" })).toEqual({
      ok: false,
      status: 409,
      detail: "thread_busy",
    });
  });
});

describe("답변 분기 planMockTurn", () => {
  const SUMMARY = "get_intake_summary";
  const SEARCH = "search_guidelines";
  const DRAFT = "draft_prescription";
  const keep = (s: MockState) => s;

  it.each<[string, string, string, (s: MockState) => MockState, string[], string]>([
    [
      "수정 요청 + active 카드",
      "재평가 항목을 추가해 줘",
      "NS10",
      keep,
      [SUMMARY, DRAFT],
      "[모의 응답] 추천 카드 초안을 수정했습니다(항목 ",
    ],
    [
      "수정 요청 + 카드 없음",
      "카드를 수정해 줘",
      "NS03",
      keep,
      [SUMMARY],
      "[모의 응답] 고칠 수 있는 추천 카드가 없습니다.",
    ],
    [
      "수정 요청 + active 아닌 카드",
      "카드를 수정해 줘",
      "NS10",
      (s) => withCardStatus(s, NS10_CARD, "failed"),
      [SUMMARY],
      "[모의 응답] 고칠 수 있는 추천 카드가 없습니다.",
    ],
    [
      "수정과 근거가 함께 있음(수정 분기가 먼저)",
      "근거를 보고 수정해 줘",
      "NS10",
      keep,
      [SUMMARY, DRAFT],
      "[모의 응답] 추천 카드 초안을 수정했습니다(항목 ",
    ],
    ["근거", "근거를 알려 줘", "NS10", keep, [SEARCH], "[모의 응답] 관련 가이드라인 근거: "],
    ["가이드라인", "가이드라인은?", "NS10", keep, [SEARCH], "[모의 응답] 관련 가이드라인 근거: "],
    ["그 밖", "요즘 어때?", "NS10", keep, [SUMMARY], "[모의 응답] 최근 7일 경고 수준은 "],
  ])("%s → 도구 차례와 답변 시작", (_label, question, patientId, setup, tools, answerStart) => {
    const [state, threadId] = withThread(setup(initial()), patientId);

    const plan = planMockTurn(state, threadId, question);

    expect(toolsOf(plan.events)).toEqual(tools);
    expect(plan.events.some((e) => e.name === "card_updated")).toBe(tools.includes(DRAFT));
    expect(plan.answer.startsWith(answerStart)).toBe(true);
    expect(answerOf(plan.events)).toBe(plan.answer);
  });

  it("수정 분기는 card_updated에 카드 ID를 싣고 수정 뒤 항목 수를 답한다", () => {
    const [state, threadId] = withThread(initial());
    const items = cardOf(state, NS10_CARD).items.length;

    const plan = planMockTurn(state, threadId, "재평가 항목을 추가해 줘");

    expect(plan.events.find((e) => e.name === "card_updated")?.data).toEqual({
      recommendation_id: NS10_CARD,
    });
    expect(plan.answer).toBe(
      `[모의 응답] 추천 카드 초안을 수정했습니다(항목 ${items + 1}개). 확정은 화면에서 해 주세요.`,
    );
  });

  it("근거 분기는 문서 ID·절을 나열한다", () => {
    const [state, threadId] = withThread(initial());

    expect(planMockTurn(state, threadId, "근거는?").answer).toContain("espen_geriatrics R20");
  });

  it("그 밖의 분기는 경고 수준을 넣고, 판정이 없으면 '판정 없음'이다", () => {
    const [state, threadId] = withThread(initial());
    const level = state.clinical.alerts.NS10?.level ?? "판정 없음";
    const [noAlert, noAlertThread] = withThread(initial({ clinical: { alerts: { NS10: null } } }));

    expect(planMockTurn(state, threadId, "요즘 어때?").answer).toContain(
      `경고 수준은 ${level}이고`,
    );
    expect(planMockTurn(noAlert, noAlertThread, "상태는?").answer).toContain(
      "경고 수준은 판정 없음이고",
    );
  });

  it.each(["추가해 줘", "근거는?", "요약해 줘"])(
    "이벤트 순서 불변식(%s): tool_end는 같은 call_id의 tool_start 뒤, card_updated는 초안 tool_end 바로 뒤, 종료 이벤트 없음",
    (question) => {
      const [state, threadId] = withThread(initial());

      const { events } = planMockTurn(state, threadId, question);

      const ends = events.flatMap((e, index) => (e.name === "tool_end" ? [{ e, index }] : []));
      for (const { e, index } of ends) {
        const start = events.findIndex(
          (s) =>
            s.name === "tool_start" && e.name === "tool_end" && s.data.call_id === e.data.call_id,
        );
        expect(start).toBeGreaterThanOrEqual(0);
        expect(start).toBeLessThan(index);
      }
      const cardUpdated = events.findIndex((e) => e.name === "card_updated");
      if (cardUpdated >= 0) {
        expect(events[cardUpdated - 1]).toMatchObject({ name: "tool_end", data: { tool: DRAFT } });
      }
      const callIds = events.flatMap((e) => (e.name === "tool_start" ? [e.data.call_id] : []));
      expect(new Set(callIds).size).toBe(callIds.length);
      expect(events.findIndex((e) => e.name === "done" || e.name === "error")).toBe(-1);
      expect(events.at(-1)?.name).toBe("token");
    },
  );

  it("startMockTurn 뒤에 계획하면 같은 스레드의 두 턴은 call_id가 겹치지 않는다", () => {
    const [state, threadId] = withThread(initial());
    const callIds = (events: readonly ChatEvent[]) =>
      events.flatMap((e) => (e.name === "tool_start" ? [e.data.call_id] : []));

    const firstStarted = startMockTurn(state, threadId, "요약해 줘");
    const first = planMockTurn(firstStarted, threadId, "요약해 줘");
    const secondStarted = startMockTurn(
      finishMockTurn(firstStarted, threadId, first.answer),
      threadId,
      "요약해 줘",
    );
    const second = planMockTurn(secondStarted, threadId, "요약해 줘");

    const all = [...callIds(first.events), ...callIds(second.events)];
    expect(new Set(all).size).toBe(all.length);
  });

  it("상태를 바꾸지 않는다(카드 수정은 핸들러가 editByChat으로 한다)", () => {
    const [state, threadId] = withThread(initial());
    const before = structuredClone(state);

    planMockTurn(state, threadId, "추가해 줘");

    expect(state).toEqual(before);
  });
});

describe("reset", () => {
  it("mockState.reset()이 대화 상태를 비운다", () => {
    mockState.update((s) => {
      const [withOne, threadId] = withThread(s);
      const started = startMockTurn(withOne, threadId, "질문");
      return {
        ...started,
        chat: { ...started.chat, failNextTurn: "timeout", dropNextStream: true },
      };
    });

    mockState.reset();

    expect(mockState.get().chat).toEqual(initial().chat);
    expect(mockState.get().chat.threads).toEqual([]);
  });
});
