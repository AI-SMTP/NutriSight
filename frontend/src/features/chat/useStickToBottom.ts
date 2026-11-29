/**
 * 맨 아래 따라가기(대화 스펙 3.5 '접근성과 스크롤').
 *
 * - 목록이 맨 아래에 붙어 있으면 렌더마다(새 내용) 맨 아래로 내린다. 쓰는 쪽은 `memo`로 감싸 내용이 바뀔 때만 그린다.
 * - 다시 그리지 않고 목록 크기만 바뀔 때(안내·"다시 확인"·입력칸 힌트가 나타나 목록이 줄어듦)도 `ResizeObserver`로
 *   같은 일을 한다. ResizeObserver가 없는 환경(jsdom)에서는 이 경로를 건너뛴다.
 * - 사용자가 위로 스크롤하면 따라가기를 멈추고, 다시 맨 아래로 오면 재개한다. 붙어 있는지는 마지막 스크롤
 *   이벤트 때의 위치로 정한다(내용이 늘거나 목록이 줄어든 것만으로는 바꾸지 않는다).
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

/** 맨 아래와 이만큼 가까우면 붙어 있다고 본다(소수 픽셀 반올림 여유) */
const STICK_THRESHOLD_PX = 4;

export interface StickToBottom {
  readonly ref: RefObject<HTMLDivElement | null>;
  /** 목록의 `onScroll`에 단다 */
  readonly onScroll: () => void;
}

/** 붙어 있으면 맨 아래로 내린다 */
function scrollIfStuck(element: HTMLElement | null, stuck: boolean): void {
  if (element === null || !stuck) return;
  element.scrollTop = element.scrollHeight - element.clientHeight;
}

export function useStickToBottom(): StickToBottom {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);

  const onScroll = () => {
    const element = ref.current;
    if (element === null) return;
    const distancePx = element.scrollHeight - element.scrollTop - element.clientHeight;
    stuck.current = distancePx <= STICK_THRESHOLD_PX;
  };

  // 렌더마다 돈다: 붙어 있으면 새 내용의 맨 아래로 내린다
  useLayoutEffect(() => scrollIfStuck(ref.current, stuck.current));

  // 목록 크기 변화: 마운트 때 한 번 관찰을 걸고 언마운트 때 끊는다
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => scrollIfStuck(element, stuck.current));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return { ref, onScroll };
}
