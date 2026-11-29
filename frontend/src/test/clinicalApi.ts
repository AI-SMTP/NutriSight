// 임상 모의 API 테스트가 함께 쓰는 도우미.
import type { ItemInput, Recommendation } from "../api/patients";
import { updateCard } from "../mocks/clinical";
import { NS10_CARD_ID } from "../mocks/clinicalFixtures";
import { createInitialState, type StateOverrides } from "../mocks/fixtures";
import type { MockState } from "../mocks/types";

export const NS10_CARD = NS10_CARD_ID;

/** 시연 환자 10명의 ID(`NS01`~`NS10`) */
export const PATIENT_IDS: readonly string[] = Array.from(
  { length: 10 },
  (_, i) => `NS${String(i + 1).padStart(2, "0")}`,
);

/** 어떤 카드의 `updated_at`보다도 오래된 시각. 낙관적 잠금이 어긋난 요청에 쓴다 */
export const OLD_STAMP = "2000-01-01T00:00:00.000000";

export function newItem(overrides: Partial<ItemInput> = {}): ItemInput {
  return {
    item_id: "new_1",
    type: "other",
    title: "새 항목",
    detail: "",
    duration_days: null,
    review_date: null,
    ...overrides,
  };
}

/** 검사기가 걸러야 하는 값(모르는 키·틀린 타입)도 얹을 수 있는 항목 */
export function looseItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...newItem(), ...overrides };
}

/** 모의 상태에 저장된 카드. 없으면 던진다 */
export function cardOf(state: MockState, recId: string): Recommendation {
  const card = state.clinical.recommendations.find((r) => r.recommendation_id === recId);
  if (!card) throw new Error(`${recId} 카드가 없다`);
  return card;
}

/** 픽스처 초기 상태(필요하면 `overrides`를 얹은 값) */
export function initial(overrides?: StateOverrides): MockState {
  return createInitialState({ overrides });
}

/** 성공 결과로 좁힌다. 실패면 상태 코드와 `detail`을 담아 던진다 */
export function expectOk<R extends { readonly ok: boolean }>(result: R): Extract<R, { ok: true }> {
  if (!result.ok) throw new Error(`성공해야 한다: ${JSON.stringify(result)}`);
  return result as Extract<R, { ok: true }>;
}

/** 카드 `recId`의 상태를 `status`로 바꾼 새 상태. 없는 카드면 던진다 */
export function withCardStatus(
  state: MockState,
  recId: string,
  status: Recommendation["status"],
): MockState {
  return updateCard(state, { ...cardOf(state, recId), status });
}
