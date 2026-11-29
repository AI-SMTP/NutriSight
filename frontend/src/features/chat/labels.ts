/**
 * 대화 패널 화면 이름표(대화 스펙 3.5 도구 이름, 3.6 입력).
 *
 * - 도구 이름은 한국어로 보인다(제안). 모르는 이름은 원래 이름을 그대로 보인다.
 * - 안내·상태 문구와 "새 대화"(스레드 이름 기본값이자 버튼 이름, `CHAT_INPUT.untitled`)는 `messages.ts`에 두고,
 *   여기에는 입력칸·고르기·도구 줄의 이름표만 둔다.
 */
import type { ToolPart } from "./chatReducer";

/** 도구 이름 → 한국어 이름(제안) */
const TOOL_LABELS: ReadonlyMap<string, string> = new Map([
  ["get_intake_summary", "섭취 요약 조회"],
  ["search_guidelines", "가이드라인 검색"],
  ["draft_prescription", "추천 카드 수정"],
]);

/** 도구의 한국어 이름. 모르는 이름은 그대로 돌려준다 */
export function toolLabel(tool: string): string {
  return TOOL_LABELS.get(tool) ?? tool;
}

/** 도구 실행 상태 이름 */
export const TOOL_STATUS_LABELS: Readonly<Record<ToolPart["status"], string>> = {
  running: "실행 중",
  ok: "성공",
  failed: "실패",
};

/** 패널 이름표 */
export const CHAT_LABELS = {
  /** `card_updated`를 받은 도구 줄에 함께 보인다 */
  cardUpdated: "추천 카드를 고쳤습니다",
  threadPicker: "대화 목록",
  input: "질문",
  send: "보내기",
  /** 메시지 목록(`role="log"`)의 이름 */
  log: "대화 기록",
} as const;
