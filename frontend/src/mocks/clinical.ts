/**
 * 화면 ③④ 임상 모의 상태의 전이 순수 함수: 모의 시계, 추천 카드·처방 쓰기, 끼니 기록 넣기.
 * 끼니 기록 반영·자동 추천·외부 카드 수정은 `clinicalOutcome.ts`, 조회 함수는 `clinicalQueries.ts`,
 * 요청 검사기는 `clinicalValidation.ts`에 있다.
 *
 * - 정본: `docs/specs/patient-recommendation-api.md`('일별 섭취 규칙', '낙관적 잠금과 카드 수정',
 *   '추천 생성', 이벤트 표). 필드 이름·상태 값은 `docs/data-model.md`를 따른다.
 * - 쓰기는 받은 상태를 고치지 않고 `{ ok: true, state, value, events }` 또는 `{ ok: false, status, detail }`을
 *   돌려준다. 핸들러가 성공한 상태를 저장하고 `events`를 차례로 발행한다.
 * - 시각은 시스템 시계가 아니라 시연일에 고정한 모의 시계(`tick`)로 만든다.
 */
import type { components } from "../api/generated/schema";
import type { ItemInput, Prescription, Recommendation, RecommendationItem } from "../api/patients";
import type { ConflictReason } from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";
import { zeroPad } from "../lib/calendarDate";
import { fakeCardContent } from "./clinicalFixtures";
import { isOpenCard, patientDetail } from "./clinicalQueries";
import {
  validateConfirmBody,
  validatePatchBody,
  validatePrescriptionBody,
  type Validated,
} from "./clinicalValidation";
import { NOT_FOUND_DETAIL } from "./errorHandlers";
import { withoutFirst } from "./fixtureUtils";
import type { MealIntake, MockClinical, MockState } from "./types";
import type { WriteFailure, WriteSuccess } from "./writeResult";

/**
 * 임상 쓰기 결과. `operations.ts`의 `Outcome`에 발행할 이벤트(성공)와 응답 `detail`(실패)을 더한 모양이라
 * 핸들러의 `commit` 하나가 둘 다 처리한다. 422는 요청 검증 실패다.
 */
export type ClinicalResult<T> = WriteSuccess<T> | (WriteFailure & { readonly detail: unknown });

type Failure = Extract<ClinicalResult<never>, { ok: false }>;

/** 없는 대상 404 결과(대화 모의 `chat.ts`도 쓴다) */
export const NOT_FOUND: Failure = { ok: false, status: 404, detail: NOT_FOUND_DETAIL };

function conflict(reason: ConflictReason): Failure {
  return { ok: false, status: 409, detail: reason };
}

/** 요청 검증 실패를 422 결과로 바꾼다 */
function unprocessable(failed: Extract<Validated<unknown>, { ok: false }>): Failure {
  return { ok: false, status: 422, detail: failed.detail };
}

/** 성공 결과: 상태를 저장하고 이벤트 하나를 발행한다 */
export function succeed<T>(state: MockState, value: T, event: SystemEvent): ClinicalResult<T> {
  return { ok: true, state, value, events: [event] };
}

/** 모의 시계 시작 시각(시연일 09:00:00)의 초 */
const CLOCK_START_S = 9 * 3600;

// ── 모의 시계와 ID ────────────────────────────────────────────────────────

/**
 * 다음 시각(`YYYY-MM-DDTHH:MM:SS.ffffff`, 날짜는 시연일)과 시계를 한 칸 진행한 상태.
 * 한계: 시각은 시연일 09:00에서 1초씩 늘어 24시를 넘으면(`clockSeq` 54000 이상) 시 자리가 "24" 이상이 되어
 * 형식이 깨진다. 파일럿 시연에서 닿을 수 없는 양이라 따로 막지 않는다.
 */
export function tick(state: MockState): [MockState, string] {
  const seconds = CLOCK_START_S + state.clinical.clockSeq;
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const time = clock.map((part) => zeroPad(part, 2)).join(":");
  const next = withClinical(state, { clockSeq: state.clinical.clockSeq + 1 });
  return [next, `${state.demoDate}T${time}.000000`];
}

function nextId(state: MockState, prefix: "rec" | "rx"): [MockState, string] {
  const seq = state.clinical.idSeq;
  return [withClinical(state, { idSeq: seq + 1 }), `${prefix}_mock_${seq}`];
}

export function withClinical(state: MockState, patch: Partial<MockClinical>): MockState {
  return { ...state, clinical: { ...state.clinical, ...patch } };
}

// ── 쓰기 ──────────────────────────────────────────────────────────────────

export function updateCard(state: MockState, card: Recommendation): MockState {
  return withClinical(state, {
    recommendations: state.clinical.recommendations.map((r) =>
      r.recommendation_id === card.recommendation_id ? card : r,
    ),
  });
}

/** 카드 쓰기 공통 판정: 없음 404 → `active` 아님 409 → `updated_at` 불일치 409 */
function editableCard(
  state: MockState,
  recId: string,
  expected: string,
): { readonly ok: true; readonly card: Recommendation } | Failure {
  const card = state.clinical.recommendations.find((r) => r.recommendation_id === recId);
  if (!card) return NOT_FOUND;
  if (card.status !== "active") return conflict("not_editable");
  if (card.updated_at !== expected) return conflict("stale");
  return { ok: true, card };
}

/** 생성 실패 주입을 하나 소모한다. 그 환자가 목록에 없으면 `null` */
function consumeFailure(state: MockState, patientId: string): MockState | null {
  const failGeneration = withoutFirst(state.clinical.failGeneration, patientId);
  return failGeneration === null ? null : withClinical(state, { failGeneration });
}

/**
 * 새 카드 저장 공통 규칙(`save_generated_card`): 그 환자의 `active`·`failed` 카드를 `superseded`로 바꾸고
 * 새 카드를 넣는다. 생성 실패 주입이 있으면 `failed`·빈 항목, 아니면 Fake 생성기 모양의 `active` 카드다.
 */
function saveGeneratedCard(
  state: MockState,
  patientId: string,
  alertId: string | null,
): ClinicalResult<Recommendation> {
  if (!patientDetail(state, patientId)) return NOT_FOUND;
  const consumed = consumeFailure(state, patientId);
  const [afterClock, at] = tick(consumed ?? state);
  const [afterId, recId] = nextId(afterClock, "rec");
  const content = consumed
    ? { items: [], cautions: [] }
    : fakeCardContent(state.clinical.alerts[patientId] ?? null, state.demoDate);
  const card: Recommendation = {
    recommendation_id: recId,
    patient_id: patientId,
    alert_id: alertId,
    status: consumed ? "failed" : "active",
    ...content,
    thread_id: null,
    last_modified_by: "agent",
    created_at: at,
    updated_at: at,
  };
  // 대체되는 카드는 상태만 바꾼다(백엔드 `supersede_open_cards`는 `updated_at`을 건드리지 않는다)
  const superseded = afterId.clinical.recommendations.map((r) =>
    r.patient_id === patientId && isOpenCard(r) ? { ...r, status: "superseded" as const } : r,
  );
  return succeed(withClinical(afterId, { recommendations: [...superseded, card] }), card, {
    name: "recommendation.created",
    data: { recommendation_id: recId, patient_id: patientId, status: card.status, at },
  });
}

function doctorItem(input: ItemInput): RecommendationItem {
  return { ...input, added_by: "doctor", evidence: [] };
}

/** PATCH 병합: 기존 항목은 `type`·`added_by`·`evidence` 유지, 새 항목은 의사 항목 */
function mergeDoctorEdit(card: Recommendation, inputs: readonly ItemInput[]): RecommendationItem[] {
  return inputs.map((input) => {
    const existing = card.items.find((i) => i.item_id === input.item_id);
    if (!existing) return doctorItem(input);
    const { title, detail, duration_days, review_date } = input;
    return { ...existing, title, detail, duration_days, review_date };
  });
}

/**
 * 카드 항목 수정 저장 공통부: 모의 시계를 한 칸 진행하고 `last_modified_by`·`thread_id`·`updated_at`을
 * 갱신해 카드를 교체한 뒤 `recommendation.updated`를 낸다. 의사 PATCH·개발 전역의 외부 수정(`thread_id`
 * 생략 → `null`)과 대화 수정(`chat` + 스레드 ID)이 함께 쓴다.
 */
export function saveEditedCard(
  state: MockState,
  card: Recommendation,
  items: RecommendationItem[],
  modifiedBy: components["schemas"]["ModifiedBy"],
  threadId: string | null = null,
): ClinicalResult<Recommendation> {
  const [next, at] = tick(state);
  const updated: Recommendation = {
    ...card,
    items,
    last_modified_by: modifiedBy,
    thread_id: threadId,
    updated_at: at,
  };
  return succeed(updateCard(next, updated), updated, {
    name: "recommendation.updated",
    data: {
      recommendation_id: card.recommendation_id,
      patient_id: card.patient_id,
      modified_by: modifiedBy,
      thread_id: threadId,
      at,
    },
  });
}

/** `PATCH /api/recommendations/{id}`: 422(검증) → 404 → 409 `not_editable` → 409 `stale` */
export function patchRecommendation(
  state: MockState,
  recId: string,
  body: unknown,
): ClinicalResult<Recommendation> {
  const parsed = validatePatchBody(body);
  if (!parsed.ok) return unprocessable(parsed);
  const editable = editableCard(state, recId, parsed.value.expected_updated_at);
  if (!editable.ok) return editable;
  const { card } = editable;
  return saveEditedCard(state, card, mergeDoctorEdit(card, parsed.value.items), "doctor");
}

function savePrescription(
  state: MockState,
  fields: Pick<Prescription, "patient_id" | "recommendation_id" | "items">,
  at: string,
): ClinicalResult<Prescription> {
  const [next, prescriptionId] = nextId(state, "rx");
  const prescription: Prescription = {
    prescription_id: prescriptionId,
    status: "confirmed",
    confirmed_at: at,
    ...fields,
  };
  const saved = withClinical(next, {
    prescriptions: [...next.clinical.prescriptions, prescription],
  });
  return succeed(saved, prescription, {
    name: "prescription.confirmed",
    data: {
      prescription_id: prescriptionId,
      patient_id: fields.patient_id,
      recommendation_id: fields.recommendation_id,
      at,
    },
  });
}

/** `POST /api/recommendations/{id}/confirm`: 422(검증) → 404 → 409 → 카드에 없는 `item_id` 422(문자열) */
export function confirmRecommendation(
  state: MockState,
  recId: string,
  body: unknown,
): ClinicalResult<Prescription> {
  const parsed = validateConfirmBody(body);
  if (!parsed.ok) return unprocessable(parsed);
  const editable = editableCard(state, recId, parsed.value.expected_updated_at);
  if (!editable.ok) return editable;
  const { card } = editable;
  const chosen = new Set(parsed.value.item_ids);
  const unknown = [...chosen].filter((id) => !card.items.some((i) => i.item_id === id));
  if (unknown.length > 0) {
    return { ok: false, status: 422, detail: `카드에 없는 item_id: ${unknown.join(", ")}` };
  }
  const [next, at] = tick(state);
  const confirmed = updateCard(next, { ...card, status: "confirmed", updated_at: at });
  const items = card.items.filter((i) => chosen.has(i.item_id));
  return savePrescription(
    confirmed,
    { patient_id: card.patient_id, recommendation_id: recId, items },
    at,
  );
}

/** `POST …/recommendation/regenerate`(수동 생성). 없는 환자 404, 그 밖에는 생성 실패도 성공(`failed` 카드) */
export function regenerateRecommendation(
  state: MockState,
  patientId: string,
): ClinicalResult<Recommendation> {
  return saveGeneratedCard(state, patientId, state.clinical.alerts[patientId]?.alert_id ?? null);
}

/** 경고 상승 때 에이전트 카드를 만든다(시연 전이가 쓴다) */
export function createAgentCard(
  state: MockState,
  patientId: string,
  alertId: string | null,
): ClinicalResult<Recommendation> {
  return saveGeneratedCard(state, patientId, alertId);
}

/** `POST /api/patients/{id}/prescriptions`: 422(검증) → 404. 카드는 건드리지 않는다 */
export function createPrescription(
  state: MockState,
  patientId: string,
  body: unknown,
): ClinicalResult<Prescription> {
  const parsed = validatePrescriptionBody(body);
  if (!parsed.ok) return unprocessable(parsed);
  if (!patientDetail(state, patientId)) return NOT_FOUND;
  const [next, at] = tick(state);
  return savePrescription(
    next,
    { patient_id: patientId, recommendation_id: null, items: parsed.value.items.map(doctorItem) },
    at,
  );
}

/** 끼니 기록을 넣거나 교체한다. 모르는 발주 ID는 던진다 */
export function setMealRecord(
  state: MockState,
  mealOrderId: string,
  intake: MealIntake,
): MockState {
  if (!state.orders.some((o) => o.meal_order_id === mealOrderId)) {
    throw new Error(`발주가 없다: ${mealOrderId}`);
  }
  return withClinical(state, {
    mealRecords: { ...state.clinical.mealRecords, [mealOrderId]: { ...intake } },
  });
}
