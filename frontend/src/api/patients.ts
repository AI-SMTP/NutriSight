/**
 * 화면 ③(환자별 대시보드)의 환자·추천·처방 API 호출.
 *
 * - 정본: `docs/specs/patient-recommendation-api.md` 'HTTP API' 표. 필드 이름과 상태 값은
 *   `docs/data-model.md`를 따른다.
 * - `provisional.ts`와 같은 규칙을 따른다: `apiClient`를 공용 요청 도우미(`send`·`readBody`·`segment`·
 *   `CALL_OPTIONS`)로 부르고, 오류는 `ApiError.kind`로 분류한다. 추천 카드 쓰기(`patchRecommendation`·
 *   `confirmRecommendation`)만 409 본문 `detail`을 `ApiError.reason`으로 전달한다.
 * - 요청·응답 타입은 생성 타입(`generated/schema.d.ts`)의 별칭이다.
 */
import { apiClient } from "./client";
import type { components } from "./generated/schema";
import {
  CALL_OPTIONS,
  readArrayBody,
  readBody,
  readNullableBody,
  REASON_CALL_OPTIONS,
  requireArrayFields,
  segment,
  send,
  type ReadOptions,
} from "./provisional";

type Schemas = components["schemas"];

// ── 요청·응답 타입 (생성 타입 별칭) ──────────────────────────────────────

/** `GET /api/patients` 원소. `alert_level`·`alert_nutrients`는 최신 판정 */
export type PatientListItem = Schemas["PatientListItem"];
/** `GET /api/patients/{id}` 200 */
export type PatientDetail = Schemas["PatientDetail"];
/** `GET /api/patients/{id}/intake` 200 */
export type IntakeTrend = Schemas["IntakeTrend"];
/** 섭취 추이의 하루 (`IntakeTrend.days` 원소) */
export type DailyIntake = Schemas["DailyIntakeOut"];
/** `GET /api/patients/{id}/alert` 200 (판정이 없으면 `null`) */
export type Alert = Schemas["AlertOut"];
/** 경고 수준 (`alerts.level`) */
export type AlertLevel = Schemas["AlertLevel"];
/** 추천 카드 (`GET /api/patients/{id}/recommendation` 200, 없으면 `null`) */
export type Recommendation = Schemas["RecommendationOut"];
/** 추천 카드·처방의 항목 */
export type RecommendationItem = Schemas["ItemOut"];
/** 항목 쓰기 입력 (PATCH·직접 처방). `added_by`·`evidence`는 보내지 않는다 */
export type ItemInput = Schemas["ItemInput"];
/** 확정 처방 */
export type Prescription = Schemas["PrescriptionOut"];
/** 처방 항목 종류 7종 */
export type PrescriptionType = Schemas["PrescriptionType"];
/** 항목을 더한 주체 */
export type AddedBy = Schemas["AddedBy"];
/** 추천 카드를 마지막으로 고친 주체 */
export type ModifiedBy = Schemas["ModifiedBy"];

// ── 계약 필드 ────────────────────────────────────────────────────────────

const PATIENT_KEYS: readonly (keyof PatientDetail & string)[] = [
  "patient_id",
  "display_name",
  "room",
  "age",
  "sex",
  "height_cm",
  "bmi",
  "latest_weight",
  "weight_change_30d",
  "conditions",
  "ckd_dialysis",
  "diet_restrictions",
  "assessments",
  "target",
];

const INTAKE_KEYS: readonly (keyof IntakeTrend & string)[] = [
  "patient_id",
  "period_start",
  "period_end",
  "days",
  "prescriptions",
];

const ALERT_KEYS: readonly (keyof Alert & string)[] = [
  "alert_id",
  "evaluated_at",
  "level",
  "nutrients",
  "period_start",
  "period_end",
  "evidence",
  "unrecorded_meals",
];

const RECOMMENDATION_KEYS: readonly (keyof Recommendation & string)[] = [
  "recommendation_id",
  "patient_id",
  "alert_id",
  "status",
  "items",
  "cautions",
  "thread_id",
  "last_modified_by",
  "created_at",
  "updated_at",
];

const PRESCRIPTION_KEYS: readonly (keyof Prescription & string)[] = [
  "prescription_id",
  "patient_id",
  "recommendation_id",
  "status",
  "confirmed_at",
  "items",
];

function patientParams(patientId: string): { path: { patient_id: string } } {
  return { path: { patient_id: segment(patientId) } };
}

function recommendationParams(recId: string): { path: { recommendation_id: string } } {
  return { path: { recommendation_id: segment(recId) } };
}

// ── 호출 함수 (참조 문서 'HTTP API' 표) ──────────────────────────────────

/** `GET /api/patients` — 환자 목록(`patient_id` 순) */
export async function listPatients(options: ReadOptions = {}): Promise<PatientListItem[]> {
  const { signal } = options;
  const response = await send(
    () => apiClient.GET("/api/patients", { signal, ...CALL_OPTIONS }),
    signal,
  );
  return readArrayBody<PatientListItem>(response, signal);
}

/** `GET /api/patients/{id}` — 환자 요약. 404는 없는 환자 */
export async function getPatient(
  patientId: string,
  options: ReadOptions = {},
): Promise<PatientDetail> {
  const { signal } = options;
  const params = patientParams(patientId);
  const response = await send(
    () => apiClient.GET("/api/patients/{patient_id}", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readBody<PatientDetail>(response, PATIENT_KEYS, signal);
}

/** `GET /api/patients/{id}/intake?days=` — 시연일을 끝으로 하는 `days`일(기본 14) 섭취 추이 */
export async function getIntakeTrend(
  patientId: string,
  days = 14,
  options: ReadOptions = {},
): Promise<IntakeTrend> {
  const { signal } = options;
  const params = { ...patientParams(patientId), query: { days } };
  const response = await send(
    () => apiClient.GET("/api/patients/{patient_id}/intake", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readBody<IntakeTrend>(response, INTAKE_KEYS, signal, ["days", "prescriptions"]);
}

/** `GET /api/patients/{id}/alert` — 최신 판정. 판정이 없으면 `null` */
export async function getAlert(
  patientId: string,
  options: ReadOptions = {},
): Promise<Alert | null> {
  const { signal } = options;
  const params = patientParams(patientId);
  const response = await send(
    () => apiClient.GET("/api/patients/{patient_id}/alert", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readNullableBody<Alert>(response, ALERT_KEYS, signal);
}

/** `GET /api/patients/{id}/recommendation` — 현재 추천 카드. 없으면 `null` */
export async function getRecommendation(
  patientId: string,
  options: ReadOptions = {},
): Promise<Recommendation | null> {
  const { signal } = options;
  const params = patientParams(patientId);
  const response = await send(
    () =>
      apiClient.GET("/api/patients/{patient_id}/recommendation", {
        params,
        signal,
        ...CALL_OPTIONS,
      }),
    signal,
  );
  return readNullableBody<Recommendation>(response, RECOMMENDATION_KEYS, signal, ["items"]);
}

/** `PATCH /api/recommendations/{id}` — 카드 항목 전체 교체(200). 409는 `reason`(`stale`·`not_editable`)을 담는다 */
export async function patchRecommendation(
  recId: string,
  items: readonly ItemInput[],
  expectedUpdatedAt: string,
): Promise<Recommendation> {
  const params = recommendationParams(recId);
  const response = await send(() =>
    apiClient.PATCH("/api/recommendations/{recommendation_id}", {
      params,
      body: { items: [...items], expected_updated_at: expectedUpdatedAt },
      ...REASON_CALL_OPTIONS,
    }),
  );
  return readBody<Recommendation>(response, RECOMMENDATION_KEYS, undefined, ["items"]);
}

/** `POST /api/recommendations/{id}/confirm` — 고른 항목으로 처방 확정(201). 409는 `reason`을 담는다 */
export async function confirmRecommendation(
  recId: string,
  itemIds: readonly string[],
  expectedUpdatedAt: string,
): Promise<Prescription> {
  const params = recommendationParams(recId);
  const response = await send(() =>
    apiClient.POST("/api/recommendations/{recommendation_id}/confirm", {
      params,
      body: { item_ids: [...itemIds], expected_updated_at: expectedUpdatedAt },
      ...REASON_CALL_OPTIONS,
    }),
  );
  return readBody<Prescription>(response, PRESCRIPTION_KEYS, undefined, ["items"]);
}

/** `POST /api/patients/{id}/recommendation/regenerate` — 추천 카드 다시 만들기(201) */
export async function regenerateRecommendation(patientId: string): Promise<Recommendation> {
  const params = patientParams(patientId);
  const response = await send(() =>
    apiClient.POST("/api/patients/{patient_id}/recommendation/regenerate", {
      params,
      ...CALL_OPTIONS,
    }),
  );
  return readBody<Recommendation>(response, RECOMMENDATION_KEYS, undefined, ["items"]);
}

/** `POST /api/patients/{id}/prescriptions` — 의사 직접 처방(201) */
export async function createPrescription(
  patientId: string,
  items: readonly ItemInput[],
): Promise<Prescription> {
  const params = patientParams(patientId);
  const response = await send(() =>
    apiClient.POST("/api/patients/{patient_id}/prescriptions", {
      params,
      body: { items: [...items] },
      ...CALL_OPTIONS,
    }),
  );
  return readBody<Prescription>(response, PRESCRIPTION_KEYS, undefined, ["items"]);
}

/** `GET /api/patients/{id}/prescriptions` — 처방 이력(확정 시각 내림차순) */
export async function listPrescriptions(
  patientId: string,
  options: ReadOptions = {},
): Promise<Prescription[]> {
  const { signal } = options;
  const params = patientParams(patientId);
  const response = await send(
    () =>
      apiClient.GET("/api/patients/{patient_id}/prescriptions", {
        params,
        signal,
        ...CALL_OPTIONS,
      }),
    signal,
  );
  const list = await readArrayBody<Prescription>(response, signal);
  // 이력 패널이 각 처방의 `items`를 바로 `map`으로 그린다
  for (const prescription of list) {
    requireArrayFields<Prescription>(prescription, ["items"], response.status);
  }
  return list;
}
