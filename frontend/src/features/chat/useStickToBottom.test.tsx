// 맨 아래 따라가기 훅 테스트(대화 스펙 3.5 '접근성과 스크롤'). jsdom은 레이아웃을 계산하지 않으므로 목록 요소의
// scrollHeight·clientHeight·scrollTop을 직접 정의해 스크롤 위치를 흉내 낸다. jsdom에는 ResizeObserver가 없어
// 크기 변화 경로는 가짜 ResizeObserver로 확인한다.
import { fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";

import { useStickToBottom } from "./useStickToBottom";

const CLIENT_HEIGHT_PX = 200;

function Harness({ items }: { items: readonly string[] }) {
  const { ref, onScroll } = useStickToBottom();
  return (
    <div data-testid="log" ref={ref} onScroll={onScroll}>
      {items.map((item) => (
        <p key={item}>{item}</p>
      ))}
    </div>
  );
}

/** 목록 요소에 스크롤 치수를 정의한다. `set`으로 내용·보이는 높이를 바꾼다 */
function defineScroll(element: HTMLElement) {
  const size = { scrollHeightPx: CLIENT_HEIGHT_PX, clientHeightPx: CLIENT_HEIGHT_PX };
  Object.defineProperty(element, "scrollHeight", { get: () => size.scrollHeightPx });
  Object.defineProperty(element, "clientHeight", { get: () => size.clientHeightPx });
  Object.defineProperty(element, "scrollTop", { writable: true, value: 0 });
  return size;
}

/** 사용자가 `top`까지 스크롤한다 */
function scrollTo(element: HTMLElement, top: number): void {
  element.scrollTop = top;
  fireEvent.scroll(element);
}

function setup(wrap: (node: ReactNode) => ReactNode = (node) => node) {
  const view = render(wrap(<Harness items={["a"]} />));
  const log = screen.getByTestId("log");
  const size = defineScroll(log);
  /** 내용 높이를 바꾸고 새 항목으로 다시 그린다 */
  const grow = (heightPx: number, items: readonly string[]) => {
    size.scrollHeightPx = heightPx;
    view.rerender(wrap(<Harness items={items} />));
  };
  return { ...view, log, size, grow };
}

/** 가짜 ResizeObserver: 만든 관찰자와 지금 관찰 중인 요소를 기록하고, `resize()`로 콜백을 부른다 */
function stubResizeObserver() {
  const active = new Set<{ callback: ResizeObserverCallback; target: Element | null }>();
  class FakeResizeObserver {
    private entry: { callback: ResizeObserverCallback; target: Element | null };
    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback, target: null };
    }
    observe(target: Element) {
      this.entry.target = target;
      active.add(this.entry);
    }
    unobserve() {}
    disconnect() {
      active.delete(this.entry);
    }
  }
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return {
    activeCount: () => active.size,
    resize: () => active.forEach(({ callback }) => callback([], {} as ResizeObserver)),
  };
}

describe("useStickToBottom", () => {
  it("맨 아래면 새 내용을 따라 내려가고, 위로 스크롤하면 멈추고, 다시 맨 아래로 오면 재개한다", () => {
    const { log, grow } = setup();

    grow(500, ["a", "b"]);
    expect(log.scrollTop).toBe(500 - CLIENT_HEIGHT_PX);

    scrollTo(log, 100);
    grow(800, ["a", "b", "c"]);
    expect(log.scrollTop).toBe(100);

    scrollTo(log, 800 - CLIENT_HEIGHT_PX);
    grow(1000, ["a", "b", "c", "d"]);
    expect(log.scrollTop).toBe(1000 - CLIENT_HEIGHT_PX);
  });

  it("StrictMode(이펙트 두 번 실행)에서도 같이 따라간다", () => {
    const { log, grow } = setup((node) => <StrictMode>{node}</StrictMode>);

    grow(500, ["a", "b"]);
    expect(log.scrollTop).toBe(500 - CLIENT_HEIGHT_PX);

    scrollTo(log, 100);
    grow(800, ["a", "b", "c"]);
    expect(log.scrollTop).toBe(100);
  });

  describe("다시 그리지 않은 크기 변화(안내·입력칸 힌트가 나타나 목록이 줄어듦)", () => {
    it("붙어 있으면 목록 높이가 줄어도 맨 아래에 남는다", () => {
      const observer = stubResizeObserver();
      const { log, size, grow } = setup();
      grow(500, ["a", "b"]);

      size.clientHeightPx = 150;
      observer.resize();

      expect(log.scrollTop).toBe(500 - 150);
    });

    it("위로 스크롤해 둔 상태면 크기가 바뀌어도 위치를 두고, 언마운트하면 관찰을 끊는다", () => {
      const observer = stubResizeObserver();
      const { log, size, grow, unmount } = setup();
      grow(500, ["a", "b"]);
      scrollTo(log, 100);

      size.clientHeightPx = 150;
      observer.resize();
      expect(log.scrollTop).toBe(100);

      expect(observer.activeCount()).toBe(1);
      unmount();
      expect(observer.activeCount()).toBe(0);
    });

    it("StrictMode에서도 관찰자는 하나만 남는다", () => {
      const observer = stubResizeObserver();
      setup((node) => <StrictMode>{node}</StrictMode>);

      expect(observer.activeCount()).toBe(1);
    });
  });
});
