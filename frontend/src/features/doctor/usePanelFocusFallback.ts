/**
 * 패널 안 요소가 사라질 때 포커스 보정 (제안). 돌려주는 ref를 패널 제목(`tabIndex={-1}`)에 붙인다.
 *
 * - 패널(제목의 부모 요소) 안으로 들어온 마지막 포커스 요소를 기억한다. 패널 밖으로 옮기면 잊는다.
 * - 렌더가 끝날 때마다 기억한 요소가 DOM에서 빠졌고 포커스가 body(또는 없음)이면 제목으로 옮긴다.
 *   사용자가 빈 곳을 눌러 포커스를 놓은 경우는 요소가 남아 있으므로 빼앗지 않는다.
 * - 다른 포커스 복귀가 먼저 돌아 포커스가 body가 아니면 건드리지 않는다.
 * - 같은 ref를 확인 시트의 `fallbackFocusRef`로 넘기면, 시트를 연 버튼이 닫힐 때 포커스를 받지 못하는 경우도 제목으로 간다.
 * 호출처별 사례는 각 컴포넌트(`RecommendationPanel`, `DirectPrescription`)의 주석에 둔다.
 */
import { useEffect, useRef } from "react";

export function usePanelFocusFallback() {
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
