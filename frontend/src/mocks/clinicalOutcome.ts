/**
 * 끼니 기록 반영·자동 추천·외부 카드 수정의 전이 순수 함수(`clinical.ts`의 모의 시계와 쓰기 도우미를 쓴다).
 *
 * - 정본: `docs/specs/patient-recommendation-api.md`('추천 생성', 이벤트 표), `docs/specs/photo-pipeline.md`
 *   '끼니 기록 반영'. 필드 이름·상태 값은 `docs/data-model.md`를 따른다.
 * - 끼니 기록 반영(`recordMeal`)의 판정 수준은 경고 시나리오(`MockState.alertScenarios`)가 정한다(모의 전용).
 *   실제 백엔드는 섭취 이력으로 판정을 계산한다.
 * - 시각은 시스템 시계가 아니라 `clinical.ts`의 모의 시계(`tick`)로 만든다.
 */
import type { Alert, AlertLevel, Recommendation } from "../api/patients";
import type { SystemEvent } from "../api/systemEvents";
import { addDays, zeroPad } from "../lib/calendarDate";
import {
  createAgentCard,
  saveEditedCard,
  setMealRecord,
  tick,
  withClinical,
  type ClinicalResult,
} from "./clinical";
import { currentRecommendation } from "./clinicalQueries";
import type { MealIntake, MockState } from "./types";

// ── 끼니 기록 반영(모의 전용 경고 시나리오) ───────────────────────────────

/** 판정 수준 변화. `rose`는 `none < caution < warning`(`null`은 `none`) 순서로 오른 경우다 */
export type LevelChange = "rose" | "changed" | "same";

interface MealRecorded {
  readonly state: MockState;
  /** `intake.updated`, (수준이 바뀌었으면) `alert.changed` */
  readonly events: readonly SystemEvent[];
  readonly levelChange: LevelChange;
}

type Nutrient = Alert["nutrients"][number];

const LEVEL_RANK: Readonly<Record<AlertLevel, number>> = { none: 0, caution: 1, warning: 2 };

/** 시나리오 수준으로 바뀔 때의 영양소 (제안, 모의 전용) */
const SCENARIO_NUTRIENTS: Readonly<Record<AlertLevel, readonly Nutrient[]>> = {
  none: [],
  caution: ["energy"],
  warning: ["energy", "protein"],
};

/** 판정 이력 기간(일) — 첫 판정의 근거 기간을 끼니 날짜까지 7일로 둔다 */
const ALERT_PERIOD_DAYS = 7;

/** `alert_<환자>_<날짜>_<6자리 순번>`. 순번은 그 환자의 그날 앱 판정 수 + 1이다 */
function nextAlertId(previous: Alert | null, patientId: string, day: string): string {
  const prefix = `alert_${patientId}_${day}_`;
  const last = previous?.alert_id.startsWith(prefix)
    ? Number(previous.alert_id.slice(prefix.length))
    : 0;
  const seq = Number.isInteger(last) ? last + 1 : 1;
  return `${prefix}${zeroPad(seq, 6)}`;
}

function nextAlert(
  previous: Alert | null,
  level: AlertLevel,
  ids: { patientId: string; day: string; at: string },
): Alert {
  const base = previous ?? {
    period_start: addDays(ids.day, -(ALERT_PERIOD_DAYS - 1)),
    period_end: ids.day,
    evidence: [],
    unrecorded_meals: 0,
  };
  const nutrients =
    previous?.level === level ? [...previous.nutrients] : [...SCENARIO_NUTRIENTS[level]];
  return {
    ...base,
    alert_id: nextAlertId(previous, ids.patientId, ids.day),
    evaluated_at: ids.at,
    level,
    nutrients,
  };
}

function levelChangeOf(previous: AlertLevel, next: AlertLevel): LevelChange {
  if (previous === next) return "same";
  return LEVEL_RANK[next] > LEVEL_RANK[previous] ? "rose" : "changed";
}

/**
 * 끼니 기록을 넣거나 교체하고 판정을 다시 저장한다(`apply_meal_outcome`의 모의). 같은 발주를 다시 기록하면
 * 그 기록만 바뀐다. 판정은 수준이 같아도 새 ID로 저장하고, 수준은 시나리오 수준(없으면 현재 수준)이다.
 * 판정이 없던 환자는 첫 판정 `none`이다. 판정 시각과 이벤트 `at`은 모의 시계 한 칸이다.
 */
export function recordMeal(
  state: MockState,
  args: { patientId: string; mealOrderId: string; date: string; intake: MealIntake },
): MealRecorded {
  const { patientId, mealOrderId, date } = args;
  const [afterClock, at] = tick(setMealRecord(state, mealOrderId, args.intake));
  const previous = state.clinical.alerts[patientId] ?? null;
  const scenario = Object.hasOwn(state.alertScenarios, patientId)
    ? state.alertScenarios[patientId]
    : undefined;
  const level: AlertLevel = previous === null ? "none" : (scenario ?? previous.level);
  const alert = nextAlert(previous, level, { patientId, day: date, at });
  const saved = withClinical(afterClock, {
    alerts: { ...afterClock.clinical.alerts, [patientId]: alert },
  });
  const intakeEvent: SystemEvent = {
    name: "intake.updated",
    data: { patient_id: patientId, meal_order_id: mealOrderId, date, at },
  };
  // 판정이 없던 환자의 첫 수준은 항상 `none`이므로 이전 수준을 `none`으로 보면 "같음"이 되어 알림이 없다.
  const previousLevel = previous?.level ?? "none";
  const levelChange = levelChangeOf(previousLevel, level);
  if (levelChange === "same") return { state: saved, events: [intakeEvent], levelChange };
  const alertChanged: SystemEvent = {
    name: "alert.changed",
    data: {
      patient_id: patientId,
      alert_id: alert.alert_id,
      level,
      previous_level: previousLevel,
      at,
    },
  };
  return { state: saved, events: [intakeEvent, alertChanged], levelChange };
}

/**
 * 경고 상승 뒤 자동 추천(`create_recommendation(mode=auto)`의 모의). 현재 카드(`active`·`failed` 중 최신)의
 * `alert_id`가 최신 판정 ID와 같으면 만들지 않고 상태를 그대로 돌려준다. 그 밖에는 최신 판정 ID에 연결된
 * 카드를 만든다(생성 실패 주입이면 `failed` 카드). 사진 경로와 전량 기록 상승 훅이 함께 쓴다.
 */
export function startAgentRecommendation(
  state: MockState,
  patientId: string,
): { readonly state: MockState; readonly event: SystemEvent | null } {
  const alertId = state.clinical.alerts[patientId]?.alert_id ?? null;
  const current = currentRecommendation(state, patientId);
  if (current !== null && current.alert_id === alertId) return { state, event: null };
  const created = createAgentCard(state, patientId, alertId);
  if (!created.ok) return { state, event: null };
  return { state: created.state, event: created.events[0] ?? null };
}

/** 외부 수정 표시 */
const EXTERNAL_EDIT_MARK = " (외부 수정)";

/**
 * 개발 전역의 외부 카드 수정 (제안): 그 환자의 `active` 카드 첫 항목 제목에 표시를 붙이고 `updated_at`을
 * 모의 시계로 바꾼다(에이전트 포트 수정처럼 `modified_by = agent`). `active` 카드나 항목이 없으면 `null`이다.
 */
export function editCardExternally(
  state: MockState,
  patientId: string,
): ClinicalResult<Recommendation> | null {
  const card = currentRecommendation(state, patientId);
  const [first, ...rest] = card?.items ?? [];
  if (card?.status !== "active" || first === undefined) return null;
  const items = [{ ...first, title: `${first.title}${EXTERNAL_EDIT_MARK}` }, ...rest];
  return saveEditedCard(state, card, items, "agent");
}
