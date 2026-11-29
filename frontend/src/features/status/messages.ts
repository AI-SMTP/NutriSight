/**
 * 화면 ④ 문구(`docs/specs/frontend-doctor-status.md` '처리 상태 화면').
 *
 * - 조회 상태 안내(불러오는 중·연결 실패·시연일 실패·배식 계획 없음)는 화면 ①②와 같은 `VIEW_MESSAGES`를 쓴다.
 * - 재시도 실패 안내: 409·404는 참조 문서 '처리 상태 화면' > '재시도', 네트워크·5xx 문구와 "재조회하지 않음"은 제안이다.
 *   그 밖의 분류(422 등)는 네트워크·5xx와 같은 안내로 묶는다 (제안).
 */
import type { ApiErrorKind } from "../../api/provisional";

export const STATUS_MESSAGES = {
  noPhotos: "이 끼니에 올라온 식후 사진이 없습니다",
  /** 실패 사진 오류 열의 공통 안내 */
  failedGuide: "처리 중 오류가 났습니다. 재시도하면 섭취 추정부터 다시 합니다.",
  retry: "재시도",
  retryUnreachable: "서버에 연결할 수 없습니다. 다시 시도하세요.",
} as const;

/** 사진 상태가 바뀌었거나 사라진 재시도 실패. 안내 뒤 목록을 다시 읽는다 */
const RETRY_FAILURES: Partial<Record<ApiErrorKind, string>> = {
  conflict: "지금은 재시도할 수 없는 사진입니다",
  not_found: "사진을 찾을 수 없습니다",
};

/** 재시도 실패 분류별 안내와 목록 재조회 여부 */
export function retryFailure(kind: ApiErrorKind): { message: string; refetch: boolean } {
  const message = RETRY_FAILURES[kind];
  return message === undefined
    ? { message: STATUS_MESSAGES.retryUnreachable, refetch: false }
    : { message, refetch: true };
}
