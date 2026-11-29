/**
 * 추천 항목 확정 선택 규칙(`docs/specs/frontend-doctor-status.md` '확정'). 순수 함수만 둔다.
 *
 * - 선택은 카드 ID와 함께 보관한다(`Selection`). 화면은 저장한 선택을 그대로 쓰지 않고, 시트를 열기 전 렌더마다
 *   `effectiveSelection(저장한 선택, 현재 카드)`로 정리한 값을 체크 표시·버튼 활성·확정 묶음에 쓴다.
 * - 확정 API는 `item_ids` 1~100개만 받는다. 정리된 선택이 1~100개일 때만 확정할 수 있다(`canConfirm`).
 * - 안내("한 번에 100개까지 확정할 수 있습니다")는 항목이 100개를 넘는 카드에서 켠다(`isOverLimit`). 101개째 선택은
 *   그런 카드에서만 일어나므로 막을 때도 같은 안내가 보인다.
 */
import type { Recommendation, RecommendationItem } from "../../api/patients";

/** 한 번에 확정할 수 있는 항목 수 상한 */
export const CONFIRM_LIMIT = 100;

export interface Selection {
  /** 선택을 만든 카드 ID */
  readonly recommendationId: string;
  readonly itemIds: readonly string[];
}

/** 확인 시트를 열 때 같은 현재 카드에서 만들어 고정하는 확정 묶음 */
export interface ConfirmBundle {
  readonly recommendationId: string;
  /** 제출할 `expected_updated_at` */
  readonly updatedAt: string;
  /** 시트에 보일 항목 사본(정리된 선택, 카드 항목 순서). 제출 `item_ids`도 여기서 만든다 */
  readonly itemsSnapshot: readonly RecommendationItem[];
}

/** 항목이 100개를 넘어 상한 안내를 보일 카드인지 */
export function isOverLimit(card: Recommendation): boolean {
  return card.items.length > CONFIRM_LIMIT;
}

/** 카드 기본 선택: 100개 이하면 전부, 넘으면 빈 선택 */
export function defaultSelection(card: Recommendation): Selection {
  return {
    recommendationId: card.recommendation_id,
    itemIds: isOverLimit(card) ? [] : card.items.map((i) => i.item_id),
  };
}

/**
 * 저장한 선택을 현재 카드 기준으로 정리한다. 선택이 없거나 카드 ID가 다르면 기본값, 같으면 카드에 남은 ID만 남긴다.
 * 같은 ID 카드에 새로 추가된 항목은 자동으로 고르지 않는다 (제안)
 */
export function effectiveSelection(selection: Selection | null, card: Recommendation): Selection {
  if (selection === null || selection.recommendationId !== card.recommendation_id) {
    return defaultSelection(card);
  }
  const present = new Set(card.items.map((i) => i.item_id));
  return { ...selection, itemIds: selection.itemIds.filter((id) => present.has(id)) };
}

/**
 * 항목 하나의 선택을 뒤집는다(정리된 선택 기준). 이미 100개를 골랐으면 101개째는 막고 받은 선택을 그대로 돌려준다.
 * 막을 때의 안내는 정적 안내로 충족한다. 101개째를 고를 수 있는 카드는 항목이 101개 이상이라
 * `isOverLimit`이 늘 참이므로 막을 때도 같은 안내가 보인다
 */
export function toggle(selection: Selection, itemId: string): Selection {
  if (selection.itemIds.includes(itemId)) {
    return { ...selection, itemIds: selection.itemIds.filter((id) => id !== itemId) };
  }
  if (selection.itemIds.length >= CONFIRM_LIMIT) return selection;
  return { ...selection, itemIds: [...selection.itemIds, itemId] };
}

/** 정리된 선택이 1~100개인지 */
export function canConfirm(selection: Selection): boolean {
  return selection.itemIds.length >= 1 && selection.itemIds.length <= CONFIRM_LIMIT;
}

/** 정리된 선택과 같은 현재 카드에서 확정 묶음을 만든다 */
export function bundleFrom(selection: Selection, card: Recommendation): ConfirmBundle {
  const chosen = new Set(selection.itemIds);
  return {
    recommendationId: card.recommendation_id,
    updatedAt: card.updated_at,
    itemsSnapshot: card.items
      .filter((i) => chosen.has(i.item_id))
      .map((i) => ({ ...i, evidence: i.evidence.map((ref) => ({ ...ref })) })),
  };
}
