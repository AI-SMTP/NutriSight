/**
 * 화면 ③ 값 → 한국어 이름 표(`docs/specs/frontend-doctor-status.md` '조회 규칙'·'추천 카드 조작').
 *
 * - 경고 수준·처방 유형 7종·`added_by` 배지는 참조 문서 '조회 규칙'·'추천 카드 조작'의 이름(제안)이다.
 * - 영양소·성별·목표 출처·신장 상태·평가 종류 이름은 구현 중 정한 제안이다. 평가 종류는
 *   `docs/data-model.md`의 `patient_assessments.kind` 값을 따른다.
 * - 서버가 문자열로만 주는 값(신장 상태·평가 종류)은 표에 없으면 원문을 그대로 보인다(`labelOf`).
 */
import type {
  AddedBy,
  AlertLevel,
  ModifiedBy,
  PatientDetail,
  PrescriptionType,
} from "../../api/patients";
import type { BadgeTone } from "../../components/Badge";

/** 경고 수준 이름. 판정이 없으면(`null`) `NO_ALERT_LABEL` */
export const ALERT_LEVEL_LABELS: Readonly<Record<AlertLevel, string>> = {
  none: "정상",
  caution: "주의",
  warning: "경고",
};

export const NO_ALERT_LABEL = "판정 없음";

/** 경고 배지 색. 판정 없음은 회색이다 */
const ALERT_LEVEL_TONES: Readonly<Record<AlertLevel, BadgeTone>> = {
  none: "primary",
  caution: "caution",
  warning: "danger",
};

/** 경고 수준(판정 없음 포함)의 배지 이름과 색 */
export function alertBadge(level: AlertLevel | null): { label: string; tone: BadgeTone } {
  if (level === null) return { label: NO_ALERT_LABEL, tone: "neutral" };
  return { label: ALERT_LEVEL_LABELS[level], tone: ALERT_LEVEL_TONES[level] };
}

/** 영양소 이름 */
export const NUTRIENT_LABELS: Readonly<Record<"energy" | "protein", string>> = {
  energy: "열량",
  protein: "단백질",
};

/** 목표 출처 이름 */
export const TARGET_SOURCE_LABELS: Readonly<Record<PatientDetail["target"]["source"], string>> = {
  team_set: "진료팀 설정",
  espen_weight: "ESPEN 체중 기준",
  kdri: "한국인 영양소 섭취기준",
};

/** 성별 이름 */
export const SEX_LABELS: Readonly<Record<PatientDetail["sex"], string>> = {
  female: "여성",
  male: "남성",
};

/** 처방 항목 유형 7종 이름(참조 문서 '추천 카드 조작' > '표시', 제안) */
export const PRESCRIPTION_TYPE_LABELS: Readonly<Record<PrescriptionType, string>> = {
  food_fortification: "식사 강화",
  ons: "경구영양보충",
  texture_modification: "식형태 조정",
  snack_addition: "간식 추가",
  dietitian_referral: "영양사 의뢰",
  monitoring_review: "모니터링·재평가",
  other: "기타",
};

/**
 * 처방 항목 유형별 칩 바탕 토큰 이름(앞 `--` 없이, 스펙 §3.1 표, 제안). 칩 글자는 7종 모두 `--color-text`다.
 * 값은 `tokens.css`의 `--color-type-*` 역할 토큰이며 `contrast.test.ts`가 글자 대비를 검사한다.
 */
export const PRESCRIPTION_TYPE_TINTS: Readonly<Record<PrescriptionType, `color-type-${string}`>> = {
  food_fortification: "color-type-food-fortification",
  ons: "color-type-ons",
  texture_modification: "color-type-texture-modification",
  snack_addition: "color-type-snack-addition",
  dietitian_referral: "color-type-dietitian-referral",
  monitoring_review: "color-type-monitoring-review",
  other: "color-type-other",
};

/** 항목을 더한 주체·카드를 고친 주체 배지 3종(참조 문서 '추천 카드 조작'). `chat`은 카드 수정 주체에만 온다 */
export const ACTOR_LABELS: Readonly<Record<AddedBy | ModifiedBy, string>> = {
  agent: "AI 제안",
  doctor: "의사",
  chat: "대화",
};

/** 신장 상태(`ckd_dialysis`) 이름 */
const CKD_LABELS: Readonly<Record<string, string>> = {
  none: "해당 없음",
  ckd: "만성콩팥병(투석 안 함)",
  dialysis: "투석",
};

/** 평가 종류(`assessments.kind`) 이름 */
const ASSESSMENT_KIND_LABELS: Readonly<Record<string, string>> = {
  mna_sf: "MNA-SF",
  nutrition_screening: "영양위험 선별",
  swallowing: "삼킴",
  chewing: "씹기",
  appetite_assist: "식사 보조",
  pressure_injury: "욕창",
  refeeding_risk: "재급식 위험",
};

/** 표에 있으면 그 이름, 없으면 원문 */
function labelOf(table: Readonly<Record<string, string>>, value: string): string {
  return Object.hasOwn(table, value) ? (table[value] as string) : value;
}

export function ckdLabel(value: string): string {
  return labelOf(CKD_LABELS, value);
}

export function assessmentKindLabel(kind: string): string {
  return labelOf(ASSESSMENT_KIND_LABELS, kind);
}
