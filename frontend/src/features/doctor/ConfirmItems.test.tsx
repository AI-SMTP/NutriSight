// 화면 ③ 추천 항목 확정 테스트(`docs/specs/frontend-doctor-status.md` '확정'·'오류').
// - 선택은 시트를 열기 전 렌더마다 현재 카드 기준으로 정리한다(`effectiveSelection`).
// - 확인 시트를 열 때 같은 현재 카드에서 확정 묶음(카드 ID·`updated_at`·항목 사본)을 고정한다. 시트는
//   사본만 그리고, 제출은 묶음 값 그대로 보낸다. 묶음 고정 테스트는 "시트 열기 → 카드 변경(SSE 재조회) → 제출" 순서로
//   시트 글자와 요청 경로·본문을 단언한다.
// - 201은 SSE와 관계없이 카드·처방 이력·섭취 추이를 직접 다시 읽는다. 성공 테스트는 SSE를 끊고 확인한다.
// NS10 초기 카드(rec_fx_NS10) 항목: fortify "식사 강화 7일", review "재평가", ons "경구영양보충 하루 400 kcal".
// 오류·잠금·포커스 테스트는 `ConfirmItems.errors.test.tsx`에 있다.
import { fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { NS10_CARD_ID } from "../../mocks/clinicalFixtures";
import {
  after,
  cardPanelTitle,
  checkedCount,
  CONFIRM_PATH,
  CONFLICT,
  confirmPost,
  dialog,
  expectClosedAndReloaded,
  expectSameSet,
  firstPrescription,
  FIXTURE_SHEET,
  FORTIFY,
  itemCheckbox,
  itemsOf,
  LIMIT,
  NO_CARD,
  ONS,
  openConfirmSheet,
  recordConfirm,
  REVIEW,
  sheetButton,
  sheetItemIds,
  submitAndCapture,
  updateCardElsewhere,
} from "../../test/confirmItems";
import { renderDoctor } from "../../test/doctorScreen";
import { nextStatus, recordApiRequests } from "../../test/heldRequests";
import {
  card,
  cardButton,
  cardPanel,
  confirmAction,
  confirmElsewhere,
  count,
  GET_CARD,
  item,
  latestCard,
  regenerateElsewhere,
  renderWithCards,
  shownCardStamp,
} from "../../test/recommendationCard";

const AT1 = "2026-11-27T09:30:00.000000";

/** 지금 카드에서 항목 `itemId`를 지운 카드로 바꾼다(SSE 재조회까지) */
const removeItemElsewhere = (itemId: string) =>
  updateCardElsewhere({
    updated_at: AT1,
    items: latestCard().items.filter((i) => i.item_id !== itemId),
  });

describe("화면 ③ 추천 항목 확정", () => {
  it("확정 성공(SSE 없이): 201 뒤 시트를 닫고 카드·처방 이력·섭취 추이를 직접 다시 읽는다", async () => {
    const user = userEvent.setup();
    // 1. 첫 연결 뒤 초기 조회 완료
    const { mock } = await renderDoctor("/doctor/NS10", "NS10");
    // 2. SSE를 끊는다. 이후 재연결하지 않는다
    mock.disconnect();
    // 3. 확정한다. 모의 핸들러가 prescription.confirmed를 발행해도 끊긴 연결로는 전달되지 않는다
    const { requests } = recordApiRequests();
    await confirmAction(user, "확정");

    // 4-(1) 시트가 닫힌다
    await waitFor(() => expect(dialog()).toBeNull());
    // 4-(3) 카드 패널이 "추천 카드가 없습니다"
    await waitFor(() => expect(within(cardPanel()).getByText(NO_CARD)).toBeInTheDocument());
    // 4-(4) 처방 이력 첫 줄에 방금 확정한 항목
    await waitFor(() => expect(firstPrescription()).toHaveTextContent(ONS));
    expect(firstPrescription()).toHaveTextContent("추천에서 확정");
    expect(firstPrescription()).toHaveTextContent(FORTIFY);
    // 4-(2) 세 자원의 GET이 각각 1건 이상(확정 요청 뒤)
    const later = after(requests, confirmPost(NS10_CARD_ID));
    expect(requests).toContain(confirmPost(NS10_CARD_ID));
    expect(count(later, GET_CARD)).toBeGreaterThanOrEqual(1);
    expect(count(later, "GET /api/patients/NS10/prescriptions")).toBeGreaterThanOrEqual(1);
    expect(count(later, "GET /api/patients/NS10/intake")).toBeGreaterThanOrEqual(1);
  });

  it("시트 열기 전 선택 항목 삭제: 남은 고른 항목만 시트에 보이고 그대로 제출한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    // 항목 3개 중 2개(fortify·review)를 고른 상태에서 고른 항목 review가 지워진다
    await user.click(itemCheckbox(ONS));
    await removeItemElsewhere("review");
    const { bodies, requests } = recordConfirm();

    await openConfirmSheet(user);
    const { texts, ids, body } = await submitAndCapture(user, bodies);

    expect(texts).toEqual([`식사 강화 · ${FORTIFY}`]);
    expect(requests).toContain(confirmPost(NS10_CARD_ID));
    expect(body.item_ids).toEqual(["fortify"]);
    expect(body.expected_updated_at).toBe(AT1);
    expectSameSet(ids, body.item_ids);
  });

  it("시트 열기 전 선택 항목 삭제: 고른 항목을 모두 지우면 확정 버튼이 닫힌다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await user.click(itemCheckbox(ONS));
    await user.click(itemCheckbox(REVIEW));
    expect(cardButton("확정")).toBeEnabled();

    // 고른 항목 fortify만 지운다. 남은 항목은 고르지 않았던 것들이다
    await removeItemElsewhere("fortify");

    expect(itemCheckbox(REVIEW)).not.toBeChecked();
    expect(itemCheckbox(ONS)).not.toBeChecked();
    expect(cardButton("확정")).toBeDisabled();
  });

  it("시트 열기 전 다른 ID 카드로 교체: 새 카드의 기본 선택(전부)으로 시트를 열고 새 ID로 제출한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    // 일부만 고른 상태(ons 해제)
    await user.click(itemCheckbox(ONS));
    regenerateElsewhere();
    await waitFor(() => expect(shownCardStamp().id).not.toBe(NS10_CARD_ID));
    const fresh = latestCard();
    const { bodies, requests } = recordConfirm();

    await openConfirmSheet(user);
    const { texts, ids, body } = await submitAndCapture(user, bodies);

    // 새 카드는 같은 Fake 내용이라 항목 ID가 같다. 이전 선택(ons 해제)이 옮겨 오지 않고 전부 고른다
    expect(texts).toEqual(FIXTURE_SHEET);
    expect(requests).toContain(confirmPost(fresh.recommendation_id));
    expect(requests).not.toContain(confirmPost(NS10_CARD_ID));
    expect(body.item_ids).toEqual(fresh.items.map((i) => i.item_id));
    expect(body.expected_updated_at).toBe(fresh.updated_at);
    expectSameSet(ids, body.item_ids);
  });

  it("확정 묶음 고정(같은 ID 카드 변경, 시트를 연 뒤): 열 때 내용·값으로 제출하고 409 stale이면 시트를 닫는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const opened = latestCard();
    await openConfirmSheet(user);
    const openedIds = sheetItemIds();

    // 열린 동안 같은 카드의 항목 제목·구성·updated_at이 바뀌고 SSE로 다시 읽힌다
    const [first, second] = opened.items;
    await updateCardElsewhere({
      updated_at: AT1,
      items: [{ ...first!, title: "바뀐 제목" }, second!],
    });
    expect(within(cardPanel()).getByText("바뀐 제목")).toBeInTheDocument();
    const { bodies, requests } = recordConfirm();
    const status = nextStatus("post", CONFIRM_PATH);

    const { texts, body } = await submitAndCapture(user, bodies);
    // (1) 시트 항목 텍스트는 열 때 값
    expect(texts).toEqual(FIXTURE_SHEET);
    // (2) 요청 경로의 카드 ID는 열 때 ID
    expect(requests).toContain(confirmPost(opened.recommendation_id));
    // (3) item_ids는 열 때 고른 ID 목록
    expect(body.item_ids).toEqual(["fortify", "review", "ons"]);
    expectSameSet(openedIds, body.item_ids);
    // (4) expected_updated_at은 열 때의 updated_at
    expect(body.expected_updated_at).toBe(opened.updated_at);

    // 409 stale → 시트 닫힘, 안내, 카드 재조회, 최신 카드
    expect(await status).toBe(409);
    await expectClosedAndReloaded(requests, opened.recommendation_id, CONFLICT);
    expect(shownCardStamp()).toEqual({ id: NS10_CARD_ID, updatedAt: AT1 });
  });

  it("확정 묶음 고정(다른 ID로 교체, 시트를 연 뒤): 열 때 ID로 제출하고 409 not_editable 뒤 새 카드를 보인다", async () => {
    const user = userEvent.setup();
    const items = [
      item({ item_id: "a", title: "제목 가" }),
      item({ item_id: "b", title: "제목 나" }),
    ];
    await renderWithCards([card({ items })]);
    await openConfirmSheet(user);
    const openedIds = sheetItemIds();

    regenerateElsewhere();
    await waitFor(() => expect(shownCardStamp().id).not.toBe("rec_test_NS10"));
    const fresh = latestCard();
    expect(within(cardPanel()).getByText(FORTIFY)).toBeInTheDocument();
    const { bodies, requests } = recordConfirm();
    const status = nextStatus("post", CONFIRM_PATH);

    const { texts, body } = await submitAndCapture(user, bodies);
    expect(texts).toEqual(["기타 · 제목 가", "기타 · 제목 나"]);
    expect(requests).toContain(confirmPost("rec_test_NS10"));
    expect(requests).not.toContain(confirmPost(fresh.recommendation_id));
    expect(body.item_ids).toEqual(["a", "b"]);
    expectSameSet(openedIds, body.item_ids);

    expect(await status).toBe(409);
    await expectClosedAndReloaded(requests, "rec_test_NS10", CONFLICT);
    expect(shownCardStamp().id).toBe(fresh.recommendation_id);
  });

  it("확정 묶음 고정(카드 사라짐, 시트를 연 뒤): 시트가 남아 열 때 ID로 제출하고 409 not_editable 뒤 닫힌다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await openConfirmSheet(user);

    confirmElsewhere();
    await waitFor(() => expect(within(cardPanel()).getByText(NO_CARD)).toBeInTheDocument());
    const { bodies, requests } = recordConfirm();
    const status = nextStatus("post", CONFIRM_PATH);

    // 카드가 사라져도 시트는 열 때 항목을 보인다
    expect(dialog()).toBeInTheDocument();
    const { texts, body } = await submitAndCapture(user, bodies);
    expect(texts).toEqual(FIXTURE_SHEET);
    expect(requests).toContain(confirmPost(NS10_CARD_ID));
    expect(body.item_ids).toEqual(["fortify", "review", "ons"]);

    expect(await status).toBe(409);
    await expectClosedAndReloaded(requests, NS10_CARD_ID, CONFLICT);
    expect(within(cardPanel()).getByText(NO_CARD)).toBeInTheDocument();
    // 시트를 연 "확정" 버튼은 사라졌으므로 포커스는 패널 제목으로 간다
    expect(document.activeElement).toBe(cardPanelTitle());
  });

  it("취소하면 시트를 닫고 확정 요청을 보내지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { requests } = recordConfirm();

    await openConfirmSheet(user);
    expect(within(dialog()!).getByRole("heading")).toHaveTextContent("선택한 항목을 확정할까요?");
    await user.click(sheetButton("취소"));

    expect(dialog()).toBeNull();
    expect(requests.filter((r) => r.startsWith("POST"))).toEqual([]);
  });

  it("101개 카드는 기본 선택 0개와 안내를 보이고, 100개까지만 고를 수 있다", async () => {
    await renderWithCards([card({ items: itemsOf(101) })]);

    const boxes = within(cardPanel()).getAllByRole("checkbox");
    expect(boxes).toHaveLength(101);
    expect(checkedCount(boxes)).toBe(0);
    expect(within(cardPanel()).getByRole("status")).toHaveTextContent(LIMIT);
    expect(cardButton("확정")).toBeDisabled();

    for (const box of boxes.slice(0, 100)) fireEvent.click(box);
    expect(cardButton("확정")).toBeEnabled();
    // 101개째는 막는다
    fireEvent.click(boxes[100]!);
    expect(boxes[100]).not.toBeChecked();
    expect(checkedCount(boxes)).toBe(100);
    expect(within(cardPanel()).getByRole("status")).toHaveTextContent(LIMIT);
  });

  it("100개 카드는 전부 고른 채 확정할 수 있고 안내가 없다", async () => {
    await renderWithCards([card({ items: itemsOf(100) })]);

    const boxes = within(cardPanel()).getAllByRole("checkbox");
    expect(checkedCount(boxes)).toBe(100);
    expect(within(cardPanel()).queryByText(LIMIT)).toBeNull();
    expect(cardButton("확정")).toBeEnabled();
  });

  it("failed 카드와 카드 없음에는 체크 상자와 확정 버튼이 없다", async () => {
    await renderWithCards([card({ status: "failed" })]);
    expect(within(cardPanel()).queryByRole("checkbox")).toBeNull();
    expect(within(cardPanel()).queryByRole("button", { name: "확정" })).toBeNull();
  });
});
