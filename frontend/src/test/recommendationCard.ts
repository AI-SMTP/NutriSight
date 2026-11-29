// 화면 ③ 추천 카드 테스트 도우미(표시·다시 만들기·편집 테스트가 함께 쓴다).
// - 카드 A·B는 같은 Fake 내용이라 항목으로는 구분되지 않는다. 카드 요소의 `data-recommendation-id`와
//   마지막 수정 시각 `<time dateTime>`(서버 문자열 그대로)으로 구분한다.
// - 편집기는 카드 패널 안의 이름 있는 form("카드 편집")이다. 항목은 묶음(group) "항목 N"으로 찾는다.
// - PATCH 본문 기록은 `heldRequests.ts`의 `recordBodies("patch", PATCH_PATH)`를 쓴다(`recordApiRequests`와 같은
//   핸들러 순서 전제: 다른 `server.use(...)`를 모두 부른 뒤 마지막에 부른다).
import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

import type { Recommendation, RecommendationItem } from "../api/patients";
import {
  confirmRecommendation as confirmInMock,
  regenerateRecommendation,
  updateCard,
} from "../mocks/clinical";
import { NS10_CARD_ID } from "../mocks/clinicalFixtures";
import { currentRecommendation } from "../mocks/clinicalQueries";
import type { PatchBody } from "../mocks/clinicalValidation";
import { eventBus } from "../mocks/eventBus";
import { mockState } from "../mocks/state";
import { doctorEvents, region, renderDoctor } from "./doctorScreen";
import { holdGet } from "./heldRequests";

export type { PatchBody };

export const GET_CARD = "GET /api/patients/NS10/recommendation";
export const CARD_GET_PATH = "/api/patients/:id/recommendation";
export const PATCH_PATH = "/api/recommendations/:id";
/** 초기 NS10 카드 PATCH의 요청 기록 문자열 */
export const PATCH_CARD = `PATCH /api/recommendations/${NS10_CARD_ID}`;
/** 생성 타입 `ItemInput`의 필드(정렬) */
export const ITEM_INPUT_KEYS = [
  "detail",
  "duration_days",
  "item_id",
  "review_date",
  "title",
  "type",
];

export function item(overrides: Partial<RecommendationItem> & Pick<RecommendationItem, "item_id">) {
  return {
    type: "other",
    title: `${overrides.item_id} 제목`,
    detail: "",
    duration_days: null,
    review_date: null,
    added_by: "agent",
    evidence: [],
    ...overrides,
  } satisfies RecommendationItem;
}

/** NS10 테스트 카드. 기본은 `active`, 항목 없음 */
export function card(overrides: Partial<Recommendation> = {}): Recommendation {
  return {
    recommendation_id: "rec_test_NS10",
    patient_id: "NS10",
    alert_id: null,
    status: "active",
    items: [],
    cautions: [],
    thread_id: null,
    last_modified_by: "agent",
    created_at: "2026-11-27T10:00:00.000000",
    updated_at: "2026-11-27T10:00:00.000000",
    ...overrides,
  };
}

export const cardPanel = () => region("추천 카드");

/** 카드 항목 행(목록 "추천 항목"의 항목) */
export function itemRows(): HTMLElement[] {
  return within(within(cardPanel()).getByRole("list", { name: "추천 항목" })).getAllByRole(
    "listitem",
  );
}

/** 카드 패널이 보이는 카드 요소. 카드가 없으면 `null` */
export function shownCard(): HTMLElement | null {
  return cardPanel().querySelector<HTMLElement>("[data-recommendation-id]");
}

/** 보이는 카드의 ID와 마지막 수정 시각(서버 문자열) */
export function shownCardStamp(): { id: string | null; updatedAt: string | null } {
  const shown = shownCard();
  return {
    id: shown?.getAttribute("data-recommendation-id") ?? null,
    updatedAt: shown?.querySelector("time")?.getAttribute("datetime") ?? null,
  };
}

export function latestCard(): Recommendation {
  const latest = currentRecommendation(mockState.get(), "NS10");
  if (latest === null) throw new Error("NS10 카드가 없다");
  return latest;
}

export function count(requests: readonly string[], entry: string): number {
  return requests.filter((r) => r === entry).length;
}

/** 카드 패널의 버튼 */
export const cardButton = (name: string) => within(cardPanel()).getByRole("button", { name });

/** 모의 상태의 NS10 카드를 `recommendations`로 두고 NS10 화면을 연다 */
export async function renderWithCards(recommendations: Recommendation[]) {
  mockState.reset({ clinical: { recommendations } });
  return renderDoctor("/doctor/NS10", "NS10");
}

/** 카드 버튼 `label`을 누르고 확인 시트의 확인 버튼을 누른다 */
export async function confirmAction(user: UserEvent, label: string): Promise<void> {
  await user.click(cardButton(label));
  const sheet = screen.getByRole("dialog");
  await user.click(within(sheet).getByRole("button", { name: label }));
}

/** 모의 상태의 NS10 현재 카드를 이벤트 없이 바꾼다(`updated_at` 등). 바뀐 카드를 돌려준다 */
export function changeLatestCard(patch: Partial<Recommendation>): Recommendation {
  const changed = { ...latestCard(), ...patch };
  mockState.update((state) => updateCard(state, changed));
  return changed;
}

/** 모의 상태에서 NS10 현재 카드의 첫 항목 제목과 `updated_at`을 바꾼다(이벤트 없음). 바뀐 카드를 돌려준다 */
export function changeFirstItem(updatedAt: string, title: string): Recommendation {
  const [first, ...rest] = latestCard().items;
  return changeLatestCard({ updated_at: updatedAt, items: [{ ...first!, title }, ...rest] });
}

/** 다른 곳의 다시 만들기(모의 상태 + `recommendation.created`) */
export function regenerateElsewhere(): void {
  act(() => {
    const outcome = regenerateRecommendation(mockState.get(), "NS10");
    if (!outcome.ok) throw new Error("다른 곳의 다시 만들기가 실패했다");
    mockState.update(() => outcome.state);
    eventBus.publishSystem(doctorEvents.recCreated("NS10"));
  });
}

/** 다른 곳의 확정(지금 카드 전체, 모의 상태 + `prescription.confirmed`) */
export function confirmElsewhere(): void {
  act(() => {
    const current = latestCard();
    const outcome = confirmInMock(mockState.get(), current.recommendation_id, {
      item_ids: current.items.map((i) => i.item_id),
      expected_updated_at: current.updated_at,
    });
    if (!outcome.ok) throw new Error("다른 곳의 확정이 실패했다");
    mockState.update(() => outcome.state);
    eventBus.publishSystem(doctorEvents.prescription("NS10"));
  });
}

// ── 편집기 ────────────────────────────────────────────────────────────────

/** 카드 패널의 편집기 */
export const editor = () => within(cardPanel()).getByRole("form", { name: "카드 편집" });

/** 카드 패널의 편집기. 없으면 `null` */
export const queryEditor = () => within(cardPanel()).queryByRole("form", { name: "카드 편집" });

/** 편집기의 버튼 */
export const editorButton = (name: string) => within(editor()).getByRole("button", { name });

/** 편집기의 버튼. 없으면 `null` */
export const queryEditorButton = (name: string) => within(editor()).queryByRole("button", { name });

/** 편집기의 `n`번째(1부터) 항목 묶음 */
export const itemGroup = (n: number) => within(editor()).getByRole("group", { name: `항목 ${n}` });

/** `n`번째 항목의 입력 칸(이름: 제목·내용·기간(일)·재평가일·유형) */
export const itemField = (n: number, label: string) =>
  within(itemGroup(n)).getByRole(label === "유형" ? "combobox" : "textbox", { name: label });

/** "수정"을 눌러 편집을 시작한다 */
export async function startEdit(user: UserEvent): Promise<void> {
  await user.click(cardButton("수정"));
}

/** 입력 칸 값을 `text`로 바꾼다 */
export async function retype(user: UserEvent, field: HTMLElement, text: string): Promise<void> {
  await user.clear(field);
  if (text !== "") await user.type(field, text);
}

/**
 * 첫 항목의 칸 `label`(기본: 제목)에서 저장 단축 동작(Ctrl+Enter)을 한다. 저장 버튼이 없어도 편집기의 `save`가 불린다
 */
export async function pressSaveShortcut(user: UserEvent, label = "제목"): Promise<void> {
  await user.type(itemField(1, label), "{Control>}{Enter}{/Control}");
}

/** "수정" → 첫 항목 제목을 `title`로 바꾼다 */
export async function editFirstTitle(user: UserEvent, title: string): Promise<void> {
  await startEdit(user);
  await retype(user, itemField(1, "제목"), title);
}

/** 편집기의 "최신 카드"(고정 사본) 영역. 없으면 `null` */
export const queryPinned = () => within(editor()).queryByRole("region", { name: "최신 카드" });

/** 고정 사본의 마지막 수정 시각(서버 문자열). 고정 사본이 없으면 `null` */
export function pinnedUpdatedAt(): string | null {
  return queryPinned()?.querySelector("time")?.getAttribute("datetime") ?? null;
}

/**
 * "수정" → 첫 항목 제목 `title` → 카드를 바꿔(이벤트 없음, `changedAt`) 저장이 409 stale이 되게 한 뒤,
 * 카드 GET을 보류하고 저장한다. 409 뒤 충돌 재조회 GET이 보류될 때까지 기다린다.
 * 카드 GET 보류는 하나만 둔다(보류를 더 얹으면 그 `pass()`가 이 보류로 넘어간다). 이후 카드 GET도 `held`에 쌓인다
 */
export async function saveIntoHeldReload(user: UserEvent, title: string, changedAt: string) {
  await editFirstTitle(user, title);
  const changed = changeFirstItem(changedAt, `다른 곳 제목 ${changedAt}`);
  const { held } = holdGet(CARD_GET_PATH);
  await user.click(editorButton("저장"));
  await waitFor(() => expect(held).toHaveLength(1));
  return { held, changed };
}

/** 편집기 버튼 `label`(기본 "저장")을 눌러 PATCH 본문이 하나 더 기록되면 그 `expected_updated_at`을 돌려준다 */
export async function nextSaveBaseline(
  user: UserEvent,
  bodies: readonly PatchBody[],
  label = "저장",
): Promise<string> {
  const before = bodies.length;
  await user.click(editorButton(label));
  await waitFor(() => expect(bodies.length).toBeGreaterThan(before));
  return bodies[before]!.expected_updated_at;
}
