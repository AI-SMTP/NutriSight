/**
 * 패널 안 요소가 사라질 때 포커스 보정(계획 Story 13 리뷰 반영, 제안).
 *
 * 확정 201·409·404 뒤 재조회나 SSE 재조회로 카드가 없어지거나 바뀌면 포커스가 있던 "확정"·"수정"·체크 상자가 DOM에서
 * 빠져 포커스가 body로 떨어진다. 그때 패널 제목(`titleRef`, `tabIndex={-1}`)으로 옮긴다. 확정 시트의
 * `fallbackFocusRef`도 같은 제목을 쓴다(시트를 연 "확정"이 닫힐 때 포커스를 받지 못하는 경우).
 *
 * - 패널(제목의 부모 `section`) 안으로 들어온 마지막 포커스 요소를 기억한다. 패널 밖(시트 등)으로 옮기면 잊는다.
 * - 렌더가 끝날 때마다 기억한 요소가 DOM에서 빠졌고 포커스가 body(또는 없음)이면 제목으로 옮긴다.
 *   사용자가 빈 곳을 눌러 포커스를 놓은 경우는 요소가 남아 있으므로 빼앗지 않는다.
 * - 편집기가 사라질 때의 "수정" 복귀(`useReturnFocus`)가 먼저 돌므로 그 경우는 포커스가 body가 아니라 건드리지 않는다.
 */
import { useEffect, useRef } from "react";

export function useCardFocusFallback() {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const lastRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const { target } = event;
      const panel = titleRef.current?.parentElement;
      const inPanel = target instanceof HTMLElement && panel?.contains(target) === true;
      lastRef.current = inPanel ? target : null;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  // 의존 배열 없이 매 렌더 뒤 확인한다. 카드가 바뀌는 렌더(재조회 응답)도 이 패널의 렌더다
  useEffect(() => {
    const last = lastRef.current;
    if (last === null || last.isConnected) return;
    lastRef.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) titleRef.current?.focus();
  });

  return titleRef;
}
