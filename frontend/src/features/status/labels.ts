/**
 * 화면 ④ 상태·단계·결과 문구와 오류 해석(`docs/specs/frontend-doctor-status.md` '처리 상태 화면').
 *
 * - 상태 문구: `docs/system-architecture.md` 4절 표의 "화면 ④ 표시" 열.
 * - 오류(`error`)는 `<단계>: <사유>` 형태다(예: `intake: VLM timeout`). 첫 `:` 앞이 단계 이름 4종 중 하나면
 *   그 한국어 이름을 보이고, 아니면 "알 수 없는 단계"다. 원문은 서버 예외 문자열이 섞일 수 있어 화면이
 *   접힌 "상세"에만 둔다.
 * - 상태 배지 tone: 최종안 `FinalStatus` 아트보드 기준(팀 제안안). `uploaded`는 아트보드에 없어 대기 계열과
 *   같은 `neutral`로 둔다.
 */
import type { PhotoOutcome, PhotoStage, PhotoStatus } from "../../api/provisional";
import type { BadgeTone } from "../../components/Badge";

/** 사진 상태 문구 */
export const STATUS_LABELS: Readonly<Record<PhotoStatus, string>> = {
  uploaded: "업로드됨",
  waiting_baseline: "기준 사진 대기",
  queued: "대기 중",
  analyzing: "분석 중",
  done: "완료",
  not_determinable: "판단 불가",
  failed: "실패",
};

/** 사진 상태 배지 tone. 대기 계열 회색, 분석 중 보라, 완료 주색, 판단 불가 주의, 실패 위험 */
export const STATUS_TONES: Readonly<Record<PhotoStatus, BadgeTone>> = {
  uploaded: "neutral",
  waiting_baseline: "neutral",
  queued: "neutral",
  analyzing: "accent",
  done: "primary",
  not_determinable: "caution",
  failed: "danger",
};

/** 처리 단계 문구 */
export const STAGE_LABELS: Readonly<Record<PhotoStage, string>> = {
  intake: "섭취 추정",
  nutrition: "영양 계산",
  alert: "경고 평가",
  recommendation: "처방 추천",
};

/** 처리 단계 순서. 처방 추천은 경고 수준이 오를 때만 거친다 */
export const STAGE_ORDER: readonly PhotoStage[] = [
  "intake",
  "nutrition",
  "alert",
  "recommendation",
];

/** 완료 결과 문구 */
export const OUTCOME_LABELS: Readonly<Record<PhotoOutcome, string>> = {
  no_change: "변화 없음",
  alert_changed: "경고 수준 바뀜",
  warning_raised: "경고 상승",
};

/** 오류 앞부분이 단계 이름 4종이 아닐 때의 문구 */
export const UNKNOWN_STAGE_LABEL = "알 수 없는 단계";

export interface PhotoErrorView {
  /** 오류가 난 단계의 한국어 이름(모르면 `UNKNOWN_STAGE_LABEL`) */
  stageLabel: string;
  /** 서버가 준 원문. 화면은 접힌 "상세"에만 둔다 */
  raw: string;
}

function isStage(value: string): value is PhotoStage {
  return Object.hasOwn(STAGE_LABELS, value);
}

/** 사진 오류를 단계 이름과 원문으로 나눈다. 오류가 없으면 `null` */
export function parsePhotoError(error: string | null): PhotoErrorView | null {
  if (error === null) return null;
  const separator = error.indexOf(":");
  const head = separator < 0 ? "" : error.slice(0, separator).trim();
  return { stageLabel: isStage(head) ? STAGE_LABELS[head] : UNKNOWN_STAGE_LABEL, raw: error };
}
