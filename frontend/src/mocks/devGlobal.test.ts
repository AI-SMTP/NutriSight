// 개발 전역 모의 제어(`createMockControls`)의 실패·외부 변경 주입 테스트.
import type { SystemEvent } from "../api/systemEvents";
import { NS10_CARD } from "../test/clinicalApi";
import { createMockControls, chatTokenDelayFor, type NutrisightMockControls } from "./devGlobal";
import { eventBus } from "./eventBus";
import { mockState } from "./state";

let events: SystemEvent[] = [];
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  events = [];
  unsubscribe = eventBus.subscribeSystem((event) => {
    events = [...events, event];
  });
});

afterEach(() => unsubscribe());

function ns10Card() {
  return mockState.get().clinical.recommendations.find((r) => r.recommendation_id === NS10_CARD)!;
}

describe("createMockControls", () => {
  it("failNext(patientId)는 실패 표시를 하나 쌓는다", () => {
    const controls = createMockControls();

    controls.failNext("NS03");
    controls.failNext("NS03");

    expect(mockState.get().failNext).toEqual(["NS03", "NS03"]);
  });

  it("failNext(patientId)는 모르는 환자 ID면 던지고 표시를 쌓지 않는다", () => {
    expect(() => createMockControls().failNext("NS99")).toThrow("픽스처에 없는 환자 ID: NS99");
    expect(mockState.get().failNext).toEqual([]);
  });

  it("editCardExternally(patientId)는 active 카드 첫 항목 제목에 표시를 붙이고 updated_at을 바꾼 뒤 recommendation.updated를 낸다", () => {
    const before = ns10Card();

    createMockControls().editCardExternally("NS10");

    const after = ns10Card();
    expect(after.items[0]?.title).toBe(`${before.items[0]?.title} (외부 수정)`);
    expect(after.items.slice(1)).toEqual(before.items.slice(1));
    expect(after.updated_at).not.toBe(before.updated_at);
    expect(events).toEqual([
      {
        name: "recommendation.updated",
        data: {
          recommendation_id: NS10_CARD,
          patient_id: "NS10",
          modified_by: "agent",
          thread_id: null,
          at: after.updated_at,
        },
      },
    ]);
  });

  it("active 카드가 없으면 아무것도 하지 않는다", () => {
    const before = mockState.get();

    createMockControls().editCardExternally("NS03");

    expect(mockState.get()).toBe(before);
    expect(events).toEqual([]);
  });
});

describe("createMockControls().chat", () => {
  it.each([
    [
      "failNextTurn(code)는 다음 턴 실패 코드를",
      (c: NutrisightMockControls) => c.chat.failNextTurn("timeout"),
      { failNextTurn: "timeout" },
      { failNextTurn: null },
    ],
    [
      "dropNextStream()은 다음 응답 스트림 끊기 표시를",
      (c: NutrisightMockControls) => c.chat.dropNextStream(),
      { dropNextStream: true, holdDroppedTurn: false },
      { dropNextStream: false, holdDroppedTurn: false },
    ],
    [
      "dropNextStream({ hold: true })는 끊김 표시와 기록 보류 표시를",
      (c: NutrisightMockControls) => c.chat.dropNextStream({ hold: true }),
      { dropNextStream: true, holdDroppedTurn: true },
      { dropNextStream: false, holdDroppedTurn: false },
    ],
  ])("%s 남기고 reset()이 지운다", (_, act, marked, cleared) => {
    const controls = createMockControls();

    act(controls);
    expect(mockState.get().chat).toMatchObject(marked);

    controls.reset();
    expect(mockState.get().chat).toMatchObject(cleared);
  });

  it("failNextTurn(code)는 백엔드에 없는 코드면 던지고 표시를 남기지 않는다", () => {
    expect(() => createMockControls().chat.failNextTurn("nope")).toThrow("nope");
    expect(mockState.get().chat.failNextTurn).toBeNull();
  });
});

describe("chatTokenDelayFor", () => {
  it.each([
    [undefined, 20],
    ["", 20],
    ["abc", 20],
    ["-1", 20],
    ["5", 5],
    ["0", 0],
  ])("%j이면 %ims", (value, expected) => {
    expect(chatTokenDelayFor(value)).toBe(expected);
  });
});
