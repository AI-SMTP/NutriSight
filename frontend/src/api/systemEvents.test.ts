// 시스템 이벤트 파서(api/systemEvents.ts) 테스트.
import {
  parseSystemEvent,
  SYSTEM_EVENT_NAMES,
  type SystemEvent,
  type SystemEventName,
} from "./systemEvents";

const AT = "2026-11-27T12:00:00.000Z";

/** 이벤트 이름마다 정본 표(`photo-pipeline.md`·`patient-recommendation-api.md`)의 데이터 예 */
const VALID: { [N in SystemEventName]: Extract<SystemEvent, { name: N }>["data"] } = {
  "photo.status_changed": {
    photo_id: "mock_photo_1",
    kind: "post",
    patient_id: "NS03",
    meal_plan_id: "2026-11-27_lunch_general",
    meal_order_id: "NS03_2026-11-27_lunch",
    status: "done",
    stage: "alert",
    outcome: "alert_changed",
    at: AT,
  },
  "intake.updated": {
    patient_id: "NS03",
    meal_order_id: "NS03_2026-11-27_lunch",
    date: "2026-11-27",
    at: AT,
  },
  "alert.changed": {
    patient_id: "NS03",
    alert_id: "alert_1",
    level: "warning",
    previous_level: "caution",
    at: AT,
  },
  "recommendation.created": {
    recommendation_id: "rec_1",
    patient_id: "NS03",
    status: "active",
    at: AT,
  },
  "recommendation.updated": {
    recommendation_id: "rec_1",
    patient_id: "NS03",
    modified_by: "chat",
    thread_id: "thread_1",
    at: AT,
  },
  "prescription.confirmed": {
    prescription_id: "rx_1",
    patient_id: "NS03",
    recommendation_id: "rec_1",
    at: AT,
  },
};

function message(name: string, data: string): MessageEvent {
  return new MessageEvent(name, { data });
}

describe("SYSTEM_EVENT_NAMES", () => {
  it("이벤트 6종의 이름을 정본 표 순서대로 담는다", () => {
    expect(SYSTEM_EVENT_NAMES).toEqual([
      "photo.status_changed",
      "intake.updated",
      "alert.changed",
      "recommendation.created",
      "recommendation.updated",
      "prescription.confirmed",
    ]);
  });
});

describe("parseSystemEvent", () => {
  /** 데이터를 JSON으로 실은 `name` 메시지를 파싱한다 */
  function parse(name: SystemEventName, data: unknown) {
    return parseSystemEvent(name, message(name, JSON.stringify(data)));
  }

  it.each(SYSTEM_EVENT_NAMES)("%s 데이터를 이름과 함께 읽는다", (name) => {
    const data = VALID[name];

    expect(parse(name, data)).toEqual({ name, data });
  });

  it("previous_level·thread_id·recommendation_id가 null이어도 읽는다", () => {
    const alert = { ...VALID["alert.changed"], previous_level: null };
    const updated = { ...VALID["recommendation.updated"], modified_by: "doctor", thread_id: null };
    const confirmed = { ...VALID["prescription.confirmed"], recommendation_id: null };

    expect(parse("alert.changed", alert)).toEqual({ name: "alert.changed", data: alert });
    expect(parse("recommendation.updated", updated)).toEqual({
      name: "recommendation.updated",
      data: updated,
    });
    expect(parse("prescription.confirmed", confirmed)).toEqual({
      name: "prescription.confirmed",
      data: confirmed,
    });
  });

  it.each([
    ["photo.status_changed", "meal_plan_id"],
    ["photo.status_changed", "photo_id"],
    ["intake.updated", "patient_id"],
    ["intake.updated", "date"],
    ["alert.changed", "patient_id"],
    ["recommendation.created", "patient_id"],
    ["recommendation.updated", "patient_id"],
    ["prescription.confirmed", "patient_id"],
  ] as const)("%s의 %s가 없거나 문자열이 아니면 null이다", (name, field) => {
    const missing = Object.fromEntries(
      Object.entries(VALID[name]).filter(([key]) => key !== field),
    );
    const wrongType = { ...VALID[name], [field]: 42 };
    const nullValue = { ...VALID[name], [field]: null };

    expect(parse(name, missing)).toBeNull();
    expect(parse(name, wrongType)).toBeNull();
    expect(parse(name, nullValue)).toBeNull();
  });

  it.each([
    ["JSON이 아님", "not-json"],
    ["객체가 아님", "42"],
    ["null", "null"],
    ["배열", "[]"],
  ])("데이터가 %s이면 null이다", (_label, data) => {
    expect(parseSystemEvent("intake.updated", message("intake.updated", data))).toBeNull();
  });

  it("데이터가 없는 이벤트는 null이다", () => {
    expect(parseSystemEvent("alert.changed", new Event("alert.changed"))).toBeNull();
  });
});
