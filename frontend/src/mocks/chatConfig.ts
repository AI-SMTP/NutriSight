/**
 * 대화 모의의 설정 값과 오류 코드. msw를 불러오지 않아 개발 전역(`devGlobal.ts`)이 핸들러 모듈 없이 쓴다.
 *
 * - 토큰 간격: 기본 20ms. `VITE_MOCK_CHAT_TOKEN_MS`가 비었거나 0 이상 정수가 아니면 기본값이다(대화 스펙 3.8).
 * - `error.message` 고정 문장: 백엔드 `recommender/agent/events.py`의 `ERROR_MESSAGES`와 같은 값이다.
 */

/** 토큰(이벤트) 사이 기본 간격(ms) */
export const DEFAULT_CHAT_TOKEN_MS = 20;

/** 0 이상 정수만 받는다(앞뒤 공백·부호·소수점 없음) */
const NON_NEGATIVE_INTEGER = /^\d+$/;

/** `VITE_MOCK_CHAT_TOKEN_MS` 값으로 토큰 간격(ms)을 정한다. 비었거나 0 이상 정수가 아니면 기본 20ms */
export function chatTokenDelayFor(value: string | undefined): number {
  return value !== undefined && NON_NEGATIVE_INTEGER.test(value)
    ? Number(value)
    : DEFAULT_CHAT_TOKEN_MS;
}

/** `error.code`별 고정 문장 (백엔드 `ERROR_MESSAGES`) */
export const CHAT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  timeout: "응답 시간이 초과되었습니다. 다시 질문해 주세요.",
  tool_limit: "도구 호출 횟수 상한에 도달해 답변을 마치지 못했습니다.",
  model_error: "모델 호출 중 오류가 발생했습니다. 잠시 뒤 다시 질문해 주세요.",
  internal_error: "서버 내부 오류로 답변을 마치지 못했습니다.",
};

/** 백엔드가 내는 `error.code`인지 */
export function isChatErrorCode(code: string): boolean {
  return Object.hasOwn(CHAT_ERROR_MESSAGES, code);
}
