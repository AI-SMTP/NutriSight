// 추천 카드 편집 초안 순수 함수 테스트(`docs/specs/frontend-doctor-status.md` '수정 (PATCH)').
// - `toItemInput`: 생성 타입 `ItemInput`의 6개 필드만 만든다(서버는 모르는 필드를 422로 거부한다).
// - `validateDraftItem`: `backend/app/api/schemas.py`의 `ItemInput` 규칙과 같은 칸별 검사.
// - `newItemId`: `d_` + 영숫자 8자, 카드 안 기존 ID와 겹치면 다시 뽑는다.
import type { PrescriptionType, RecommendationItem } from "../../api/patients";
import { ITEM_INPUT_KEYS, item } from "../../test/recommendationCard";
import {
  draftFromItem,
  newDraftItem,
  newItemId,
  toItemInput,
  validateDraftItem,
  type DraftItem,
} from "./itemDraft";

/** 카드에 있던 에이전트 항목(`toItemInput`이 빼야 할 added_by·evidence를 가진다) */
function cardItem(overrides: Partial<RecommendationItem> = {}): RecommendationItem {
  return item({
    item_id: "fortify",
    type: "food_fortification",
    title: "식사 강화 7일",
    detail: "주식·반찬에 에너지·단백질을 더한다.",
    duration_days: 7,
    review_date: "2026-12-04",
    evidence: [{ doc_id: "espen_geriatrics", section: "R20" }],
    ...overrides,
  });
}

function draft(overrides: Partial<DraftItem> = {}): DraftItem {
  return { ...draftFromItem(cardItem()), ...overrides };
}

/** 정해 둔 값을 차례로 돌려주는 난수 함수(끝나면 마지막 값을 반복) */
function sequence(values: readonly number[]): () => number {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)]!;
}

describe("toItemInput", () => {
  it("카드 항목에서 만든 초안은 added_by·evidence를 빼고 6개 필드만, 기존 type은 그대로 둔다", () => {
    const input = toItemInput(draftFromItem(cardItem()));

    expect(Object.keys(input).sort()).toEqual(ITEM_INPUT_KEYS);
    expect(input).toEqual({
      item_id: "fortify",
      type: "food_fortification",
      title: "식사 강화 7일",
      detail: "주식·반찬에 에너지·단백질을 더한다.",
      duration_days: 7,
      review_date: "2026-12-04",
    });
  });

  it("빈 duration_days·review_date는 null, 빈 detail은 빈 문자열이다", () => {
    const input = toItemInput(draft({ detail: "", duration_days: "", review_date: "" }));

    expect(input.detail).toBe("");
    expect(input.duration_days).toBeNull();
    expect(input.review_date).toBeNull();
  });

  it("입력 칸의 duration_days 문자열은 정수로 바꾼다(앞뒤 공백 무시)", () => {
    expect(toItemInput(draft({ duration_days: " 14 " })).duration_days).toBe(14);
    expect(toItemInput(draft({ review_date: " 2026-12-31 " })).review_date).toBe("2026-12-31");
  });

  it("null 값의 카드 항목은 빈 입력 칸으로 복사되고 다시 null로 돌아간다", () => {
    const fromCard = draftFromItem(cardItem({ duration_days: null, review_date: null }));

    expect(fromCard.duration_days).toBe("");
    expect(fromCard.review_date).toBe("");
    expect(toItemInput(fromCard)).toMatchObject({ duration_days: null, review_date: null });
  });

  it("새 항목 초안도 6개 필드만 만든다", () => {
    const input = toItemInput(newDraftItem("ons", ["fortify"], sequence([0])));

    expect(Object.keys(input).sort()).toEqual(ITEM_INPUT_KEYS);
    expect(input.type).toBe("ons");
  });
});

describe("validateDraftItem", () => {
  it("규칙을 지킨 초안은 오류가 없다", () => {
    expect(validateDraftItem(draft())).toEqual({});
  });

  it.each([
    [0, true],
    [1, false],
    [100, false],
    [101, true],
  ])("title %i자: 오류 %s", (length, invalid) => {
    const errors = validateDraftItem(draft({ title: "가".repeat(length) }));
    expect(errors.title !== undefined).toBe(invalid);
  });

  it("title·detail 길이는 코드 포인트로 센다(서버 len과 같다)", () => {
    expect(validateDraftItem(draft({ title: "😀".repeat(100) })).title).toBeUndefined();
    expect(validateDraftItem(draft({ detail: "😀".repeat(1000) })).detail).toBeUndefined();
  });

  it.each([
    [0, false],
    [1000, false],
    [1001, true],
  ])("detail %i자: 오류 %s", (length, invalid) => {
    const errors = validateDraftItem(draft({ detail: "가".repeat(length) }));
    expect(errors.detail !== undefined).toBe(invalid);
  });

  it.each([
    ["0", true],
    ["1", false],
    ["365", false],
    ["366", true],
    ["1.5", true],
    ["7.0", true],
    ["-1", true],
    ["7일", true],
    ["", false],
  ])("duration_days '%s': 오류 %s", (value, invalid) => {
    const errors = validateDraftItem(draft({ duration_days: value }));
    expect(errors.duration_days !== undefined).toBe(invalid);
  });

  it.each(["0099-02-28", "2028-02-29", "0001-01-01", "9999-12-31", ""])(
    "review_date '%s'는 받는다",
    (value) => {
      expect(validateDraftItem(draft({ review_date: value })).review_date).toBeUndefined();
    },
  );

  it.each(["0000-01-01", "2026-02-30", "2026-13-01", "2027-02-29"])(
    "review_date '%s'는 존재하지 않는 날짜다",
    (value) => {
      expect(validateDraftItem(draft({ review_date: value })).review_date).toBe(
        "존재하지 않는 날짜입니다",
      );
    },
  );

  it.each(["2026/03/01", "2026-3-1", "20260301", "2026-03-01T00:00"])(
    "review_date '%s'는 형식 오류다",
    (value) => {
      expect(validateDraftItem(draft({ review_date: value })).review_date).toBe(
        "YYYY-MM-DD로 입력하세요",
      );
    },
  );

  it("type이 7종 밖이면 오류다", () => {
    const errors = validateDraftItem(draft({ type: "bogus" as PrescriptionType }));
    expect(errors.type).toBeDefined();
    expect(validateDraftItem(draft({ type: "monitoring_review" })).type).toBeUndefined();
  });

  it("여러 칸을 어기면 칸마다 오류를 돌려준다", () => {
    const errors = validateDraftItem(
      draft({ title: "", duration_days: "0", review_date: "2026-02-30" }),
    );
    expect(Object.keys(errors).sort()).toEqual(["duration_days", "review_date", "title"]);
  });
});

describe("newItemId", () => {
  it("d_ + 영숫자 8자다", () => {
    for (let i = 0; i < 20; i += 1) {
      expect(newItemId([])).toMatch(/^d_[A-Za-z0-9]{8}$/);
    }
  });

  it("난수 함수의 값으로 글자를 고른다", () => {
    expect(newItemId([], sequence([0]))).toBe("d_AAAAAAAA");
    expect(newItemId([], sequence([0.999999]))).toBe("d_99999999");
  });

  it("카드 안 기존 ID와 겹치면 다시 뽑는다", () => {
    // 처음 8글자는 "AAAAAAAA"(겹침), 다음 8글자는 "BBBBBBBB"
    const random = sequence([...Array<number>(8).fill(0), ...Array<number>(8).fill(1 / 62)]);
    expect(newItemId(["d_AAAAAAAA"], random)).toBe("d_BBBBBBBB");
  });

  it("100번 뽑아도 겹치면 던진다", () => {
    expect(() => newItemId(["d_AAAAAAAA"], () => 0)).toThrow(/새 항목 ID/);
  });

  it("새 항목 초안은 고른 type·빈 칸·기존과 겹치지 않는 ID를 갖는다", () => {
    const item = newDraftItem(
      "snack_addition",
      ["d_AAAAAAAA"],
      sequence([0, 0, 0, 0, 0, 0, 0, 0, 1 / 62]),
    );

    expect(item).toMatchObject({
      type: "snack_addition",
      title: "",
      detail: "",
      duration_days: "",
      review_date: "",
      isNew: true,
    });
    expect(item.item_id).not.toBe("d_AAAAAAAA");
    expect(item.item_id).toMatch(/^d_[A-Za-z0-9]{8}$/);
  });
});
