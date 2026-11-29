/**
 * 화면 ③④ 임상 모의 픽스처: 환자 요약, 시연일 이전 13일 섭취 추이, 시연일 끼니 기록, 최신 판정,
 * 추천 카드·처방 초기값과 테스트 주입(`ClinicalOverrides`).
 *
 * - 환자 요약은 `clinicalPatients.ts`(시드 값)에 있다. 추이·판정·카드·처방은 팀 제안안 값이다.
 * - 시연일 행은 여기 두지 않는다. `clinicalQueries.ts`의 `demoDayIntake`가 발주와 `mealRecords`에서 계산한다.
 * - 카드 항목 모양은 백엔드 Fake 생성기(`patient-recommendation-api.md` '추천 생성' Fake)를 따른다.
 * - 날짜 산술은 `lib/calendarDate.ts`의 정수 산술만 쓰고 시스템 시계를 읽지 않는다.
 */
import type {
  Alert,
  DailyIntake,
  PatientDetail,
  Prescription,
  Recommendation,
  RecommendationItem,
} from "../api/patients";
import type { Meal } from "../api/provisional";
import { addDays } from "../lib/calendarDate";
import { buildDetails } from "./clinicalPatients";
import { applyRecordOverrides, assertKnownIds, mealOrderId } from "./fixtureUtils";
import type { MealIntake, MockClinical } from "./types";

/** 시연일 이전 추이 일수 */
export const HISTORY_DAYS = 13;

/** 초기 추천 카드(NS10)의 ID */
export const NS10_CARD_ID = "rec_fx_NS10";

/** Fake 생성기의 고정 근거 */
const FIXED_EVIDENCE = [{ doc_id: "espen_geriatrics", section: "R20" }] as const;

/** 환자별 이전 13일 섭취 수준 [열량 %, 단백질 %, 하루 변화 %p] (제안) */
const INTAKE_PROFILES: Readonly<Record<string, readonly [number, number, number]>> = {
  NS01: [90, 88, 0],
  NS02: [80, 72, 0],
  NS03: [70, 82, -1.5],
  NS04: [78, 70, 0],
  NS05: [85, 80, 0],
  NS06: [88, 85, 0],
  NS07: [76, 74, 0],
  NS08: [95, 92, 0],
  NS09: [77, 73, 0],
  NS10: [45, 42, -0.5],
};

/** 날마다 더하는 고정 흔들림(%p) */
const WOBBLE: readonly number[] = [0, 3, -2, 4, -3, 1, -1, 2, -4, 3, 0, -2, 1];

function buildHistory(detail: PatientDetail, demoDate: string): DailyIntake[] {
  const [energyBase, proteinBase, slope] = INTAKE_PROFILES[detail.patient_id] ?? [80, 80, 0];
  const { energy_kcal: kcalTarget, protein_g: proteinTarget, source } = detail.target;
  return WOBBLE.map((wobble, index) => {
    const shift = wobble + slope * (index - (HISTORY_DAYS - 1) / 2);
    const energy_kcal = Math.round((kcalTarget * (energyBase + shift)) / 100);
    const protein_g = Math.round((proteinTarget * (proteinBase + shift)) / 10) / 10;
    return {
      date: addDays(demoDate, index - HISTORY_DAYS),
      energy_kcal,
      protein_g,
      energy_pct: (energy_kcal / kcalTarget) * 100,
      protein_pct: (protein_g / proteinTarget) * 100,
      recorded_meals: 3,
      unrecorded_meals: 0,
      npo_meals: 0,
      target: { energy_kcal: kcalTarget, protein_g: proteinTarget, source },
    };
  });
}

/** 시연일 끼니 기록 [환자, 끼니, kcal, g]. 근거는 `scenarios.ts`의 기록 발주 */
const MEAL_RECORD_SEEDS: readonly (readonly [string, Meal, number, number])[] = [
  ["NS02", "breakfast", 420, 18.5],
  ["NS04", "breakfast", 450, 17],
  ["NS05", "breakfast", 560, 24],
  ["NS06", "breakfast", 610, 26.5],
  ["NS07", "breakfast", 400, 16],
  ["NS08", "breakfast", 680, 29.5],
  ["NS09", "breakfast", 480, 20],
  ["NS10", "breakfast", 280, 9],
  ["NS02", "lunch", 450, 20],
  ["NS07", "lunch", 470, 22],
  ["NS10", "lunch", 300, 12],
  // 전량 거부(`staff_zero_reason = refused`)는 0 kcal·0 g 기록이다
  ["NS06", "lunch", 0, 0],
];

function buildMealRecords(demoDate: string): Record<string, MealIntake> {
  return Object.fromEntries(
    MEAL_RECORD_SEEDS.map(([patientId, meal, energy_kcal, protein_g]) => [
      mealOrderId(patientId, demoDate, meal),
      { energy_kcal, protein_g },
    ]),
  );
}

type Nutrient = Alert["nutrients"][number];

function alert(
  patientId: string,
  level: Alert["level"],
  nutrients: readonly Nutrient[],
  avgPct: readonly [number, number],
  demoDate: string,
): Alert {
  return {
    alert_id: `alert_fx_${patientId}`,
    evaluated_at: `${addDays(demoDate, -1)}T19:00:00.000000`,
    level,
    nutrients: [...nutrients],
    period_start: addDays(demoDate, -7),
    period_end: addDays(demoDate, -1),
    evidence: [
      { nutrient: "energy", avg_pct: avgPct[0], low_days_streak: avgPct[0] <= 50 ? 7 : 0 },
      { nutrient: "protein", avg_pct: avgPct[1], low_days_streak: avgPct[1] <= 50 ? 7 : 0 },
    ],
    unrecorded_meals: 0,
  };
}

/** 초기 판정 표 [수준, 영양소, 열량·단백질 평균 %]. `null`은 판정 없음, 표에 없는 환자는 `none`이다 (제안) */
const ALERT_SEEDS: Readonly<
  Record<string, readonly [Alert["level"], readonly Nutrient[], readonly [number, number]] | null>
> = {
  NS01: null,
  NS03: ["caution", ["energy"], [68, 82]],
  NS10: ["warning", ["energy", "protein"], [44, 41]],
};

/** 초기 판정 분포 (제안): NS03 caution, NS10 warning, NS01 없음, 나머지 none */
function buildAlerts(
  patientIds: readonly string[],
  demoDate: string,
): Record<string, Alert | null> {
  return Object.fromEntries(
    patientIds.map((id): [string, Alert | null] => {
      if (!Object.hasOwn(ALERT_SEEDS, id)) {
        const [energy, protein] = INTAKE_PROFILES[id] ?? [80, 80];
        return [id, alert(id, "none", [], [energy, protein], demoDate)];
      }
      const seed = ALERT_SEEDS[id];
      return [id, seed ? alert(id, seed[0], seed[1], seed[2], demoDate) : null];
    }),
  );
}

function agentItem(
  item: Omit<RecommendationItem, "added_by" | "evidence" | "duration_days" | "review_date"> &
    Partial<Pick<RecommendationItem, "duration_days" | "review_date">>,
): RecommendationItem {
  return {
    duration_days: null,
    review_date: null,
    ...item,
    added_by: "agent",
    evidence: FIXED_EVIDENCE.map((ref) => ({ ...ref })),
  };
}

/** Fake 생성기 규칙의 카드 항목·주의 문구. `periodEnd`는 요약 기간의 끝(시연일)이다 */
export function fakeCardContent(
  latest: Alert | null,
  periodEnd: string,
): Pick<Recommendation, "items" | "cautions"> {
  const base = [
    agentItem({
      item_id: "fortify",
      type: "food_fortification",
      title: "식사 강화 7일",
      detail: "주식·반찬에 에너지·단백질을 더한다.",
      duration_days: 7,
    }),
    agentItem({
      item_id: "review",
      type: "monitoring_review",
      title: "재평가",
      detail: "섭취 추이를 다시 확인한다.",
      review_date: addDays(periodEnd, 7),
    }),
  ];
  const items =
    latest?.level === "warning"
      ? [
          ...base,
          agentItem({
            item_id: "ons",
            type: "ons",
            title: "경구영양보충 하루 400 kcal",
            detail: "",
          }),
        ]
      : base;
  const unrecorded = latest?.unrecorded_meals ?? 0;
  const cautions =
    unrecorded > 0
      ? [`미기록 끼니 ${unrecorded}개가 있어 섭취 추이가 실제와 다를 수 있습니다.`]
      : [];
  return { items, cautions };
}

function buildNs10Card(ns10Alert: Alert | null, demoDate: string): Recommendation {
  const at = `${addDays(demoDate, -1)}T19:00:01.000000`;
  return {
    recommendation_id: NS10_CARD_ID,
    patient_id: "NS10",
    alert_id: ns10Alert?.alert_id ?? null,
    status: "active",
    ...fakeCardContent(ns10Alert, demoDate),
    thread_id: null,
    last_modified_by: "agent",
    created_at: at,
    updated_at: at,
  };
}

function buildNs10Prescription(demoDate: string): Prescription {
  return {
    prescription_id: "rx_fx_NS10",
    patient_id: "NS10",
    recommendation_id: null,
    status: "confirmed",
    confirmed_at: `${addDays(demoDate, -5)}T10:00:00.000000`,
    items: [
      {
        item_id: "snack",
        type: "snack_addition",
        title: "오후 간식 추가",
        detail: "오후 3시에 두유 1팩을 더한다.",
        duration_days: 14,
        review_date: null,
        added_by: "doctor",
        evidence: [],
      },
    ],
  };
}

/** 테스트가 임상 초기값 위에 얹는 값. 모르는 환자·발주 ID는 던진다 */
export interface ClinicalOverrides {
  /** 환자별 최신 판정 교체 */
  alerts?: Readonly<Record<string, Alert | null>>;
  /** 발주별 끼니 기록 교체. `null`이면 뺀다 */
  mealRecords?: Readonly<Record<string, MealIntake | null>>;
  /** 카드 목록 전체 교체 */
  recommendations?: readonly Recommendation[];
  /** 처방 목록 전체 교체 */
  prescriptions?: readonly Prescription[];
  /** 추천 생성이 실패할 환자 ID 목록 */
  failGeneration?: readonly string[];
}

function assertOverrideIds(
  overrides: ClinicalOverrides,
  patientIds: ReadonlySet<string>,
  orderIds: ReadonlySet<string>,
): void {
  assertKnownIds(
    "환자",
    [
      ...Object.keys(overrides.alerts ?? {}),
      ...(overrides.failGeneration ?? []),
      ...(overrides.recommendations ?? []).map((r) => r.patient_id),
      ...(overrides.prescriptions ?? []).map((p) => p.patient_id),
    ],
    patientIds,
  );
  assertKnownIds("발주", Object.keys(overrides.mealRecords ?? {}), orderIds);
}

/** 임상 초기 상태를 매번 새 객체로 만든다 */
export function createClinicalState(args: {
  demoDate: string;
  patients: readonly { patient_id: string; room: string | null }[];
  orderIds: readonly string[];
  overrides?: ClinicalOverrides;
}): MockClinical {
  const { demoDate, patients, overrides = {} } = args;
  const patientIds = patients.map((p) => p.patient_id);
  assertOverrideIds(overrides, new Set(patientIds), new Set(args.orderIds));
  const details = buildDetails(patients, demoDate, addDays(demoDate, -HISTORY_DAYS));
  const alerts = { ...buildAlerts(patientIds, demoDate), ...overrides.alerts };
  return {
    details,
    history: Object.fromEntries(
      Object.values(details).map((d) => [d.patient_id, buildHistory(d, demoDate)]),
    ),
    mealRecords: applyRecordOverrides(buildMealRecords(demoDate), overrides.mealRecords ?? {}),
    alerts,
    recommendations: overrides.recommendations ?? [buildNs10Card(alerts.NS10 ?? null, demoDate)],
    prescriptions: overrides.prescriptions ?? [buildNs10Prescription(demoDate)],
    failGeneration: overrides.failGeneration ?? [],
    clockSeq: 0,
    idSeq: 1,
  };
}
