// 확정 선택 규칙(`docs/specs/frontend-doctor-status.md` '확정')
import { card, item } from "../../test/recommendationCard";
import {
  bundleFrom,
  canConfirm,
  CONFIRM_LIMIT,
  defaultSelection,
  effectiveSelection,
  isOverLimit,
  toggle,
} from "./confirmSelection";

function cardWith(count: number, id = "rec_a") {
  const items = Array.from({ length: count }, (_, i) => item({ item_id: `i${i}` }));
  return card({ recommendation_id: id, items });
}

describe("defaultSelection", () => {
  it("항목이 100개면 전부 고르고 안내가 없다", () => {
    const selection = defaultSelection(cardWith(100));
    expect(selection.recommendationId).toBe("rec_a");
    expect(selection.itemIds).toHaveLength(100);
    expect(isOverLimit(cardWith(100))).toBe(false);
    expect(canConfirm(selection)).toBe(true);
  });

  it("항목이 101개면 아무것도 고르지 않고 안내를 켠다", () => {
    expect(defaultSelection(cardWith(101))).toEqual({ recommendationId: "rec_a", itemIds: [] });
    expect(isOverLimit(cardWith(101))).toBe(true);
    expect(canConfirm(defaultSelection(cardWith(101)))).toBe(false);
  });

  it("항목이 없는 카드는 고를 것이 없어 확정할 수 없다", () => {
    expect(canConfirm(defaultSelection(cardWith(0)))).toBe(false);
  });
});

describe("toggle", () => {
  it("고른 항목은 빼고, 고르지 않은 항목은 넣는다", () => {
    const base = { recommendationId: "rec_a", itemIds: ["i0", "i1"] };
    expect(toggle(base, "i0")).toEqual({ recommendationId: "rec_a", itemIds: ["i1"] });
    expect(toggle(base, "i2").itemIds).toEqual(["i0", "i1", "i2"]);
    // 받은 선택은 고치지 않는다
    expect(base.itemIds).toEqual(["i0", "i1"]);
  });

  it("이미 100개를 골랐으면 101개째는 막는다(안내는 101개 이상 카드에서 늘 켜져 있다)", () => {
    const full = { recommendationId: "rec_a", itemIds: cardWith(100).items.map((i) => i.item_id) };
    expect(toggle(full, "i100")).toBe(full);
    // 101개째를 고를 수 있는 카드는 항목이 101개 이상이므로 안내가 켜져 있다
    expect(isOverLimit(cardWith(101))).toBe(true);
    // 빼는 것은 된다
    expect(toggle(full, "i0").itemIds).toHaveLength(CONFIRM_LIMIT - 1);
  });
});

describe("effectiveSelection", () => {
  it("선택이 없으면 현재 카드 기본값이다", () => {
    expect(effectiveSelection(null, cardWith(3))).toEqual(defaultSelection(cardWith(3)));
  });

  it("새 ID: 카드 ID가 다르면 이전 선택을 버리고 새 카드 기본값을 쓴다", () => {
    const previous = { recommendationId: "rec_a", itemIds: ["i0"] };
    // 새 카드가 같은 항목 ID를 가져도 이전 선택을 옮기지 않는다
    expect(effectiveSelection(previous, cardWith(3, "rec_b"))).toEqual({
      recommendationId: "rec_b",
      itemIds: ["i0", "i1", "i2"],
    });
  });

  it("같은 ID 삭제: 현재 카드에 남은 항목 ID만 남긴다", () => {
    const previous = { recommendationId: "rec_a", itemIds: ["i0", "i1"] };
    const shrunk = card({ recommendation_id: "rec_a", items: [item({ item_id: "i1" })] });
    expect(effectiveSelection(previous, shrunk)).toEqual({
      recommendationId: "rec_a",
      itemIds: ["i1"],
    });
  });

  it("같은 ID 추가: 새로 추가된 항목은 자동으로 고르지 않는다", () => {
    const previous = { recommendationId: "rec_a", itemIds: ["i0"] };
    expect(effectiveSelection(previous, cardWith(3)).itemIds).toEqual(["i0"]);
  });
});

describe("bundleFrom", () => {
  it("카드 ID·updated_at·카드 항목 순서의 항목 사본을 같은 카드에서 만든다", () => {
    const source = card({
      recommendation_id: "rec_a",
      updated_at: "2026-11-27T10:05:00.000000",
      items: [item({ item_id: "x" }), item({ item_id: "y" }), item({ item_id: "z" })],
    });
    // 선택 순서와 달리 카드 항목 순서로 나열한다
    const bundle = bundleFrom({ recommendationId: "rec_a", itemIds: ["z", "x"] }, source);
    expect(bundle).toEqual({
      recommendationId: "rec_a",
      updatedAt: "2026-11-27T10:05:00.000000",
      itemsSnapshot: [source.items[0], source.items[2]],
    });
    // 사본이라 카드 항목 객체를 그대로 들고 있지 않는다
    expect(bundle.itemsSnapshot[0]).not.toBe(source.items[0]);
  });
});
