/**
 * 취소 판별 도우미. 다른 API 모듈을 가져오지 않는 말단 모듈이라 `chatEvents.ts`·`provisional.ts`가 함께 쓴다.
 */

/** 취소 오류인지 이름으로 판별한다(테스트 환경의 realm 차이로 `instanceof`를 쓰지 않는다) */
export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "name" in error && error.name === "AbortError"
  );
}
