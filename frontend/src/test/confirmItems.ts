// 화면 ③ 추천 항목 확정 테스트 도우미(`docs/specs/frontend-doctor-status.md` '확정').
// - 항목 체크 상자는 카드 패널 안에서 이름 "확정 선택 <항목 제목>"으로 찾는다.
// - 확인 시트는 대화상자(dialog)이고, 시트 항목은 목록 "확정할 항목"의 항목이다. 항목 요소의 `data-item-id`로
//   시트 항목과 요청 본문 `item_ids`를 맞춰 본다.
// - 확정 본문 기록은 `recordConfirm()`을 쓴다(`recordApiRequests`와 같은 핸들러 순서 전제: 다른 `server.use(...)`를
//   모두 부른 뒤 마지막에 부른다).
// - 다른 곳의 다시 만들기·확정(`regenerateElsewhere`·`confirmElsewhere`)은 `recommendationCard.ts`에 있다.
import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

import type { Recommendation } from "../api/patients";
import type { ConfirmBody } from "../mocks/clinicalValidation";
import { doctorEvents, publishSystem, region } from "./doctorScreen";
import { recordApiRequests, recordBodies } from "./heldRequests";
import {
  cardButton,
  cardPanel,
  changeLatestCard,
  count,
  GET_CARD,
  item,
  shownCardStamp,
} from "./recommendationCard";

export type { ConfirmBody };

export const CONFIRM_PATH = "/api/recommendations/:id/confirm";

/** NS10 초기 카드(rec_fx_NS10) 항목 제목: fortify·review·ons */
export const FORTIFY = "식사 강화 7일";
export const REVIEW = "재평가";
export const ONS = "경구영양보충 하루 400 kcal";
/** NS10 초기 카드 전체를 고른 시트 항목 글자 */
export const FIXTURE_SHEET = [
  `식사 강화 · ${FORTIFY}`,
  `모니터링·재평가 · ${REVIEW}`,
  `경구영양보충 · ${ONS}`,
];
export const CONFLICT = "카드가 바뀌어 확정하지 못했습니다. 최신 카드를 확인하세요.";
export const NO_CARD = "추천 카드가 없습니다";
export const LIMIT = "한 번에 100개까지 확정할 수 있습니다";

/** 카드 `recId` 확정 요청의 요청 기록 문자열 */
export const confirmPost = (recId: string) => `POST /api/recommendations/${recId}/confirm`;

/** 카드 패널에서 제목이 `title`인 항목의 체크 상자 */
export const itemCheckbox = (title: string) =>
  within(cardPanel()).getByRole("checkbox", { name: `확정 선택 ${title}` });

/** 카드 패널 제목("추천 카드"). 사라진 카드 안 버튼 대신 포커스를 받는다 */
export const cardPanelTitle = () =>
  within(cardPanel()).getByRole("heading", { name: "추천 카드", level: 2 });

// ── 시트 ──────────────────────────────────────────────────────────────────

/** 열린 대화상자(확정·다시 만들기 시트). 없으면 `null` */
export const dialog = () => screen.queryByRole("dialog");

function openDialog(): HTMLElement {
  const found = dialog();
  if (found === null) throw new Error("열린 시트가 없다");
  return found;
}

/** 열린 시트의 버튼 */
export const sheetButton = (name: string) => within(openDialog()).getByRole("button", { name });

function sheetRows(): HTMLElement[] {
  return within(within(openDialog()).getByRole("list", { name: "확정할 항목" })).getAllByRole(
    "listitem",
  );
}

/** 시트 항목 글자(`유형 · 제목`) */
export const sheetItemTexts = () => sheetRows().map((row) => row.textContent ?? "");

/** 시트 항목의 항목 ID */
export const sheetItemIds = () => sheetRows().map((row) => row.getAttribute("data-item-id"));

/** 카드의 "확정"을 눌러 확인 시트를 연다(제출 전에 시트를 검사할 때) */
export async function openConfirmSheet(user: UserEvent): Promise<void> {
  await user.click(cardButton("확정"));
}

/**
 * 열린 시트의 항목 글자·ID를 읽은 뒤 "확정"을 눌러 본문이 하나 더 기록될 때까지 기다린다.
 * 시트 글자는 제출 전에 읽는다(성공하면 시트가 닫힌다)
 */
export async function submitAndCapture(user: UserEvent, bodies: readonly ConfirmBody[]) {
  const texts = sheetItemTexts();
  const ids = sheetItemIds();
  const before = bodies.length;
  await user.click(sheetButton("확정"));
  await waitFor(() => expect(bodies.length).toBeGreaterThan(before));
  return { texts, ids, body: bodies[before]! };
}

/** 시트 항목 ID와 본문 `item_ids`가 같은 항목 집합인지 */
export function expectSameSet(sheetIds: readonly (string | null)[], itemIds: readonly string[]) {
  expect([...sheetIds].sort()).toEqual([...itemIds].sort());
}

// ── 카드 ──────────────────────────────────────────────────────────────────

/** 모의 상태의 NS10 현재 카드를 `patch`로 바꾸고 `recommendation.updated`로 다시 읽힐 때까지 기다린다 */
export async function updateCardElsewhere(patch: Partial<Recommendation>): Promise<Recommendation> {
  const changed = changeLatestCard(patch);
  publishSystem(doctorEvents.recUpdated("NS10"));
  await waitFor(() => expect(shownCardStamp().updatedAt).toBe(changed.updated_at));
  return changed;
}

/** 카드의 수정·다시 만들기·확정·체크 상자(ONS)가 모두 열렸는지(`true`) 모두 막혔는지(`false`) 단언한다 */
export function expectCardControls(enabled: boolean): void {
  const controls = [
    cardButton("수정"),
    cardButton("다시 만들기"),
    cardButton("확정"),
    itemCheckbox(ONS),
  ];
  for (const control of controls) {
    if (enabled) expect(control).toBeEnabled();
    else expect(control).toBeDisabled();
  }
}

/** 시트가 닫히고 카드 패널에 `message` 안내가 보이며, 확정 요청 뒤 카드 GET이 1건 나갔는지 단언한다 */
export async function expectClosedAndReloaded(
  requests: readonly string[],
  recId: string,
  message: string,
): Promise<void> {
  await waitFor(() => expect(dialog()).toBeNull());
  expect(within(cardPanel()).getByRole("alert")).toHaveTextContent(message);
  await waitFor(() => expect(count(after(requests, confirmPost(recId)), GET_CARD)).toBe(1));
}

/** 항목 `n`개(ID `i0`…, 제목 `항목0`…) */
export const itemsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => item({ item_id: `i${i}`, title: `항목${i}` }));

/** 체크된 체크 상자 수 */
export const checkedCount = (boxes: readonly HTMLElement[]) =>
  boxes.filter((box) => (box as HTMLInputElement).checked).length;

/** 처방 이력의 첫 처방 */
export function firstPrescription(): HTMLElement {
  const entry = region("처방 이력").querySelector("article");
  if (entry === null) throw new Error("처방 이력이 비어 있다");
  return entry;
}

// ── 요청 기록 ─────────────────────────────────────────────────────────────

/** 요청 기록·확정 본문 기록을 얹는다(다른 `server.use`를 모두 부른 뒤 부른다) */
export function recordConfirm() {
  const { bodies } = recordBodies<ConfirmBody>("post", CONFIRM_PATH);
  const { requests } = recordApiRequests();
  return { bodies, requests };
}

/** `entry` 요청 뒤에 온 요청들 */
export function after(requests: readonly string[], entry: string): readonly string[] {
  return requests.slice(requests.indexOf(entry) + 1);
}
