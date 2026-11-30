/**
 * 모의 처리 단계의 상태 전이(순수 함수). 받은 상태를 고치지 않고 새 상태를 돌려준다.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` 'MSW 처리 단계'·'기준 사진 교체와 재분석 예약'(처리 단계 순서, 기준 사진 최초
 *   등록·교체 규칙, 사진 상태 ↔ `record_status` 대응),
 *   시스템 구조 4절 상태 표, 8-1절 `photo.status_changed` 데이터, `docs/specs/photo-pipeline.md` '처리 단계'
 *   (기록 반영 트랜잭션과 `recommendation` 단계).
 * - 단계: `uploaded → queued → analyzing(intake) → analyzing(nutrition) → analyzing(alert) → (analyzing(recommendation) →) done`.
 *   `nutrition`·`alert` 중간 전이는 모의 전용이다(실제 백엔드는 기록 반영을 한 트랜잭션에서 끝낸다).
 * - `analyzing(alert)` 다음은 `applyMealOutcome`이 끼니 기록·발주 `recorded`·판정·사진 다음 상태를 한 번에 만든다.
 *   수준이 오르면 사진만 `analyzing(recommendation)`으로 두고, 그다음은 결과와 무관하게
 *   `done(recommendation, warning_raised)`다. 섭취량은 배식 계획의 60%로 고정한다(제안, 모의 전용).
 * - 모의 결과가 `not_determinable`·`failed`면 섭취 추정(`intake`) 단계에서 끝난다(시스템 구조 4절:
 *   사진 전체 판단 불가는 섭취 추정 단계에서 끝남. 실패는 모의 단순화로 같은 단계에 둔다).
 * - 모의 처리 실패·판단 불가는 끼니 기록·판정을 바꾸지 않고 `intake.updated`를 내지 않는다(제안, 모의 전용).
 *   실제 백엔드는 이 경우에도 `apply_meal_outcome`을 실행한다(`photo-pipeline.md` 214·222행).
 * - `photo.status_changed`의 `outcome`은 done 이벤트에만 싣는다(모의 전용).
 */
import type {
  PhotoOutcome,
  PhotoStage,
  PhotoStatus,
  PhotoStatusChangedEvent,
  RecordStatus,
} from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";
import { recordMeal, type LevelChange } from "./clinicalOutcome";
import { withoutFirst } from "./fixtureUtils";
import { findPhoto, planOf } from "./operations";
import type { MealIntake, MockPlan, MockPhoto, MockState } from "./types";

/** 식후 사진 처리의 최종 결과(테스트가 주입) */
export type MockResult = "done" | "not_determinable" | "failed";

/** 사진 다음 상태. `outcome`·`error`는 없으면 `null`로 비운다 */
export interface Step {
  readonly status: PhotoStatus;
  readonly stage: PhotoStage | null;
  readonly outcome?: PhotoOutcome | null;
  readonly error?: string | null;
}

export const QUEUED: Step = { status: "queued", stage: null };

/** 모의 섭취 추정 실패의 `error` */
export const MOCK_FAILURE_ERROR = "intake: mock failure";

/** 사진 기록의 섭취 비율 (제안, 모의 전용 고정 값) */
const PHOTO_INTAKE_FRACTION = 0.6;

/** 수준 변화별 `analyzing(alert)` 다음 단계 */
const STEP_AFTER_ALERT: Readonly<Record<LevelChange, Step>> = {
  rose: { status: "analyzing", stage: "recommendation" },
  changed: { status: "done", stage: "alert", outcome: "alert_changed" },
  same: { status: "done", stage: "alert", outcome: "no_change" },
};

/** 추천 단계 다음(카드 생성 결과와 무관) */
const RECOMMENDATION_DONE: Step = {
  status: "done",
  stage: "recommendation",
  outcome: "warning_raised",
};

const TERMINAL: ReadonlySet<PhotoStatus> = new Set<PhotoStatus>([
  "done",
  "not_determinable",
  "failed",
]);

export function isTerminal(status: PhotoStatus): boolean {
  return TERMINAL.has(status);
}

/** 섭취 추정 단계의 결과 */
function afterIntake(result: MockResult): Step {
  if (result === "done") return { status: "analyzing", stage: "nutrition" };
  if (result === "failed") return { status: "failed", stage: "intake", error: MOCK_FAILURE_ERROR };
  return { status: result, stage: "intake" };
}

/**
 * 분석 중 사진의 다음 단계. `alert` 다음은 끼니 기록 결과에 달려 있어 여기서 정하지 않는다
 * (`applyMealOutcome`). 그래서 `alert`면 `null`이다.
 */
function nextAnalyzing(stage: PhotoStage | null, result: MockResult): Step | null {
  switch (stage) {
    case "intake":
      return afterIntake(result);
    case "nutrition":
      return { status: "analyzing", stage: "alert" };
    case "recommendation":
      return RECOMMENDATION_DONE;
    default:
      return null;
  }
}

/** 다음 단계. 진행할 단계가 없는 상태(`waiting_baseline`·종료 상태)와 `analyzing(alert)`면 `null` */
export function nextStep(photo: MockPhoto, result: MockResult): Step | null {
  switch (photo.status) {
    case "uploaded":
      return QUEUED;
    case "queued":
      return { status: "analyzing", stage: "intake" };
    case "analyzing":
      return nextAnalyzing(photo.stage, result);
    default:
      return null;
  }
}

/** 사진이 그 분석 단계에 있는지 */
export function isAnalyzingAt(photo: MockPhoto, stage: PhotoStage): boolean {
  return photo.status === "analyzing" && photo.stage === stage;
}

/** 수동 모드 정지 지점이자 섭취 추정 결과를 정하는 지점(`analyzing(intake)`)인지 */
export function isManualStop(photo: MockPhoto): boolean {
  return isAnalyzingAt(photo, "intake");
}

/**
 * 사진 상태 → 발주 `record_status` (시스템 구조 4절 표). 수준이 올라 `analyzing(recommendation)`에 있는
 * 사진은 기록 반영 트랜잭션이 이미 끝났으므로 `recorded`다(`photo-pipeline.md` 처리 단계 5).
 */
export function recordStatusFor(status: PhotoStatus, stage: PhotoStage | null): RecordStatus {
  if (status === "analyzing" && stage === "recommendation") return "recorded";
  switch (status) {
    case "done":
      return "recorded";
    case "not_determinable":
      return "not_determinable";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

/**
 * 사진을 `step`으로 바꾸고, 그 사진이 지금 연결된 발주(`post_photo_id`)의 `record_status`도 함께 바꾼다.
 * 연결이 끊긴 사진(재촬영·전량 기록)이면 발주는 그대로 둔다.
 */
export function applyStep(state: MockState, photoId: string, step: Step, at: string): MockState {
  const recordStatus = recordStatusFor(step.status, step.stage);
  const fields = {
    status: step.status,
    stage: step.stage,
    outcome: step.outcome ?? null,
    error: step.error ?? null,
    updated_at: at,
  };
  return {
    ...state,
    photos: state.photos.map((p) => (p.photo_id === photoId ? { ...p, ...fields } : p)),
    orders: state.orders.map((o) =>
      o.post_photo_id === photoId ? { ...o, record_status: recordStatus } : o,
    ),
  };
}

/** 식후 사진의 `photo.status_changed` 데이터. `outcome`은 `done`에만 붙인다(사진의 실제 값) */
export function postPhotoEvent(
  state: MockState,
  photo: MockPhoto,
  at: string,
): PhotoStatusChangedEvent {
  const event: PhotoStatusChangedEvent = {
    photo_id: photo.photo_id,
    kind: "post",
    patient_id: photoPatientId(state, photo),
    meal_plan_id: photo.meal_plan_id,
    meal_order_id: photo.meal_order_id,
    status: photo.status,
    stage: photo.stage,
    at,
  };
  return photo.status === "done" ? { ...event, outcome: photo.outcome ?? "no_change" } : event;
}

/** 기준 사진 저장 직후의 이벤트(참조 문서 'MSW 처리 단계', 시스템 구조 3-1절 4단계) */
export function baselineEvent(photo: MockPhoto, at: string): PhotoStatusChangedEvent {
  return {
    photo_id: photo.photo_id,
    kind: "baseline",
    meal_plan_id: photo.meal_plan_id,
    patient_id: null,
    meal_order_id: null,
    status: "uploaded",
    stage: null,
    at,
  };
}

/** 기준 사진 등록으로 다시 처리할 사진. `restart`는 지금 `queued`부터, `reserve`는 지금 처리 뒤 한 번 더 */
export interface ReprocessTargets {
  readonly restart: readonly string[];
  readonly reserve: readonly string[];
}

const RESTART_ON_FIRST: ReadonlySet<PhotoStatus> = new Set<PhotoStatus>(["waiting_baseline"]);
const RESTART_ON_REPLACE: ReadonlySet<PhotoStatus> = new Set<PhotoStatus>([
  "done",
  "not_determinable",
  "failed",
  "waiting_baseline",
]);
const RESERVE_ON_REPLACE: ReadonlySet<PhotoStatus> = new Set<PhotoStatus>(["queued", "analyzing"]);

/**
 * 기준 사진 등록 때 다시 처리할 식후 사진을 고른다. 대상은 그 끼니에서 전량 기록(`staff_zero_reason`)이
 * 없고 현재 연결된 식후 사진이 있는 발주의 사진이다.
 * - 최초 등록: `waiting_baseline` 사진만 `restart`.
 * - 교체: `done`·`not_determinable`·`failed`·`waiting_baseline`은 `restart`, `queued`·`analyzing`은 `reserve`.
 */
export function reprocessTargets(
  state: MockState,
  mealPlanId: string,
  replaced: boolean,
): ReprocessTargets {
  const linked = state.orders
    .filter((o) => o.meal_plan_id === mealPlanId && o.staff_zero_reason === null)
    .flatMap((o) => findPhoto(state, o.post_photo_id) ?? []);
  const pick = (statuses: ReadonlySet<PhotoStatus>) =>
    linked.filter((p) => statuses.has(p.status)).map((p) => p.photo_id);
  if (!replaced) {
    return { restart: pick(RESTART_ON_FIRST), reserve: [] };
  }
  return { restart: pick(RESTART_ON_REPLACE), reserve: pick(RESERVE_ON_REPLACE) };
}

/** 사진 기록의 섭취량: 배식 계획 열량·단백질 합의 고정 비율 (제안, 모의 전용) */
function photoIntake(plan: MockPlan | undefined): MealIntake {
  const slots = plan?.slots ?? [];
  const sum = (pick: (slot: MockPlan["slots"][number]) => number) =>
    slots.reduce((total, slot) => total + pick(slot), 0) * PHOTO_INTAKE_FRACTION;
  return { energy_kcal: sum((s) => s.energy_kcal), protein_g: sum((s) => s.protein_g) };
}

interface MealOutcomeApplied {
  readonly state: MockState;
  /** `intake.updated`, (수준이 바뀌었으면) `alert.changed` */
  readonly events: readonly SystemEvent[];
  /** 사진이 옮겨 간 다음 상태 */
  readonly photoStep: Step;
}

/**
 * `analyzing(alert)` 다음 전이(모의 전용): 한 번의 상태 계산 안에서 (1) `recordMeal`로 끼니 기록·판정을
 * 저장하고, (2) 그 사진의 발주를 `recorded`로 두고, (3) 사진을 수준 변화에 따른 다음 상태로 옮긴다.
 * 발주 연결이 끊긴 사진(재촬영·전량 기록)은 기록을 바꾸지 않고 `done(no_change)`로 끝낸다.
 */
export function applyMealOutcome(
  state: MockState,
  photoId: string,
  at: string,
): MealOutcomeApplied {
  const photo = findPhoto(state, photoId);
  const order = state.orders.find(
    (o) => o.meal_order_id === photo?.meal_order_id && o.post_photo_id === photoId,
  );
  if (!photo || !order) {
    const step = STEP_AFTER_ALERT.same;
    return { state: applyStep(state, photoId, step, at), events: [], photoStep: step };
  }
  const plan = planOf(state, photo);
  const recorded = recordMeal(state, {
    patientId: order.patient_id,
    mealOrderId: order.meal_order_id,
    date: plan?.date ?? state.demoDate,
    intake: photoIntake(plan),
  });
  const step = STEP_AFTER_ALERT[recorded.levelChange];
  return {
    state: applyStep(recorded.state, photoId, step, at),
    events: recorded.events,
    photoStep: step,
  };
}

/** 사진 발주의 환자 ID. 발주가 없으면 `null` */
export function photoPatientId(state: MockState, photo: MockPhoto): string | null {
  return state.orders.find((o) => o.meal_order_id === photo.meal_order_id)?.patient_id ?? null;
}

/** 섭취 추정 실패 주입을 하나 소모한 상태. 그 환자가 목록에 없으면 `null` */
export function consumeFailNext(state: MockState, patientId: string | null): MockState | null {
  const failNext = withoutFirst(state.failNext, patientId);
  return failNext === null ? null : { ...state, failNext };
}
