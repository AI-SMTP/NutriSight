/**
 * 화면 ③④ 임상 모의 상태의 조회 순수 함수: 환자 목록, 현재 카드, 처방 이력, 시연일 추이와 기간 추이.
 *
 * - 정본: `docs/specs/patient-recommendation-api.md`('응답 모델', '일별 섭취 규칙').
 *   백엔드 `services/patients.py`의 `intake_trend`(398~407행)와 같은 기간·처방 필터를 쓴다.
 * - 시스템 시계를 읽지 않는다. 기준일은 `MockState.demoDate`다.
 */
import type {
  DailyIntake,
  IntakeTrend,
  PatientDetail,
  PatientListItem,
  Prescription,
  Recommendation,
} from "../api/patients";
import { addDays } from "../lib/calendarDate";
import type { MealIntake, MockOrder, MockState } from "./types";

const MEALS_PER_DAY = 3;

/** 환자 상세. 상세 픽스처에 없는 환자면 `undefined` */
export function patientDetail(state: MockState, patientId: string): PatientDetail | undefined {
  return Object.hasOwn(state.clinical.details, patientId)
    ? state.clinical.details[patientId]
    : undefined;
}

/** 추천 카드가 열려 있는지(`active`·`failed`). 새 카드를 저장하면 열린 카드는 `superseded`가 된다 */
export function isOpenCard(card: Recommendation): boolean {
  return card.status === "active" || card.status === "failed";
}

/** `GET /api/patients`: `patient_id` 순, 판정 필드는 최신 판정에서 읽는다 */
export function listPatientItems(state: MockState): PatientListItem[] {
  return [...state.patients]
    .sort((a, b) => a.patient_id.localeCompare(b.patient_id))
    .map((p) => {
      const alert = state.clinical.alerts[p.patient_id] ?? null;
      return {
        patient_id: p.patient_id,
        display_name: p.display_name,
        room: p.room,
        alert_level: alert?.level ?? null,
        alert_nutrients: alert ? [...alert.nutrients] : [],
      };
    });
}

/** 그 환자의 `active`·`failed` 중 최신 카드. 없으면 `null` */
export function currentRecommendation(state: MockState, patientId: string): Recommendation | null {
  const candidates = state.clinical.recommendations.filter(
    (r) => r.patient_id === patientId && isOpenCard(r),
  );
  return candidates.reduce<Recommendation | null>(
    (latest, card) =>
      latest === null ||
      card.created_at > latest.created_at ||
      (card.created_at === latest.created_at && card.recommendation_id > latest.recommendation_id)
        ? card
        : latest,
    null,
  );
}

/** 처방 이력(`confirmed_at` 내림차순, 같은 시각이면 `prescription_id` 내림차순 — 백엔드 정렬과 같다) */
export function patientPrescriptions(state: MockState, patientId: string): Prescription[] {
  return state.clinical.prescriptions
    .filter((p) => p.patient_id === patientId)
    .sort(
      (a, b) =>
        b.confirmed_at.localeCompare(a.confirmed_at) ||
        b.prescription_id.localeCompare(a.prescription_id),
    );
}

/** 그 환자의 시연일 발주 */
function demoDayOrders(state: MockState, patientId: string): MockOrder[] {
  const demoPlans = new Set(
    state.plans.filter((p) => p.date === state.demoDate).map((p) => p.meal_plan_id),
  );
  return state.orders.filter((o) => o.patient_id === patientId && demoPlans.has(o.meal_plan_id));
}

function scaledPct(total: number, recorded: number, target: number): number {
  return ((total * MEALS_PER_DAY) / recorded / target) * 100;
}

/**
 * 시연일 행(`daily_rows` 규칙). 기록 집합 R = `ordered`·`recorded`이고 끼니 기록이 있는 발주.
 * 합계와 기록 수는 같은 R로 센다. 미기록은 R 밖의 `ordered` 발주 중 처리 중(`pending`)이 아닌 것,
 * 금식은 `npo`·`cancelled` 발주다(백엔드 `NutritionEngine.daily_intake`와 같다).
 */
export function demoDayIntake(state: MockState, patientId: string): DailyIntake {
  return dayIntake(state, patientId, demoDayOrders(state, patientId));
}

function dayIntake(state: MockState, patientId: string, orders: readonly MockOrder[]): DailyIntake {
  const { mealRecords } = state.clinical;
  const recorded = orders.filter(
    (o) =>
      o.order_status === "ordered" &&
      o.record_status === "recorded" &&
      Object.hasOwn(mealRecords, o.meal_order_id),
  );
  const inR = new Set(recorded.map((o) => o.meal_order_id));
  const intakes: MealIntake[] = recorded.map((o) => mealRecords[o.meal_order_id]!);
  const target = state.clinical.details[patientId]!.target;
  const count = recorded.length;
  const energy = count === 0 ? null : intakes.reduce((sum, m) => sum + m.energy_kcal, 0);
  const protein = count === 0 ? null : intakes.reduce((sum, m) => sum + m.protein_g, 0);
  return {
    date: state.demoDate,
    energy_kcal: energy,
    protein_g: protein,
    energy_pct: energy === null ? null : scaledPct(energy, count, target.energy_kcal),
    protein_pct: protein === null ? null : scaledPct(protein, count, target.protein_g),
    recorded_meals: count,
    unrecorded_meals: orders.filter(
      (o) =>
        o.order_status === "ordered" && !inR.has(o.meal_order_id) && o.record_status !== "pending",
    ).length,
    npo_meals: orders.filter((o) => o.order_status === "npo" || o.order_status === "cancelled")
      .length,
    target: { energy_kcal: target.energy_kcal, protein_g: target.protein_g, source: target.source },
  };
}

/** `GET …/intake?days=`. 환자는 있어야 한다(없는 환자는 핸들러가 404로 거른다). `days`는 1 이상(범위 검사도 핸들러) */
export function intakeTrend(state: MockState, patientId: string, days: number): IntakeTrend {
  const end = state.demoDate;
  const start = addDays(end, -(days - 1));
  const history = (state.clinical.history[patientId] ?? []).filter((d) => d.date >= start);
  const orders = demoDayOrders(state, patientId);
  const today = orders.length > 0 ? [dayIntake(state, patientId, orders)] : [];
  // `patientPrescriptions`는 내림차순이므로 뒤집어 (confirmed_at, prescription_id) 오름차순으로 만든다
  const prescriptions = patientPrescriptions(state, patientId)
    .filter((p) => p.confirmed_at.slice(0, 10) >= start && p.confirmed_at.slice(0, 10) <= end)
    .map((p) => ({ prescription_id: p.prescription_id, confirmed_at: p.confirmed_at }))
    .toReversed();
  return {
    patient_id: patientId,
    period_start: start,
    period_end: end,
    days: [...history, ...today],
    prescriptions,
  };
}
