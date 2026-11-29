// 임상 모의 상태 전이(clinical.ts) 테스트: 모의 시계, 시연일 추이, 요청 검증, 카드·처방 전이.
import {
  cardOf,
  expectOk,
  initial,
  looseItem,
  NS10_CARD,
  OLD_STAMP,
  withCardStatus,
} from "../test/clinicalApi";
import { currentRecommendation, demoDayIntake, patientPrescriptions } from "./clinicalQueries";
import {
  confirmRecommendation,
  createAgentCard,
  createPrescription,
  patchRecommendation,
  regenerateRecommendation,
  setMealRecord,
  tick,
  type ClinicalResult,
} from "./clinical";
import { editByChat } from "./clinicalOutcome";
import { DEMO_DATE, mealOrderId } from "./fixtures";
import type { MockState } from "./types";

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;

/** NS10 카드의 현재 `updated_at`을 담은 PATCH 본문 */
function patchBody(state: MockState, items: unknown[] = [looseItem()]): Record<string, unknown> {
  return { items, expected_updated_at: cardOf(state, NS10_CARD).updated_at };
}

function confirmBody(state: MockState, itemIds: unknown = ["fortify"]): Record<string, unknown> {
  return { item_ids: itemIds, expected_updated_at: cardOf(state, NS10_CARD).updated_at };
}

describe("모의 시계", () => {
  it("연속 쓰기의 시각은 모두 시연일 날짜이고 형식을 따르며 문자열 순서로 증가한다", () => {
    let state = initial();
    const times: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const [next, at] = tick(state);
      state = next;
      times.push(at);
    }

    expect(times[0]).toBe(`${DEMO_DATE}T09:00:00.000000`);
    for (const at of times) {
      expect(at).toMatch(TIMESTAMP);
      expect(at.slice(0, 10)).toBe(DEMO_DATE);
    }
    expect([...times].sort()).toEqual(times);
    expect(new Set(times).size).toBe(times.length);
  });
});

describe("시연일 추이와 발주 정합", () => {
  it("NS02: 기록 2·미기록 1·금식 0, 섭취량은 아침+점심 합, %는 기록 끼니로 환산", () => {
    const row = demoDayIntake(initial(), "NS02");

    expect(row).toMatchObject({
      date: DEMO_DATE,
      recorded_meals: 2,
      unrecorded_meals: 1,
      npo_meals: 0,
      energy_kcal: 870,
      target: { energy_kcal: 1550, protein_g: 60, source: "team_set" },
    });
    expect(row.protein_g).toBeCloseTo(38.5);
    expect(row.energy_pct).toBeCloseTo(((870 * 3) / 2 / 1550) * 100);
    expect(row.protein_pct).toBeCloseTo(((38.5 * 3) / 2 / 60) * 100);
  });

  it("NS06: 기록 2(아침 완료·점심 전량 거부 0 kcal)·미기록 1", () => {
    const row = demoDayIntake(initial(), "NS06");

    expect(row).toMatchObject({ recorded_meals: 2, unrecorded_meals: 1, npo_meals: 0 });
    expect(row.energy_kcal).toBe(610);
    expect(row.protein_g).toBeCloseTo(26.5);
  });

  it("NS03: 기록 0·미기록 3, 섭취량·%는 null", () => {
    expect(demoDayIntake(initial(), "NS03")).toMatchObject({
      recorded_meals: 0,
      unrecorded_meals: 3,
      npo_meals: 0,
      energy_kcal: null,
      protein_g: null,
      energy_pct: null,
      protein_pct: null,
    });
  });

  it("NS01: 금식 3, 기록·미기록 0", () => {
    expect(demoDayIntake(initial(), "NS01")).toMatchObject({
      recorded_meals: 0,
      unrecorded_meals: 0,
      npo_meals: 3,
      energy_kcal: null,
    });
  });
});

describe("합계 대상 일치", () => {
  it("끼니 기록이 있어도 발주가 recorded가 아니면 기록 수와 열량 합 모두에서 빠진다", () => {
    const state = initial({
      orders: { [mealOrderId("NS02", DEMO_DATE, "lunch")]: { record_status: "failed" } },
    });

    expect(state.clinical.mealRecords[mealOrderId("NS02", DEMO_DATE, "lunch")]).toBeDefined();
    expect(demoDayIntake(state, "NS02")).toMatchObject({
      recorded_meals: 1,
      unrecorded_meals: 2,
      energy_kcal: 420,
    });
  });

  it("recorded 발주라도 끼니 기록이 없으면 기록 수와 합에서 빠진다", () => {
    const state = initial({
      clinical: { mealRecords: { [mealOrderId("NS02", DEMO_DATE, "lunch")]: null } },
    });

    expect(demoDayIntake(state, "NS02")).toMatchObject({ recorded_meals: 1, energy_kcal: 420 });
  });
});

describe("같은 meal_order_id 교체", () => {
  it("NS02 점심 기록을 바꾸면 기록 수는 2 그대로, 아침 기록은 남고 합은 아침+새 점심이다", () => {
    const lunchId = mealOrderId("NS02", DEMO_DATE, "lunch");
    const before = initial();

    const after = setMealRecord(before, lunchId, { energy_kcal: 100, protein_g: 5 });

    expect(after.clinical.mealRecords[mealOrderId("NS02", DEMO_DATE, "breakfast")]).toEqual({
      energy_kcal: 420,
      protein_g: 18.5,
    });
    expect(demoDayIntake(after, "NS02")).toMatchObject({ recorded_meals: 2, energy_kcal: 520 });
    expect(before.clinical.mealRecords[lunchId]).toEqual({ energy_kcal: 450, protein_g: 20 });
  });

  it("모르는 발주 ID는 던진다", () => {
    expect(() => setMealRecord(initial(), "NS99_x", { energy_kcal: 1, protein_g: 1 })).toThrow(
      /NS99_x/,
    );
  });
});

type Write = "patch" | "prescription" | "confirm";

function applyWrite(kind: Write, state: MockState, body: unknown): ClinicalResult<unknown> {
  if (kind === "patch") return patchRecommendation(state, NS10_CARD, body);
  if (kind === "prescription") return createPrescription(state, "NS10", body);
  return confirmRecommendation(state, NS10_CARD, body);
}

/** 위반 본문을 만든다. `stamp`는 NS10 카드의 `updated_at` */
type BodyOf = (stamp: string) => unknown;

const withItems =
  (items: unknown[]): BodyOf =>
  (stamp) => ({ items, expected_updated_at: stamp });
const prescriptionItems =
  (items: unknown[]): BodyOf =>
  () => ({ items });
const withIds =
  (ids: unknown): BodyOf =>
  (stamp) => ({ item_ids: ids, expected_updated_at: stamp });

const idsOf = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`);
const itemsOf = (n: number) => Array.from({ length: n }, (_, i) => looseItem({ item_id: `i${i}` }));

describe("요청 검증", () => {
  it.each<[string, Write, BodyOf]>([
    ["PATCH 최상위 추가 필드", "patch", (s) => ({ items: [], expected_updated_at: s, x: 1 })],
    ["직접 처방 최상위 추가 필드", "prescription", () => ({ items: [looseItem()], x: 1 })],
    [
      "확정 최상위 추가 필드",
      "confirm",
      (s) => ({ item_ids: ["fortify"], expected_updated_at: s, x: 1 }),
    ],
    ["본문이 객체가 아님", "patch", () => [1]],
    ["본문이 null", "confirm", () => null],
    ["PATCH items가 배열이 아님", "patch", (s) => ({ items: {}, expected_updated_at: s })],
    ["PATCH expected_updated_at 누락", "patch", () => ({ items: [] })],
    ["항목 추가 필드 added_by", "patch", withItems([looseItem({ added_by: "doctor" })])],
    ["항목 추가 필드 evidence", "prescription", prescriptionItems([looseItem({ evidence: [] })])],
    ["항목 필드 누락", "patch", withItems([{ item_id: "a", type: "other", title: "t" }])],
    ["type 7종 밖", "patch", withItems([looseItem({ type: "vitamin" })])],
    ["review_date 0000-01-01", "patch", withItems([looseItem({ review_date: "0000-01-01" })])],
    [
      "review_date 2026-02-30",
      "prescription",
      prescriptionItems([looseItem({ review_date: "2026-02-30" })]),
    ],
    ["review_date 2026-13-01", "patch", withItems([looseItem({ review_date: "2026-13-01" })])],
    ["review_date 2026/03/01", "patch", withItems([looseItem({ review_date: "2026/03/01" })])],
    ["duration_days true", "patch", withItems([looseItem({ duration_days: true })])],
    ['duration_days "7"', "patch", withItems([looseItem({ duration_days: "7" })])],
    ["duration_days 0", "patch", withItems([looseItem({ duration_days: 0 })])],
    ["duration_days 366", "patch", withItems([looseItem({ duration_days: 366 })])],
    ["duration_days 1.5", "patch", withItems([looseItem({ duration_days: 1.5 })])],
    ["title 빈 문자열", "patch", withItems([looseItem({ title: "" })])],
    ["title 101자", "patch", withItems([looseItem({ title: "가".repeat(101) })])],
    ["detail 1001자", "patch", withItems([looseItem({ detail: "a".repeat(1001) })])],
    ["item_id 공백", "patch", withItems([looseItem({ item_id: "a b" })])],
    ["item_id 33자", "patch", withItems([looseItem({ item_id: "a".repeat(33) })])],
    ["item_id 목록 안 중복", "prescription", prescriptionItems([looseItem(), looseItem()])],
    ["확정 item_ids 숫자 원소", "confirm", withIds([1])],
    ["확정 item_ids 빈 목록", "confirm", withIds([])],
    ["확정 item_ids 101개", "confirm", withIds(idsOf(101))],
    ["확정 item_ids 배열 아님", "confirm", withIds("fortify")],
    ["PATCH expected_updated_at 숫자", "patch", () => ({ items: [], expected_updated_at: 123 })],
    [
      "확정 expected_updated_at 숫자",
      "confirm",
      () => ({ item_ids: ["fortify"], expected_updated_at: 123 }),
    ],
    ["직접 처방 0개", "prescription", prescriptionItems([])],
    ["직접 처방 101개", "prescription", prescriptionItems(itemsOf(101))],
  ])("%s → 422(FastAPI detail 목록)", (_label, kind, bodyOf) => {
    const state = initial();

    const result = applyWrite(kind, state, bodyOf(cardOf(state, NS10_CARD).updated_at));

    expect(result).toMatchObject({ ok: false, status: 422 });
    if (!result.ok) {
      expect(Array.isArray(result.detail)).toBe(true);
      expect((result.detail as unknown[]).length).toBeGreaterThan(0);
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["review_date 0099-02-28", { review_date: "0099-02-28" }],
    ["review_date 2028-02-29", { review_date: "2028-02-29" }],
    ["duration_days null", { duration_days: null }],
    ["duration_days 365", { duration_days: 365 }],
    ["detail 빈 문자열", { detail: "" }],
    ["title 100자", { title: "가".repeat(100) }],
    ["item_id 32자", { item_id: "a".repeat(32) }],
  ])("%s는 받는다(PATCH·직접 처방)", (_label, overrides) => {
    const state = initial();

    expectOk(patchRecommendation(state, NS10_CARD, patchBody(state, [looseItem(overrides)])));
    expectOk(createPrescription(state, "NS10", { items: [looseItem(overrides)] }));
  });

  it("PATCH는 빈 items와 101개 이상을 받는다(상한 없음)", () => {
    const state = initial();

    expectOk(patchRecommendation(state, NS10_CARD, patchBody(state, [])));
    expectOk(patchRecommendation(state, NS10_CARD, patchBody(state, itemsOf(101))));
  });
});

describe("422가 409보다 먼저", () => {
  const badItem = looseItem({ review_date: "2026-02-30" });

  it("PATCH: 위반과 오래된 expected_updated_at을 함께 보내면 409가 아니라 422를 돌려준다", () => {
    const state = initial();
    const body = { items: [badItem], expected_updated_at: OLD_STAMP };

    expect(patchRecommendation(state, NS10_CARD, body)).toMatchObject({ ok: false, status: 422 });
  });

  it("확정: 위반과 오래된 expected_updated_at을 함께 보내면 409가 아니라 422를 돌려준다", () => {
    const state = initial();
    const body = { item_ids: [1], expected_updated_at: OLD_STAMP };

    expect(confirmRecommendation(state, NS10_CARD, body)).toMatchObject({ ok: false, status: 422 });
  });

  it("not_editable 카드에도 요청 검증이 먼저다(PATCH·확정)", () => {
    const state = expectOk(regenerateRecommendation(initial(), "NS10")).state;
    const stamp = cardOf(state, NS10_CARD).updated_at;

    expect(
      patchRecommendation(state, NS10_CARD, { items: [badItem], expected_updated_at: stamp }),
    ).toMatchObject({ ok: false, status: 422 });
    expect(
      confirmRecommendation(state, NS10_CARD, { item_ids: [], expected_updated_at: stamp }),
    ).toMatchObject({ ok: false, status: 422 });
  });

  it("없는 카드에도 요청 검증이 먼저다", () => {
    expect(
      patchRecommendation(initial(), "rec_nope", { items: [badItem], expected_updated_at: "x" }),
    ).toMatchObject({ ok: false, status: 422 });
  });
});

describe("PATCH 판정 순서", () => {
  it("없는 카드는 404", () => {
    const state = initial();

    expect(patchRecommendation(state, "rec_nope", patchBody(state))).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("active가 아닌 카드는 409 not_editable", () => {
    const state = expectOk(regenerateRecommendation(initial(), "NS10")).state;

    expect(patchRecommendation(state, NS10_CARD, patchBody(state))).toEqual({
      ok: false,
      status: 409,
      detail: "not_editable",
    });
  });

  it("updated_at 불일치는 409 stale", () => {
    const state = initial();
    const body = { items: [], expected_updated_at: OLD_STAMP };

    expect(patchRecommendation(state, NS10_CARD, body)).toEqual({
      ok: false,
      status: 409,
      detail: "stale",
    });
  });

  it("active 아님과 stale이 겹치면 not_editable이 먼저다", () => {
    const state = expectOk(regenerateRecommendation(initial(), "NS10")).state;
    const body = { items: [], expected_updated_at: OLD_STAMP };

    expect(patchRecommendation(state, NS10_CARD, body)).toMatchObject({ detail: "not_editable" });
  });
});

describe("PATCH 병합", () => {
  it("기존 항목은 type·added_by·evidence 유지, 새 항목은 doctor·빈 근거, 빠진 항목은 삭제", () => {
    const state = initial();
    const before = cardOf(state, NS10_CARD);
    const body = patchBody(state, [
      looseItem({ item_id: "new_1", title: "간식" }),
      looseItem({ item_id: "fortify", type: "other", title: "식사 강화 14일", duration_days: 14 }),
    ]);

    const result = expectOk(patchRecommendation(state, NS10_CARD, body));

    expect(result.value.items.map((i) => i.item_id)).toEqual(["new_1", "fortify"]);
    expect(result.value.items[0]).toMatchObject({
      added_by: "doctor",
      evidence: [],
      title: "간식",
    });
    expect(result.value.items[1]).toEqual({
      ...before.items[0],
      title: "식사 강화 14일",
      detail: "",
      duration_days: 14,
      review_date: null,
    });
    expect(result.value).toMatchObject({ last_modified_by: "doctor", thread_id: null });
    expect(cardOf(result.state, NS10_CARD)).toEqual(result.value);
    expect(result.value.updated_at > before.updated_at).toBe(true);
    expect(cardOf(state, NS10_CARD)).toEqual(before);
  });

  it("recommendation.updated 하나를 발행한다", () => {
    const state = initial();

    const result = expectOk(patchRecommendation(state, NS10_CARD, patchBody(state)));

    expect(result.events).toEqual([
      {
        name: "recommendation.updated",
        data: {
          recommendation_id: NS10_CARD,
          patient_id: "NS10",
          modified_by: "doctor",
          thread_id: null,
          at: result.value.updated_at,
        },
      },
    ]);
  });
});

describe("확정", () => {
  it("처방 항목은 item_ids 순서가 아니라 카드 순서이고 중복은 하나로 취급한다", () => {
    const state = initial();

    const result = expectOk(
      confirmRecommendation(state, NS10_CARD, confirmBody(state, ["ons", "fortify", "ons"])),
    );

    expect(result.value.items.map((i) => i.item_id)).toEqual(["fortify", "ons"]);
    expect(result.value).toMatchObject({
      patient_id: "NS10",
      recommendation_id: NS10_CARD,
      status: "confirmed",
    });
    expect(result.value.prescription_id).toMatch(/^rx_mock_\d+$/);
    expect(result.value.confirmed_at).toMatch(TIMESTAMP);
    const card = cardOf(result.state, NS10_CARD);
    expect(card.status).toBe("confirmed");
    expect(card.updated_at > cardOf(state, NS10_CARD).updated_at).toBe(true);
    expect(result.state.clinical.prescriptions).toContainEqual(result.value);
  });

  it("prescription.confirmed 하나만 발행한다", () => {
    const state = initial();

    const result = expectOk(confirmRecommendation(state, NS10_CARD, confirmBody(state)));

    expect(result.events).toEqual([
      {
        name: "prescription.confirmed",
        data: {
          prescription_id: result.value.prescription_id,
          patient_id: "NS10",
          recommendation_id: NS10_CARD,
          at: result.value.confirmed_at,
        },
      },
    ]);
  });

  it("판정 순서: 404 → not_editable → stale → 카드에 없는 item_id 422(문자열)", () => {
    const state = initial();
    const done = expectOk(regenerateRecommendation(state, "NS10")).state;
    const old = { item_ids: ["nope"], expected_updated_at: OLD_STAMP };

    expect(confirmRecommendation(state, "rec_nope", old)).toMatchObject({ status: 404 });
    expect(confirmRecommendation(done, NS10_CARD, old)).toMatchObject({
      status: 409,
      detail: "not_editable",
    });
    expect(confirmRecommendation(state, NS10_CARD, old)).toMatchObject({
      status: 409,
      detail: "stale",
    });
    const unknown = confirmRecommendation(
      state,
      NS10_CARD,
      confirmBody(state, ["fortify", "nope"]),
    );
    expect(unknown).toMatchObject({ ok: false, status: 422 });
    if (!unknown.ok) expect(typeof unknown.detail).toBe("string");
  });
});

describe("다시 만들기", () => {
  it("이전 active 카드를 superseded로 바꾸고 새 카드의 alert_id는 최신 판정 ID다", () => {
    const state = initial();

    const result = expectOk(regenerateRecommendation(state, "NS10"));

    expect(cardOf(result.state, NS10_CARD).status).toBe("superseded");
    expect(result.value).toMatchObject({
      patient_id: "NS10",
      status: "active",
      alert_id: state.clinical.alerts.NS10?.alert_id,
      last_modified_by: "agent",
      thread_id: null,
    });
    expect(result.value.recommendation_id).toMatch(/^rec_mock_\d+$/);
    expect(result.value.items.map((i) => i.item_id)).toEqual(["fortify", "review", "ons"]);
    expect(result.value.created_at).toBe(result.value.updated_at);
    expect(currentRecommendation(result.state, "NS10")).toEqual(result.value);
    expect(result.events).toEqual([
      {
        name: "recommendation.created",
        data: {
          recommendation_id: result.value.recommendation_id,
          patient_id: "NS10",
          status: "active",
          at: result.value.created_at,
        },
      },
    ]);
  });

  it("판정이 없는 환자도 만든다(alert_id null), 경고가 아니면 ons 없음", () => {
    const result = expectOk(regenerateRecommendation(initial(), "NS01"));

    expect(result.value.alert_id).toBeNull();
    expect(result.value.items.map((i) => i.item_id)).toEqual(["fortify", "review"]);
    expect(result.value.items[1]?.review_date).toBe("2026-12-04");
  });

  it("미기록 끼니가 있는 판정이면 주의 문구를 넣는다", () => {
    const base = initial();
    const ns03 = base.clinical.alerts.NS03;
    if (!ns03) throw new Error("NS03 판정이 없다");
    const state = initial({ clinical: { alerts: { NS03: { ...ns03, unrecorded_meals: 2 } } } });

    expect(expectOk(regenerateRecommendation(state, "NS03")).value.cautions).toEqual([
      "미기록 끼니 2개가 있어 섭취 추이가 실제와 다를 수 있습니다.",
    ]);
  });

  it("confirmed 카드는 대체하지 않는다", () => {
    const state = initial();
    const confirmed = expectOk(confirmRecommendation(state, NS10_CARD, confirmBody(state))).state;

    const result = expectOk(regenerateRecommendation(confirmed, "NS10"));

    expect(cardOf(result.state, NS10_CARD).status).toBe("confirmed");
  });

  it("없는 환자는 404", () => {
    expect(regenerateRecommendation(initial(), "NS99")).toMatchObject({ ok: false, status: 404 });
  });
});

describe("다시 만들기 생성 실패", () => {
  it("failed 카드를 만들고 이전 카드를 superseded로 바꾸며 주입을 하나 소모한다", () => {
    const state = initial({ clinical: { failGeneration: ["NS10"] } });

    const failed = expectOk(regenerateRecommendation(state, "NS10"));

    expect(cardOf(failed.state, NS10_CARD).status).toBe("superseded");
    expect(failed.value).toMatchObject({
      status: "failed",
      items: [],
      cautions: [],
      alert_id: state.clinical.alerts.NS10?.alert_id,
    });
    expect(failed.state.clinical.failGeneration).toEqual([]);
    expect(failed.events).toEqual([
      {
        name: "recommendation.created",
        data: {
          recommendation_id: failed.value.recommendation_id,
          patient_id: "NS10",
          status: "failed",
          at: failed.value.created_at,
        },
      },
    ]);

    const again = expectOk(regenerateRecommendation(failed.state, "NS10"));

    expect(cardOf(again.state, failed.value.recommendation_id).status).toBe("superseded");
    expect(again.value.status).toBe("active");
  });
});

describe("직접 처방", () => {
  it("recommendation_id null 처방을 만들고 카드는 건드리지 않는다", () => {
    const state = initial();

    const result = expectOk(createPrescription(state, "NS10", { items: [looseItem()] }));

    expect(result.value).toMatchObject({
      patient_id: "NS10",
      recommendation_id: null,
      status: "confirmed",
    });
    expect(result.value.items).toEqual([{ ...looseItem(), added_by: "doctor", evidence: [] }]);
    expect(result.state.clinical.recommendations).toEqual(state.clinical.recommendations);
    expect(result.events).toEqual([
      {
        name: "prescription.confirmed",
        data: {
          prescription_id: result.value.prescription_id,
          patient_id: "NS10",
          recommendation_id: null,
          at: result.value.confirmed_at,
        },
      },
    ]);
  });

  it("없는 환자는 404(요청 검증 뒤)", () => {
    expect(createPrescription(initial(), "NS99", { items: [looseItem()] })).toMatchObject({
      status: 404,
    });
    expect(createPrescription(initial(), "NS99", { items: [] })).toMatchObject({ status: 422 });
  });
});

describe("처방 이력 정렬", () => {
  it("같은 시각 처방은 prescription_id 내림차순으로 돌려준다", () => {
    const state = initial();
    const base = state.clinical.prescriptions.find((p) => p.patient_id === "NS10");
    if (!base) throw new Error("NS10 처방이 없다");
    const twins = ["rx_a", "rx_c", "rx_b"].map((id) => ({ ...base, prescription_id: id }));
    const crowded: MockState = {
      ...state,
      clinical: { ...state.clinical, prescriptions: twins },
    };

    expect(patientPrescriptions(crowded, "NS10").map((p) => p.prescription_id)).toEqual([
      "rx_c",
      "rx_b",
      "rx_a",
    ]);
  });
});

describe("에이전트 카드", () => {
  it("createAgentCard는 인자 alert_id로 카드를 저장하고 recommendation.created를 발행한다", () => {
    const result = expectOk(createAgentCard(initial(), "NS03", "alert_x"));

    expect(result.value).toMatchObject({
      patient_id: "NS03",
      alert_id: "alert_x",
      status: "active",
    });
    expect(result.events.map((e) => e.name)).toEqual(["recommendation.created"]);
  });
});

describe("쓰기 시각과 이벤트", () => {
  it("모든 쓰기의 시각이 앞선 쓰기보다 크고 ID가 겹치지 않으며 이벤트는 쓰기마다 하나다", () => {
    let state = initial();
    const times: string[] = [];
    const ids: string[] = [];
    const names: string[] = [];

    const patched = expectOk(
      patchRecommendation(state, NS10_CARD, patchBody(state, [looseItem()])),
    );
    state = patched.state;
    times.push(patched.value.updated_at);
    names.push(...patched.events.map((e) => e.name));

    const regenerated = expectOk(regenerateRecommendation(state, "NS10"));
    state = regenerated.state;
    times.push(regenerated.value.updated_at);
    ids.push(regenerated.value.recommendation_id);
    names.push(...regenerated.events.map((e) => e.name));

    const newCard = regenerated.value.recommendation_id;
    const confirmed = expectOk(
      confirmRecommendation(state, newCard, {
        item_ids: ["fortify"],
        expected_updated_at: regenerated.value.updated_at,
      }),
    );
    state = confirmed.state;
    times.push(cardOf(state, newCard).updated_at);
    ids.push(confirmed.value.prescription_id);
    names.push(...confirmed.events.map((e) => e.name));

    const direct = expectOk(createPrescription(state, "NS02", { items: [looseItem()] }));
    times.push(direct.value.confirmed_at);
    ids.push(direct.value.prescription_id);
    names.push(...direct.events.map((e) => e.name));

    expect([...times].sort()).toEqual(times);
    expect(new Set(times).size).toBe(times.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(names).toEqual([
      "recommendation.updated",
      "recommendation.created",
      "prescription.confirmed",
      "prescription.confirmed",
    ]);
  });
});

describe("대화 카드 수정 editByChat", () => {
  const THREAD = "thr_0123456789abcdef0123456789abcdef";

  it("active 카드 끝에 chat_followup(monitoring_review·agent)을 더하고 기존 항목은 그대로 둔다", () => {
    const state = initial();
    const before = cardOf(state, NS10_CARD);

    const result = editByChat(state, "NS10", THREAD);

    expect(result).not.toBeNull();
    const saved = expectOk(result!);
    expect(saved.value.items.slice(0, -1)).toEqual(before.items);
    expect(saved.value.items.at(-1)).toMatchObject({
      item_id: "chat_followup",
      type: "monitoring_review",
      added_by: "agent",
      evidence: [],
    });
    expect(cardOf(saved.state, NS10_CARD)).toEqual(saved.value);
    expect(cardOf(state, NS10_CARD)).toEqual(before);
  });

  it("chat_followup이 이미 있으면 설명만 바꾸고 항목 수는 그대로다", () => {
    const first = expectOk(editByChat(initial(), "NS10", THREAD)!);
    const added = first.value.items.at(-1)!;

    const second = expectOk(editByChat(first.state, "NS10", THREAD)!);

    expect(second.value.items).toHaveLength(first.value.items.length);
    const updated = second.value.items.at(-1)!;
    expect(updated.detail).not.toBe(added.detail);
    expect({ ...updated, detail: added.detail }).toEqual(added);
  });

  it("카드 last_modified_by는 chat, thread_id는 그 스레드, updated_at은 새 모의 시각이다", () => {
    const state = initial();
    const [, nextAt] = tick(state);

    const saved = expectOk(editByChat(state, "NS10", THREAD)!);

    expect(saved.value).toMatchObject({
      last_modified_by: "chat",
      thread_id: THREAD,
      updated_at: nextAt,
    });
    expect(saved.value.updated_at > cardOf(state, NS10_CARD).updated_at).toBe(true);
  });

  it("recommendation.updated(modified_by chat, thread_id 포함) 하나를 낸다", () => {
    const saved = expectOk(editByChat(initial(), "NS10", THREAD)!);

    expect(saved.events).toEqual([
      {
        name: "recommendation.updated",
        data: {
          recommendation_id: NS10_CARD,
          patient_id: "NS10",
          modified_by: "chat",
          thread_id: THREAD,
          at: saved.value.updated_at,
        },
      },
    ]);
  });

  it("active 카드가 없으면 null이다(카드 없음·failed 카드)", () => {
    const failed = withCardStatus(initial(), NS10_CARD, "failed");

    expect(editByChat(initial(), "NS03", THREAD)).toBeNull();
    expect(editByChat(failed, "NS10", THREAD)).toBeNull();
  });
});
