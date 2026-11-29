/**
 * 시스템 이벤트 → 재조회 대상 순수 함수(`docs/specs/frontend-doctor-status.md` 'SSE 구독과 재조회 대상' 표).
 *
 * - 이벤트 이름마다 반드시 한 줄이 있도록 이벤트 이름 전체를 키로 갖는 표(`{ [N in SystemEventName]: … }`,
 *   `Record<SystemEventName, …>`에 이벤트별 데이터 타입을 붙인 형태)로 둔다. 이름을 하나 빼면 타입 검사가 실패한다.
 * - 연결 `open`은 이벤트가 아니므로 여기서 다루지 않는다. 각 화면 훅이 보이는 자원 전부를 다시 읽는다.
 * - 화면 ③④가 같은 표를 쓰므로 `features/shared/`에 둔다 (제안).
 */
import { mealPlanId, type Meal } from "../../api/provisional";
import type { SystemEvent, SystemEventDataMap, SystemEventName } from "../../api/systemEvents";

/** 화면 ③의 자원 */
export type DoctorResource =
  "patients" | "detail" | "trend" | "alert" | "recommendation" | "prescriptions";

/** 화면 ④의 선택(날짜·끼니) */
export interface StatusSelection {
  date: string;
  meal: Meal;
}

/** 이벤트 이름 전체를 키로 갖고, 줄마다 그 이벤트의 데이터 타입을 받는 표 */
type EventTable<Context, R> = {
  [N in SystemEventName]: (data: SystemEventDataMap[N], context: Context) => R;
};

const NONE: readonly DoctorResource[] = [];

/** 보는 환자(`patientId`)의 이벤트일 때만 `resources`를 돌려준다 */
function forViewed(
  eventPatientId: string,
  patientId: string | null,
  resources: readonly DoctorResource[],
): readonly DoctorResource[] {
  return patientId !== null && eventPatientId === patientId ? resources : NONE;
}

/** 화면 ③: 이벤트 → 재조회할 자원 (`patientId`는 보고 있는 환자, 없으면 `null`) */
const DOCTOR_TABLE: EventTable<string | null, readonly DoctorResource[]> = {
  "photo.status_changed": () => NONE,
  // 수준이 같은 채 평균·연속 일수·미기록 수가 바뀌거나 첫 판정이 `none`이면 `alert.changed`가 없으므로 경고도 읽는다
  "intake.updated": (data, patientId) => [
    "patients",
    ...forViewed(data.patient_id, patientId, ["trend", "alert"]),
  ],
  "alert.changed": (data, patientId) => [
    "patients",
    ...forViewed(data.patient_id, patientId, ["alert"]),
  ],
  "recommendation.created": (data, patientId) =>
    forViewed(data.patient_id, patientId, ["recommendation"]),
  "recommendation.updated": (data, patientId) =>
    forViewed(data.patient_id, patientId, ["recommendation"]),
  // 섭취 추이는 처방 확정 날짜 표시선 때문에 읽는다
  "prescription.confirmed": (data, patientId) =>
    forViewed(data.patient_id, patientId, ["prescriptions", "recommendation", "trend"]),
};

/** 화면 ④: 이벤트가 고른 날짜·끼니의 사진 목록을 바꾸는지 */
const STATUS_TABLE: EventTable<StatusSelection, boolean> = {
  "photo.status_changed": (data, { date, meal }) => data.meal_plan_id === mealPlanId(date, meal),
  // 전량 기록은 사진 이벤트 없이 판단 불가 사진의 연결을 끊으므로 날짜로 다시 읽는다
  "intake.updated": (data, { date }) => data.date === date,
  "alert.changed": () => false,
  "recommendation.created": () => false,
  "recommendation.updated": () => false,
  "prescription.confirmed": () => false,
};

/** 표에서 이벤트 이름의 줄을 골라 그 데이터로 부른다 */
function route<Context, R>(table: EventTable<Context, R>, event: SystemEvent, context: Context): R {
  // 이름과 데이터의 짝은 `SystemEvent` 유니온이 보장한다. TS는 이 상관관계를 좁히지 못해 넓혀 부른다.
  const rule = table[event.name] as (data: SystemEvent["data"], context: Context) => R;
  return rule(event.data, context);
}

/** 화면 ③에서 이 이벤트로 다시 읽을 자원 */
export function doctorRefetchTargets(
  event: SystemEvent,
  patientId: string | null,
): ReadonlySet<DoctorResource> {
  return new Set(route(DOCTOR_TABLE, event, patientId));
}

/** 화면 ④에서 이 이벤트로 사진 목록을 다시 읽을지 */
export function statusShouldRefetch(event: SystemEvent, selection: StatusSelection): boolean {
  return route(STATUS_TABLE, event, selection);
}
