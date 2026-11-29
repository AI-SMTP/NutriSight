// 끼니 기록 반영(`recordMeal`)·사진 경로 반영(`applyMealOutcome`)·자동 추천(`startAgentRecommendation`)
// 순수 함수 테스트. `nutrition`·`alert` 중간 단계와 고정 섭취량은 모의 전용이다.
import { regenerateRecommendation } from "./clinical";
import { recordMeal, startAgentRecommendation } from "./clinicalOutcome";
import { demoDayIntake, currentRecommendation } from "./clinicalQueries";
import { createInitialState, DEMO_DATE, mealOrderId, type StateOverrides } from "./fixtures";
import { applyMealOutcome, recordStatusFor } from "./pipeline";
import type { MockState } from "./types";

const NS03_LUNCH = mealOrderId("NS03", DEMO_DATE, "lunch");
const NS08_LUNCH = mealOrderId("NS08", DEMO_DATE, "lunch");
const INTAKE = { energy_kcal: 300, protein_g: 12 };

function stateWith(overrides: StateOverrides = {}): MockState {
  return createInitialState({ overrides });
}

function record(state: MockState, patientId: string, mealOrderIdValue: string) {
  return recordMeal(state, {
    patientId,
    mealOrderId: mealOrderIdValue,
    date: DEMO_DATE,
    intake: INTAKE,
  });
}

/** 발주를 기록 상태로 둔다(시연일 집계는 `recorded` 발주만 센다) */
function markRecorded(state: MockState, id: string): MockState {
  return {
    ...state,
    orders: state.orders.map((o) =>
      o.meal_order_id === id ? { ...o, record_status: "recorded" } : o,
    ),
  };
}

describe("recordMeal(모의 전용 경고 시나리오)", () => {
  it("기본 시나리오에서 NS03은 caution → warning으로 오르고 intake.updated → alert.changed를 준비한다", () => {
    const before = stateWith();
    const result = record(before, "NS03", NS03_LUNCH);

    expect(result.levelChange).toBe("rose");
    expect(result.state.clinical.mealRecords[NS03_LUNCH]).toEqual(INTAKE);
    const alert = result.state.clinical.alerts.NS03!;
    expect(alert).toMatchObject({ level: "warning", nutrients: ["energy", "protein"] });
    expect(alert.alert_id).not.toBe(before.clinical.alerts.NS03!.alert_id);
    expect(alert.evaluated_at.startsWith(DEMO_DATE)).toBe(true);
    expect(result.events).toEqual([
      {
        name: "intake.updated",
        data: {
          patient_id: "NS03",
          meal_order_id: NS03_LUNCH,
          date: DEMO_DATE,
          at: alert.evaluated_at,
        },
      },
      {
        name: "alert.changed",
        data: {
          patient_id: "NS03",
          alert_id: alert.alert_id,
          level: "warning",
          previous_level: "caution",
          at: alert.evaluated_at,
        },
      },
    ]);
    expect(before.clinical.mealRecords[NS03_LUNCH]).toBeUndefined();
  });

  it("NS10은 warning → caution으로 바뀌고(오르지 않음) levelChange는 changed다", () => {
    const result = record(stateWith(), "NS10", mealOrderId("NS10", DEMO_DATE, "lunch"));

    expect(result.levelChange).toBe("changed");
    expect(result.state.clinical.alerts.NS10).toMatchObject({
      level: "caution",
      nutrients: ["energy"],
    });
    expect(result.events.map((e) => e.name)).toEqual(["intake.updated", "alert.changed"]);
  });

  it("시나리오가 없는 환자는 수준을 유지하지만 판정은 새 ID로 다시 저장한다", () => {
    const before = stateWith();
    const result = record(before, "NS08", NS08_LUNCH);

    expect(result.levelChange).toBe("same");
    expect(result.events.map((e) => e.name)).toEqual(["intake.updated"]);
    const alert = result.state.clinical.alerts.NS08!;
    expect(alert.level).toBe("none");
    expect(alert.alert_id).not.toBe(before.clinical.alerts.NS08!.alert_id);
  });

  it("alertScenarios {}이면 NS03도 수준 유지다", () => {
    const result = record(stateWith({ alertScenarios: {} }), "NS03", NS03_LUNCH);

    expect(result.levelChange).toBe("same");
    expect(result.state.clinical.alerts.NS03?.level).toBe("caution");
  });

  it("판정이 없던 환자는 첫 판정 none이고 alert.changed가 없다", () => {
    const result = record(stateWith(), "NS01", mealOrderId("NS01", DEMO_DATE, "lunch"));

    expect(result.levelChange).toBe("same");
    expect(result.state.clinical.alerts.NS01).toMatchObject({ level: "none", nutrients: [] });
    expect(result.events.map((e) => e.name)).toEqual(["intake.updated"]);
  });

  it("같은 발주를 다시 기록하면 그 기록만 바뀌고 시연일 기록 수는 늘지 않으며 수준은 유지된다", () => {
    const first = record(stateWith(), "NS03", NS03_LUNCH);
    const recorded = markRecorded(first.state, NS03_LUNCH);
    const countAfterFirst = demoDayIntake(recorded, "NS03").recorded_meals;

    const second = recordMeal(recorded, {
      patientId: "NS03",
      mealOrderId: NS03_LUNCH,
      date: DEMO_DATE,
      intake: { energy_kcal: 10, protein_g: 1 },
    });

    expect(second.levelChange).toBe("same");
    expect(second.events.map((e) => e.name)).toEqual(["intake.updated"]);
    expect(demoDayIntake(second.state, "NS03").recorded_meals).toBe(countAfterFirst);
    expect(second.state.clinical.mealRecords[NS03_LUNCH]).toEqual({
      energy_kcal: 10,
      protein_g: 1,
    });
    const others = (state: MockState) =>
      Object.entries(state.clinical.mealRecords).filter(([id]) => id !== NS03_LUNCH);
    expect(others(second.state)).toEqual(others(recorded));
  });

  it("판정 ID는 alert_<환자>_<날짜>_<6자리 순번>이고 다시 저장할 때마다 순번이 오른다", () => {
    const first = record(stateWith(), "NS08", NS08_LUNCH);
    const second = record(first.state, "NS08", NS08_LUNCH);

    expect(first.state.clinical.alerts.NS08?.alert_id).toBe(`alert_NS08_${DEMO_DATE}_000001`);
    expect(second.state.clinical.alerts.NS08?.alert_id).toBe(`alert_NS08_${DEMO_DATE}_000002`);
  });

  it("모르는 발주 ID는 던진다", () => {
    expect(() => record(stateWith(), "NS03", "nope")).toThrow("발주가 없다");
  });
});

describe("recordStatusFor", () => {
  it.each([
    ["analyzing", "recommendation", "recorded"],
    ["analyzing", "alert", "pending"],
    ["analyzing", "intake", "pending"],
    ["done", "recommendation", "recorded"],
    ["failed", "intake", "failed"],
    ["not_determinable", "intake", "not_determinable"],
    ["queued", null, "pending"],
  ] as const)("%s(%s) → %s", (status, stage, expected) => {
    expect(recordStatusFor(status, stage)).toBe(expected);
  });
});

const NS04_LUNCH = mealOrderId("NS04", DEMO_DATE, "lunch");

/** 점심 NS04 픽스처 사진(`fx_lunch_NS04`)을 `analyzing(alert)`에 둔 상태. 기본 시나리오는 NS04 상승 */
function ns04AtAlertStage(overrides: StateOverrides = {}): MockState {
  return stateWith({
    alertScenarios: { NS04: "warning" },
    ...overrides,
    photos: { fx_lunch_NS04: { status: "analyzing", stage: "alert" } },
  });
}

describe("applyMealOutcome(모의 전용 alert 단계 다음)", () => {
  const AT = "2026-11-27T03:00:00.000Z";

  it("상승이면 한 번의 계산으로 끼니 기록·발주 recorded·판정·사진 analyzing(recommendation)을 함께 만든다", () => {
    const state = ns04AtAlertStage();
    const result = applyMealOutcome(state, "fx_lunch_NS04", AT);

    expect(result.photoStep).toEqual({ status: "analyzing", stage: "recommendation" });
    expect(result.events.map((e) => e.name)).toEqual(["intake.updated", "alert.changed"]);
    const photo = result.state.photos.find((p) => p.photo_id === "fx_lunch_NS04");
    expect(photo).toMatchObject({ status: "analyzing", stage: "recommendation", updated_at: AT });
    const order = result.state.orders.find((o) => o.meal_order_id === NS04_LUNCH);
    expect(order?.record_status).toBe("recorded");
    expect(result.state.clinical.alerts.NS04?.level).toBe("warning");
    expect(demoDayIntake(result.state, "NS04").recorded_meals).toBe(
      demoDayIntake(state, "NS04").recorded_meals + 1,
    );
  });

  it("섭취량은 배식 계획 열량·단백질의 60%다(모의 전용 고정 값)", () => {
    const result = applyMealOutcome(ns04AtAlertStage(), "fx_lunch_NS04", AT);

    const meal = result.state.clinical.mealRecords[NS04_LUNCH]!;
    expect(meal.energy_kcal).toBeCloseTo(773 * 0.6);
    expect(meal.protein_g).toBeCloseTo(40.1 * 0.6);
  });

  it("바뀜(NS10 warning → caution)이면 사진은 done(alert, alert_changed)다", () => {
    const state = stateWith({ photos: { fx_lunch_NS10: { status: "analyzing", stage: "alert" } } });
    const result = applyMealOutcome(state, "fx_lunch_NS10", AT);

    const step = { status: "done", stage: "alert", outcome: "alert_changed" };
    expect(result.photoStep).toEqual(step);
    const photo = result.state.photos.find((p) => p.photo_id === "fx_lunch_NS10");
    expect(photo).toMatchObject({ ...step, updated_at: AT, error: null });
  });

  it("같음이면 사진은 done(alert, no_change)다", () => {
    const result = applyMealOutcome(ns04AtAlertStage({ alertScenarios: {} }), "fx_lunch_NS04", AT);

    const step = { status: "done", stage: "alert", outcome: "no_change" };
    expect(result.photoStep).toEqual(step);
    const photo = result.state.photos.find((p) => p.photo_id === "fx_lunch_NS04");
    expect(photo).toMatchObject({ ...step, updated_at: AT, error: null });
  });

  it("발주 연결이 끊긴 사진은 끼니 기록·판정을 바꾸지 않고 done(no_change)로 끝낸다", () => {
    const state = ns04AtAlertStage({ orders: { [NS04_LUNCH]: { post_photo_id: null } } });
    const result = applyMealOutcome(state, "fx_lunch_NS04", AT);

    expect(result.events).toEqual([]);
    expect(result.photoStep).toEqual({ status: "done", stage: "alert", outcome: "no_change" });
    expect(result.state.clinical).toEqual(state.clinical);
  });
});

describe("startAgentRecommendation(자동 생성 규칙)", () => {
  function risen(): MockState {
    return record(stateWith(), "NS03", NS03_LUNCH).state;
  }

  it("현재 카드가 없으면 최신 판정 ID에 연결된 active 카드를 만들고 recommendation.created를 준비한다", () => {
    const state = risen();
    const result = startAgentRecommendation(state, "NS03");

    const card = currentRecommendation(result.state, "NS03");
    expect(card).toMatchObject({
      status: "active",
      alert_id: state.clinical.alerts.NS03?.alert_id,
    });
    expect(result.event).toEqual({
      name: "recommendation.created",
      data: {
        recommendation_id: card?.recommendation_id,
        patient_id: "NS03",
        status: "active",
        at: card?.created_at,
      },
    });
  });

  it("현재 카드의 alert_id가 최신 판정 ID와 같으면 상태를 바꾸지 않고 이벤트도 없다", () => {
    const manual = regenerateRecommendation(risen(), "NS03");
    if (!manual.ok) throw new Error("수동 생성이 성공해야 한다");

    const result = startAgentRecommendation(manual.state, "NS03");

    expect(result.state).toBe(manual.state);
    expect(result.event).toBeNull();
  });

  it("현재 카드가 이전 판정에 연결돼 있으면 새 카드로 대체한다", () => {
    const state = stateWith();
    const result = startAgentRecommendation(
      record(state, "NS10", mealOrderId("NS10", DEMO_DATE, "lunch")).state,
      "NS10",
    );

    expect(result.event?.name).toBe("recommendation.created");
    expect(currentRecommendation(result.state, "NS10")?.recommendation_id).not.toBe("rec_fx_NS10");
  });

  it("생성 실패 주입이면 failed 카드를 만들고 이벤트 상태도 failed다", () => {
    const state = record(
      stateWith({ clinical: { failGeneration: ["NS03"] } }),
      "NS03",
      NS03_LUNCH,
    ).state;
    const result = startAgentRecommendation(state, "NS03");

    expect(currentRecommendation(result.state, "NS03")).toMatchObject({
      status: "failed",
      items: [],
    });
    expect(result.event?.data).toMatchObject({ status: "failed" });
  });

  it("없는 환자는 상태를 바꾸지 않고 이벤트도 없다", () => {
    const state = stateWith();
    const result = startAgentRecommendation(state, "NS99");

    expect(result).toEqual({ state, event: null });
  });
});
