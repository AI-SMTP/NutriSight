/**
 * 늘 마지막 렌더의 `fn`을 부르는 고정 함수. 제출 성공 콜백처럼 이전 시점에 잡힌 함수가 나중에 불려도
 * 그때의 최신 값(선택·키)으로 동작하게 한다. 커밋 직후(layout effect)에 바꿔 끼운다.
 */
import { useCallback, useLayoutEffect, useRef } from "react";

export function useLatestCallback<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
