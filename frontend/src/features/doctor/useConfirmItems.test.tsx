// 추천 항목 확정 상태 훅 테스트: 카드 조작(`controlsFor`)이 정리된 선택 개수를 함께 돌려준다.
// 선택 개수는 화면의 "n개 선택" 표시에 쓰며, 확정 가능 조건(`canOpen`)과 같은 정리된 선택(`effectiveSelection`)에서 센다.
import { act, renderHook } from "@testing-library/react";

import { card, item } from "../../test/recommendationCard";
import { useConfirmItems } from "./useConfirmItems";

const options = { refetchCard: () => Promise.resolve(), refetchAfterConfirm: () => {} };

describe("useConfirmItems 선택 개수", () => {
  const twoItems = card({ items: [item({ item_id: "a" }), item({ item_id: "b" })] });

  it("기본 선택(전부)이면 selectedCount가 카드 항목 수와 같다", () => {
    const { result } = renderHook(() => useConfirmItems(options));

    expect(result.current.controlsFor(twoItems).selectedCount).toBe(2);
  });

  it("체크 하나를 풀면 selectedCount가 1이 된다", () => {
    const { result } = renderHook(() => useConfirmItems(options));

    act(() => result.current.controlsFor(twoItems).onToggle("a"));

    expect(result.current.controlsFor(twoItems).selectedCount).toBe(1);
  });

  it("selectedCount는 확정 시트로 넘기는 묶음의 항목 수와 같다", () => {
    const { result } = renderHook(() => useConfirmItems(options));
    act(() => result.current.controlsFor(twoItems).onToggle("a"));
    const count = result.current.controlsFor(twoItems).selectedCount;

    act(() => result.current.controlsFor(twoItems).onOpen());

    expect(result.current.bundle?.itemsSnapshot).toHaveLength(count);
  });

  it("같은 ID 카드에서 고른 항목이 사라지면 남은 항목만 센다", () => {
    const { result } = renderHook(() => useConfirmItems(options));
    act(() => result.current.controlsFor(twoItems).onToggle("a"));

    const withoutB = { ...twoItems, items: [item({ item_id: "a" })] };

    expect(result.current.controlsFor(withoutB).selectedCount).toBe(0);
  });

  it("항목이 없는 카드는 selectedCount가 0이다", () => {
    const { result } = renderHook(() => useConfirmItems(options));

    expect(result.current.controlsFor(card()).selectedCount).toBe(0);
  });
});
