/**
 * 시스템 이벤트(SSE) 6종의 이름·데이터 타입·파서.
 *
 * - 정본: `docs/specs/photo-pipeline.md` '이벤트' 표(`photo.status_changed`·`intake.updated`·`alert.changed`),
 *   `docs/specs/patient-recommendation-api.md` 이벤트 표(`recommendation.created`·`recommendation.updated`·
 *   `prescription.confirmed`). `GET /api/events`는 OpenAPI에 없어 이름·타입을 손으로 둔다.
 * - 이벤트는 "무엇이 바뀌었는지"만 알린다. 화면은 받은 이벤트로 자원을 다시 읽는다.
 * - 파서는 화면이 쓰는 ID 필드(`REQUIRED_STRING_FIELDS`)만 문자열인지 확인하고, 나머지 필드는 계약을 믿는다.
 */
import type { components } from "./generated/schema";
import { PHOTO_STATUS_CHANGED_EVENT, type PhotoStatusChangedEvent } from "./provisional";

type Schemas = components["schemas"];

/** 이벤트 이름 6종 (정본 표 순서) */
export const SYSTEM_EVENT_NAMES = [
  PHOTO_STATUS_CHANGED_EVENT,
  "intake.updated",
  "alert.changed",
  "recommendation.created",
  "recommendation.updated",
  "prescription.confirmed",
] as const;

export type SystemEventName = (typeof SYSTEM_EVENT_NAMES)[number];

/** `intake.updated`: 끼니 결과(`apply_meal_outcome`) 커밋 뒤 */
export interface IntakeUpdatedEvent {
  patient_id: string;
  meal_order_id: string;
  date: string;
  at: string;
}

/** `alert.changed`: 판정 수준이 바뀐 커밋 뒤. 첫 판정이면 `previous_level`이 `null`이다 */
export interface AlertChangedEvent {
  patient_id: string;
  alert_id: string;
  level: Schemas["AlertLevel"];
  previous_level: Schemas["AlertLevel"] | null;
  at: string;
}

/** `recommendation.created`: 새 카드 커밋 뒤 (`active`·`failed` 모두) */
export interface RecommendationCreatedEvent {
  recommendation_id: string;
  patient_id: string;
  status: Schemas["RecommendationStatus"];
  at: string;
}

/** `recommendation.updated`: PATCH·대화 수정·포트 수정 커밋 뒤. 대화 수정이 아니면 `thread_id`가 `null`이다 */
export interface RecommendationUpdatedEvent {
  recommendation_id: string;
  patient_id: string;
  modified_by: Schemas["ModifiedBy"];
  thread_id: string | null;
  at: string;
}

/** `prescription.confirmed`: 확정·직접 작성 커밋 뒤. 직접 작성이면 `recommendation_id`가 `null`이다 */
export interface PrescriptionConfirmedEvent {
  prescription_id: string;
  patient_id: string;
  recommendation_id: string | null;
  at: string;
}

/** 이벤트 이름 → 데이터 타입. msw `sse<EventMap>` 제약(인덱스 시그니처)을 통과하도록 type 별칭으로 둔다 */
export type SystemEventDataMap = {
  [PHOTO_STATUS_CHANGED_EVENT]: PhotoStatusChangedEvent;
  "intake.updated": IntakeUpdatedEvent;
  "alert.changed": AlertChangedEvent;
  "recommendation.created": RecommendationCreatedEvent;
  "recommendation.updated": RecommendationUpdatedEvent;
  "prescription.confirmed": PrescriptionConfirmedEvent;
};

/** 이름으로 구분되는 이벤트 유니온 */
export type SystemEvent = {
  [N in SystemEventName]: { name: N; data: SystemEventDataMap[N] };
}[SystemEventName];

/**
 * 이벤트마다 화면이 쓰는 ID 필드. 이 필드가 문자열이 아니면 이벤트를 버린다.
 * `satisfies`로 필드 이름을 각 이벤트 데이터 타입의 키에 묶는다.
 */
const REQUIRED_STRING_FIELDS: Record<SystemEventName, readonly string[]> = {
  [PHOTO_STATUS_CHANGED_EVENT]: ["meal_plan_id", "photo_id"],
  "intake.updated": ["patient_id", "date"],
  "alert.changed": ["patient_id"],
  "recommendation.created": ["patient_id"],
  "recommendation.updated": ["patient_id"],
  "prescription.confirmed": ["patient_id"],
} satisfies { [N in SystemEventName]: readonly (keyof SystemEventDataMap[N] & string)[] };

/**
 * 메시지 데이터를 `name` 이벤트로 읽는다. 데이터가 없거나 JSON 오류이거나 객체가 아니거나,
 * 필수 ID 필드가 문자열이 아니면 `null`을 돌려준다.
 */
export function parseSystemEvent<N extends SystemEventName>(
  name: N,
  event: Event,
): Extract<SystemEvent, { name: N }> | null {
  if (!("data" in event) || typeof event.data !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(event.data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!REQUIRED_STRING_FIELDS[name].every((field) => typeof record[field] === "string")) {
    return null;
  }
  return { name, data: value } as Extract<SystemEvent, { name: N }>;
}
