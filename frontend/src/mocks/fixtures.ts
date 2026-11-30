/**
 * 모의 API 픽스처: 시연일 세 끼 배식 계획, 환자 10명, 끼니별 발주와 식후·기준 사진의 초기 상태.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` 'MSW 픽스처'. 필드 이름·상태 값은 `docs/data-model.md`를 따른다.
 * - 값 출처: `data/seed/demo_seed.json`의 D0 배식 계획(메뉴·칸·위치·배식량·열량·단백질),
 *   환자(`room`·`display_name`). 칸 위치는 현재 시드 표기를 그대로 쓴다.
 * - 끼니별 상태 분포(팀 제안안): 아침은 기준 사진 등록·NS03 미기록·나머지 완료, 점심은 기준 사진 등록·
 *   미기록·처리 중·완료·재촬영 필요·완료(전량 거부)가 섞임, 저녁은 기준 사진 없음·모두 미기록.
 *   금식 환자(NS01)는 세 끼 모두 `npo`다. 취소(`cancelled`)는 기본값에 두지 않고 테스트가 주입한다.
 */
import type { AlertLevel } from "../api/patients";
import { mealPlanId, type Meal, type Slot } from "../api/provisional";
import { createClinicalState, type ClinicalOverrides } from "./clinicalFixtures";
import { applyRecordOverrides, assertKnownIds, mealOrderId } from "./fixtureUtils";
import {
  breakfastScenario,
  dinnerScenario,
  lunchScenario,
  type MealScenario,
  type PhotoSeed,
} from "./scenarios";
import type { MockChat, MockOrder, MockPatient, MockPhoto, MockPlan, MockState } from "./types";

export type { MockOrder, MockPatient, MockPhoto, MockPlan, MockState } from "./types";
export type { ClinicalOverrides } from "./clinicalFixtures";
export { mealOrderId } from "./fixtureUtils";

/** 시연일 D (시드 `seed_meta.demo_date`와 같은 값) */
export const DEMO_DATE = "2026-11-27";

/**
 * 세 끼 모두 금식인 환자. 시드 D0에서 금식 발주를 가진 환자(NS01)를 고르되, 시드는 점심만 `npo`이고
 * 아침·저녁은 `ordered`다. 여기서는 설계상 "1명은 npo"를 세 끼 모두에 적용해
 * 시드와 다르게 둔다(어느 끼니를 골라도 금식 배지가 보이도록 한 팀 제안안).
 */
export const NPO_PATIENT_ID = "NS01";

function patient(patient_id: string, room: string): MockPatient {
  return { patient_id, display_name: patient_id, room };
}

/** 환자 10명. `display_name`·`room`은 시드 값 */
const PATIENTS: readonly MockPatient[] = [
  patient("NS01", "301호"),
  patient("NS02", "301호"),
  patient("NS03", "302호"),
  patient("NS04", "302호"),
  patient("NS05", "303호"),
  patient("NS06", "303호"),
  patient("NS07", "304호"),
  patient("NS08", "304호"),
  patient("NS09", "305호"),
  patient("NS10", "305호"),
];

/** 칸 배치 (data-model.md 3절, 시드 표기). 순서가 곧 `slot_1`~`slot_6`이다 */
const SLOT_LAYOUT: readonly Pick<Slot, "position" | "dish_type">[] = [
  { position: "아랫줄 왼쪽", dish_type: "rice" },
  { position: "아랫줄 오른쪽", dish_type: "soup" },
  { position: "윗줄 1 (왼쪽 끝)", dish_type: "main" },
  { position: "윗줄 2", dish_type: "side" },
  { position: "윗줄 3", dish_type: "side" },
  { position: "윗줄 4 (오른쪽 끝)", dish_type: "kimchi" },
];

/** 칸별 [메뉴, 배식량 g, 열량 kcal, 단백질 g] (시드 D0) */
type SlotValues = readonly [string, number, number, number];

const D0_MENUS: Readonly<Record<Meal, readonly SlotValues[]>> = {
  breakfast: [
    ["쌀밥", 210, 300, 5],
    ["어묵국", 250, 60, 4],
    ["달걀야채찜", 90, 200, 17],
    ["시금치나물", 60, 90, 3],
    ["마늘종볶음", 50, 40, 1],
    ["열무김치", 40, 8, 0.7],
  ],
  lunch: [
    ["잡곡밥", 210, 320, 6],
    ["근대된장국", 250, 40, 2.5],
    ["소불고기", 90, 250, 25],
    ["애호박볶음", 60, 80, 2],
    ["어묵볶음", 50, 75, 4],
    ["배추김치", 40, 8, 0.6],
  ],
  dinner: [
    ["쌀밥", 210, 300, 5],
    ["맑은두부국", 250, 50, 4],
    ["동태조림", 90, 220, 23],
    ["무나물", 60, 80, 2],
    ["콩자반", 50, 70, 4.5],
    ["배추김치", 40, 8, 0.6],
  ],
};

export const MEALS: readonly Meal[] = ["breakfast", "lunch", "dinner"];

const SCENARIOS: Readonly<Record<Meal, MealScenario>> = {
  breakfast: breakfastScenario,
  lunch: lunchScenario,
  dinner: dinnerScenario,
};

/**
 * 경고 시나리오 기본값 (제안, 모의 전용): 끼니가 기록되면 NS03은 caution → warning(상승),
 * NS10은 warning → caution(오르지 않는 변화). 나머지 환자는 수준 유지다.
 */
const DEFAULT_ALERT_SCENARIOS: Readonly<Record<string, AlertLevel>> = {
  NS03: "warning",
  NS10: "caution",
};

/** 사진 씨앗에 파생 필드를 채운다: `updated_at = uploaded_at`, 완료 사진만 `outcome = no_change` */
function seededPhoto(
  seed: PhotoSeed,
  fields: Pick<MockPhoto, "kind" | "meal_plan_id" | "meal_order_id">,
): MockPhoto {
  return {
    ...seed,
    ...fields,
    outcome: seed.status === "done" ? "no_change" : null,
    error: null,
    updated_at: seed.uploaded_at,
  };
}

function buildSlots(meal: Meal): Slot[] {
  return D0_MENUS[meal].map(([menu_name, served_g, energy_kcal, protein_g], index) => ({
    slot_id: `slot_${index + 1}`,
    ...SLOT_LAYOUT[index]!,
    menu_name,
    served_g,
    energy_kcal,
    protein_g,
  }));
}

/** 한 끼의 배식 계획·발주·사진을 시나리오대로 만든다 */
function buildMeal(meal: Meal): { plan: MockPlan; orders: MockOrder[]; photos: MockPhoto[] } {
  const planId = mealPlanId(DEMO_DATE, meal);
  const scenario = SCENARIOS[meal];
  const baseline = scenario.baseline;
  const entries = PATIENTS.map((p) => ({
    patientId: p.patient_id,
    id: mealOrderId(p.patient_id, DEMO_DATE, meal),
    entry: scenario.orders[p.patient_id] ?? {},
  }));
  const orders = entries.map(({ patientId, id, entry }): MockOrder => ({
    meal_order_id: id,
    patient_id: patientId,
    meal_plan_id: planId,
    order_status: patientId === NPO_PATIENT_ID ? "npo" : "ordered",
    record_status: entry.record_status ?? "not_recorded",
    staff_zero_reason: entry.staff_zero_reason ?? null,
    post_photo_id: entry.photo?.photo_id ?? null,
  }));
  const postPhotos = entries.flatMap(({ id, entry }): MockPhoto[] =>
    entry.photo
      ? [seededPhoto(entry.photo, { kind: "post", meal_plan_id: planId, meal_order_id: id })]
      : [],
  );
  const baselinePhotos: MockPhoto[] = baseline
    ? [seededPhoto(baseline, { kind: "baseline", meal_plan_id: planId, meal_order_id: null })]
    : [];
  const plan: MockPlan = {
    meal_plan_id: planId,
    date: DEMO_DATE,
    meal,
    slots: buildSlots(meal),
    baseline_photo_id: baseline?.photo_id ?? null,
  };
  return { plan, orders, photos: [...baselinePhotos, ...postPhotos] };
}

/** 발주 덮어쓰기. `null`이면 그 발주를 뺀다(예: "발주 없음" 409 사례) */
export type OrderOverride = Partial<Omit<MockOrder, "meal_order_id">> | null;

/** 사진 덮어쓰기(ID·종류·끼니·발주 연결은 바꾸지 않는다) */
export type PhotoOverride = Partial<
  Pick<MockPhoto, "status" | "stage" | "uploaded_at" | "outcome" | "error" | "updated_at">
>;

/** 배식 계획 덮어쓰기(기준 사진 유무) */
export type PlanOverride = Partial<Pick<MockPlan, "baseline_photo_id">>;

/** 테스트가 픽스처 초기값 위에 주입하는 값 */
export interface StateOverrides {
  orders?: Readonly<Record<string, OrderOverride>>;
  photos?: Readonly<Record<string, PhotoOverride>>;
  plans?: Readonly<Record<string, PlanOverride>>;
  /** 환자·추천·처방 상태 부분 덮어쓰기(생성 실패 주입 `failGeneration` 포함) */
  clinical?: ClinicalOverrides;
  /** 경고 시나리오 전체 교체. `{}`이면 모든 환자가 수준 유지다 */
  alertScenarios?: Readonly<Record<string, AlertLevel>>;
  /** 섭취 추정 실패 주입 환자 ID 목록 */
  failNext?: readonly string[];
}

function applyOrderOverrides(
  orders: readonly MockOrder[],
  overrides: Readonly<Record<string, OrderOverride>>,
): MockOrder[] {
  assertKnownIds(
    "발주",
    Object.keys(overrides),
    orders.map((o) => o.meal_order_id),
  );
  const byId = Object.fromEntries(orders.map((o) => [o.meal_order_id, o]));
  const patched = Object.fromEntries(
    Object.entries(overrides).map(([id, override]) => [
      id,
      override === null ? null : { ...byId[id]!, ...override },
    ]),
  );
  return Object.values(applyRecordOverrides(byId, patched));
}

/** ID별 부분 덮어쓰기(사진·계획 공용). 없는 ID는 던진다 */
function applyPatches<T extends object>(
  label: string,
  items: readonly T[],
  idOf: (item: T) => string,
  patches: Readonly<Record<string, NoInfer<Partial<T>>>>,
): T[] {
  assertKnownIds(label, Object.keys(patches), items.map(idOf));
  return items.map((item) =>
    Object.hasOwn(patches, idOf(item)) ? { ...item, ...patches[idOf(item)] } : item,
  );
}

/** 빈 대화 상태(스레드·메시지·실행 중 턴·주입 표시 없음) */
function emptyChat(): MockChat {
  return {
    threads: [],
    messages: {},
    running: [],
    threadSeq: 1,
    failNextTurn: null,
    dropNextStream: false,
    holdDroppedTurn: false,
  };
}

/** 픽스처 초기 상태를 매번 새 객체로 만든다 */
export function createInitialState(options: { overrides?: StateOverrides } = {}): MockState {
  const meals = MEALS.map(buildMeal);
  const overrides = options.overrides ?? {};
  const fixtureOrders = meals.flatMap((m) => m.orders);
  const patientIds = PATIENTS.map((p) => p.patient_id);
  const alertScenarios = overrides.alertScenarios ?? DEFAULT_ALERT_SCENARIOS;
  const failNext = overrides.failNext ?? [];
  assertKnownIds("환자", [...Object.keys(alertScenarios), ...failNext], patientIds);
  return {
    demoDate: DEMO_DATE,
    patients: PATIENTS,
    plans: applyPatches(
      "배식 계획",
      meals.map((m) => m.plan),
      (p) => p.meal_plan_id,
      overrides.plans ?? {},
    ),
    orders: applyOrderOverrides(fixtureOrders, overrides.orders ?? {}),
    photos: applyPatches(
      "사진",
      meals.flatMap((m) => m.photos),
      (p) => p.photo_id,
      overrides.photos ?? {},
    ),
    nextPhotoSeq: 1,
    clinical: createClinicalState({
      demoDate: DEMO_DATE,
      patients: PATIENTS,
      orderIds: fixtureOrders.map((o) => o.meal_order_id),
      overrides: overrides.clinical,
    }),
    alertScenarios: { ...alertScenarios },
    failNext: [...failNext],
    chat: emptyChat(),
  };
}
