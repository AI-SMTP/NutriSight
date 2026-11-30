/**
 * 화면 ③ 대화 패널 문구(대화 스펙 3.4·3.5·3.6·3.7). 스펙 문장을 그대로 둔다.
 *
 * - 상태 영역(`CHAT_STATUS`): 화면에 보이지 않는 `role="status"` 영역이 알리는 4종(스펙 3.5 '접근성과 스크롤').
 * - 안내(`CHAT_NOTICES`): 스트림 전 오류 표 6종(스펙 3.6 '오류'), 질문 수신 판별의 미수신 안내(3.6 '질문 수신 판별' 3).
 *   스레드 목록·생성 404의 "환자를 찾을 수 없습니다."도 여기에 둔다.
 * - 막기 안내(`CHAT_BLOCK`): "이전 질문에 답하는 중입니다"(3.6 '막기')와 복구 상한 안내·"다시 확인"(3.7 절차 3).
 * - 입력 상한(`QUESTION_MAX_CHARS`·`CHAT_INPUT.tooLong`)과 스레드 이름 기본값(`CHAT_INPUT.untitled`, 3.4 '고른 스레드').
 */

/** 상태 영역 문구 4종 */
export const CHAT_STATUS = {
  answering: "답변을 만드는 중입니다",
  answered: "답변이 끝났습니다",
  failed: "답변 중 오류가 났습니다",
  reconnecting: "연결이 끊겨 기록을 다시 읽는 중입니다",
} as const;

/** 안내 문구. 키는 패널 상태의 안내 값이다 */
export const CHAT_NOTICES = {
  /** 409 `thread_busy` */
  threadBusy: "이 대화에서 이전 질문에 답하는 중입니다. 답변이 끝나면 다시 보내세요.",
  /** 422 */
  invalid: "질문은 1~2,000자로 입력하세요.",
  /** 404 (질문·메시지 조회) */
  threadNotFound: "대화를 찾을 수 없습니다.",
  /** 404 (스레드 목록·생성) */
  patientNotFound: "환자를 찾을 수 없습니다.",
  /** 503 `shutting_down` */
  shuttingDown: "서버가 종료 중입니다. 잠시 뒤 다시 질문하세요.",
  /** 응답 전 네트워크 오류·5xx */
  unreachable: "서버에 연결할 수 없습니다.",
  /** 질문 수신 판별: 미수신 */
  notReceived: "질문이 전달되지 않았습니다. 다시 보내세요.",
} as const;

export type ChatNoticeKey = keyof typeof CHAT_NOTICES;

/** 보내기를 막는 동안의 안내 */
export const CHAT_BLOCK = {
  busy: "이전 질문에 답하는 중입니다",
  timedOut: "응답 상태를 확인하지 못했습니다",
  recheck: "다시 확인",
} as const;

/** 질문 글자 수 상한(앞뒤 공백을 뗀 길이) */
export const QUESTION_MAX_CHARS = 2000;

/** 입력칸·스레드 이름 문구 */
export const CHAT_INPUT = {
  tooLong: "2,000자까지 보낼 수 있습니다",
  untitled: "새 대화",
} as const;
