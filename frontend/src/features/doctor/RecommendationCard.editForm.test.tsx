// 화면 ③ 추천 카드 편집 기본 동작 테스트(스펙 3.6 '수정 (PATCH)'·'제출 형식'·'오류', 계획 Story 12 T12.2~T12.5).
// - 저장 성공: 항목 추가·수정·삭제가 모의 상태에 반영되고, 화면은 200 응답이 아니라 그 뒤 카드 재조회로 갱신된다.
//   재조회가 저장 때문임을 보이려고 첫 `open` 재조회를 끝낸 뒤 SSE를 끊는다(`mock.disconnect()`).
// - 제출 형식: 모든 항목이 `ItemInput`의 6개 필드만 담는다.
// - 오류 안내·초안 유지·자동 재전송 없음, 같은 세션의 중복 제출 방지, 편집 중 다시 만들기 안내.
// 충돌(409)·세션 귀속 테스트는 `RecommendationCard.edit.test.tsx`에 있다.
import { fireEvent } from "@testing-library/dom";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { errorHandlers } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { renderDoctor } from "../../test/doctorScreen";
import { holdPatch, recordApiRequests, recordBodies } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import {
  card,
  cardButton,
  cardPanel,
  count,
  editFirstTitle,
  editor,
  editorButton,
  GET_CARD,
  item,
  ITEM_INPUT_KEYS,
  itemField,
  itemGroup,
  latestCard,
  PATCH_CARD,
  PATCH_PATH,
  type PatchBody,
  pressSaveShortcut,
  queryEditor,
  renderWithCards,
  retype,
  shownCardStamp,
  startEdit,
} from "../../test/recommendationCard";

describe("화면 ③ 추천 카드 편집 저장", () => {
  it("수정·저장 성공: 항목 수정·삭제·추가가 모의 상태에 반영되고, 편집을 끝낸 뒤 카드 재조회로 보인다", async () => {
    const user = userEvent.setup();
    const { requests, mock } = await renderDoctor("/doctor/NS10", "NS10");
    mock.disconnect();
    const before = latestCard().items;
    const t0 = shownCardStamp().updatedAt;

    await startEdit(user);
    // 기존 항목의 유형은 읽기 전용이다
    expect(within(itemGroup(1)).queryByRole("combobox")).toBeNull();
    expect(itemGroup(1)).toHaveTextContent("식사 강화");
    await retype(user, itemField(1, "제목"), "식사 강화 14일");
    await retype(user, itemField(1, "기간(일)"), "14");
    await user.click(within(itemGroup(2)).getByRole("button", { name: "삭제" }));
    await user.click(editorButton("항목 추가"));
    const added = before.length; // 하나 지우고 하나 붙였으므로 마지막 번호는 원래 개수다
    await user.selectOptions(itemField(added, "유형"), "snack_addition");
    await user.type(itemField(added, "제목"), "오후 간식");
    await user.type(itemField(added, "재평가일"), "2026-12-10");
    await user.click(editorButton("저장"));

    await waitFor(() => expect(queryEditor()).toBeNull());
    const saved = latestCard().items;
    expect(saved.map((i) => i.item_id)).toEqual([
      before[0]!.item_id,
      ...before.slice(2).map((i) => i.item_id),
      expect.stringMatching(/^d_[A-Za-z0-9]{8}$/),
    ]);
    expect(saved[0]).toMatchObject({
      title: "식사 강화 14일",
      duration_days: 14,
      added_by: "agent",
    });
    expect(saved.at(-1)).toMatchObject({
      type: "snack_addition",
      title: "오후 간식",
      detail: "",
      duration_days: null,
      review_date: "2026-12-10",
      added_by: "doctor",
    });
    // 화면은 200 응답 뒤의 카드 재조회로 갱신된다
    await waitFor(() => expect(shownCardStamp().updatedAt).toBe(latestCard().updated_at));
    expect(shownCardStamp().updatedAt).not.toBe(t0);
    expect(within(cardPanel()).getByText("식사 강화 14일")).toBeInTheDocument();
    expect(within(cardPanel()).getByText("오후 간식")).toBeInTheDocument();
    expect(requests.lastIndexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(PATCH_CARD));
    expect(count(requests, PATCH_CARD)).toBe(1);
  });

  it("PATCH 본문의 모든 항목 키는 정확히 ItemInput 6개다(added_by·evidence 없음, 기존 type 유지)", async () => {
    const user = userEvent.setup();
    await renderWithCards([
      card({
        items: [
          item({
            item_id: "fortify",
            type: "food_fortification",
            duration_days: 7,
            review_date: "2026-12-04",
            evidence: [{ doc_id: "espen_geriatrics", section: "R20" }],
          }),
          item({ item_id: "d_doctor01", type: "ons", added_by: "doctor" }),
        ],
      }),
    ]);
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);

    await startEdit(user);
    await retype(user, itemField(2, "내용"), "");
    await user.click(editorButton("항목 추가"));
    await user.type(itemField(3, "제목"), "새 항목 제목");
    await user.click(editorButton("저장"));
    await waitFor(() => expect(bodies).toHaveLength(1));

    const sent = bodies[0]!;
    expect(Object.keys(sent).sort()).toEqual(["expected_updated_at", "items"]);
    expect(sent.items).toHaveLength(3);
    sent.items.forEach((input) => expect(Object.keys(input).sort()).toEqual(ITEM_INPUT_KEYS));
    expect(sent.items[0]).toEqual({
      item_id: "fortify",
      type: "food_fortification",
      title: "fortify 제목",
      detail: "",
      duration_days: 7,
      review_date: "2026-12-04",
    });
    expect(sent.items[1]).toMatchObject({ type: "ons", duration_days: null, review_date: null });
    expect(sent.items[2]).toMatchObject({ type: "other", title: "새 항목 제목", detail: "" });
    await waitFor(() => expect(queryEditor()).toBeNull());
  });

  it("같은 세션의 저장 요청 중 두 번째 클릭과 저장 단축 동작은 무시한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await editFirstTitle(user, "내 초안");
    const { held } = holdPatch(PATCH_PATH);
    const { requests } = recordApiRequests();

    await user.click(editorButton("저장"));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(editorButton("저장")).toBeDisabled();
    await user.click(editorButton("저장"));
    await pressSaveShortcut(user);
    await flushApiRequest();
    expect(held).toHaveLength(1);
    expect(count(requests, PATCH_CARD)).toBe(1);
    // 저장 요청 중에도 "내 수정 버리기"는 누를 수 있다
    expect(editorButton("내 수정 버리기")).toBeEnabled();

    held[0]!.pass();
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(count(requests, PATCH_CARD)).toBe(1);
  });

  it.each([
    ["invalid", "입력값을 확인하세요."],
    ["network", "서버에 연결할 수 없습니다. 다시 시도하세요."],
    ["server", "서버에 연결할 수 없습니다. 다시 시도하세요."],
  ] as const)(
    "PATCH %s 실패는 '%s'를 보이고 초안을 유지하며 자동 재전송하지 않는다",
    async (kind, message) => {
      const user = userEvent.setup();
      await renderDoctor("/doctor/NS10", "NS10");
      server.use(errorHandlers.patchRecommendation(kind));
      const { requests } = recordApiRequests();
      await editFirstTitle(user, "내 초안");

      await user.click(editorButton("저장"));

      expect(await within(editor()).findByRole("alert")).toHaveTextContent(message);
      await flushApiRequest();
      expect(itemField(1, "제목")).toHaveValue("내 초안");
      expect(editorButton("저장")).toBeEnabled();
      expect(count(requests, PATCH_CARD)).toBe(1);
      expect(count(requests, GET_CARD)).toBe(0);
    },
  );

  it("PATCH 404는 '환자 또는 카드를 찾을 수 없습니다.'를 보이고 카드를 다시 읽으며 초안을 유지한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    server.use(errorHandlers.patchRecommendation("not_found"));
    const { requests } = recordApiRequests();
    await editFirstTitle(user, "내 초안");

    await user.click(editorButton("저장"));

    expect(await within(editor()).findByRole("alert")).toHaveTextContent(
      "환자 또는 카드를 찾을 수 없습니다.",
    );
    await waitFor(() => expect(count(requests, GET_CARD)).toBe(1));
    expect(requests.indexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(PATCH_CARD));
    expect(itemField(1, "제목")).toHaveValue("내 초안");
  });

  it("편집 중 '다시 만들기'는 '먼저 편집을 취소하세요'를 안내하고 시트를 열지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await startEdit(user);
    expect(cardButton("수정")).toBeDisabled();

    await user.click(cardButton("다시 만들기"));

    expect(within(cardPanel()).getByText("먼저 편집을 취소하세요")).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    // 편집을 끝내면 안내가 사라지고 다시 만들기 시트가 열린다
    await user.click(editorButton("내 수정 버리기"));
    expect(within(cardPanel()).queryByText("먼저 편집을 취소하세요")).toBeNull();
    await user.click(cardButton("다시 만들기"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("편집 중에는 확정 버튼이 닫힌다(확정은 편집 중 막힘)", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    expect(cardButton("확정")).toBeEnabled();
    await startEdit(user);

    expect(cardButton("확정")).toBeDisabled();
    await user.click(cardButton("확정"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("'수정'은 active 카드에만 있다", async () => {
    await renderWithCards([card({ status: "failed" })]);
    expect(within(cardPanel()).queryByRole("button", { name: "수정" })).toBeNull();
  });

  it.each(["제목", "내용"])(
    "editing 단계의 %s 칸에서 저장 단축 동작(Ctrl+Enter)은 PATCH 1건을 보내고 편집을 끝낸다",
    async (label) => {
      const user = userEvent.setup();
      await renderDoctor("/doctor/NS10", "NS10");
      const { requests } = recordApiRequests();
      await editFirstTitle(user, "단축 저장");

      await pressSaveShortcut(user, label);

      await waitFor(() => expect(queryEditor()).toBeNull());
      await flushApiRequest();
      expect(count(requests, PATCH_CARD)).toBe(1);
      expect(latestCard().items[0]!.title).toBe("단축 저장");
    },
  );

  it("한글 입력 확정 중(isComposing·keyCode 229)의 Enter·Ctrl+Enter는 저장하지 않고, 확정 뒤 Enter는 저장한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { requests } = recordApiRequests();
    await editFirstTitle(user, "한글 제목");
    const title = itemField(1, "제목");

    // 확정 Enter는 기본 동작(입력 칸의 암시적 제출)을 막는다. fireEvent는 기본 동작이 막히면 false를 돌려준다
    expect(fireEvent.keyDown(title, { key: "Enter", ctrlKey: true, isComposing: true })).toBe(
      false,
    );
    expect(fireEvent.keyDown(title, { key: "Enter", isComposing: true })).toBe(false);
    // Safari는 확정 Enter를 isComposing 없이 keyCode 229로 보낸다
    expect(fireEvent.keyDown(title, { key: "Enter", keyCode: 229 })).toBe(false);
    expect(fireEvent.keyDown(title, { key: "Enter", ctrlKey: true, keyCode: 229 })).toBe(false);
    await flushApiRequest();
    expect(count(requests, PATCH_CARD)).toBe(0);
    expect(queryEditor()).not.toBeNull();

    // 입력 칸 Enter(암시적 제출)는 저장 버튼과 같다
    await user.type(title, "{Enter}");
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(count(requests, PATCH_CARD)).toBe(1);
  });

  it("한글 확정 Enter 뒤 제출이 오지 않았으면 저장 버튼 클릭은 그대로 저장한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { requests } = recordApiRequests();
    await editFirstTitle(user, "한글 제목");

    // Chrome은 확정 Enter 뒤 암시적 제출을 보내지 않는 경우가 많다
    fireEvent.keyDown(itemField(1, "제목"), { key: "Enter", isComposing: true });
    await user.click(editorButton("저장"));

    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(count(requests, PATCH_CARD)).toBe(1);
  });

  it("새 항목 ID는 지운 원래 항목의 ID와 겹치지 않는다", async () => {
    const user = userEvent.setup();
    await renderWithCards([card({ items: [item({ item_id: "d_AAAAAAAA" })] })]);
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    await startEdit(user);
    await user.click(within(itemGroup(1)).getByRole("button", { name: "삭제" }));

    // 처음 8글자는 지운 항목과 같은 "AAAAAAAA", 다시 뽑으면 "BBBBBBBB"
    const random = vi.spyOn(Math, "random");
    Array.from({ length: 8 }).forEach(() => random.mockReturnValueOnce(0));
    random.mockReturnValue(1 / 62);
    await user.click(editorButton("항목 추가"));
    random.mockRestore();
    await user.type(itemField(1, "제목"), "새 항목");
    await user.click(editorButton("저장"));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]!.items.map((i) => i.item_id)).toEqual(["d_BBBBBBBB"]);
  });

  it("편집을 시작하면 첫 입력 칸으로, 버리기·저장 성공으로 편집기가 사라지면 '수정'으로 포커스가 간다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    await startEdit(user);
    expect(itemField(1, "제목")).toHaveFocus();
    await user.click(editorButton("내 수정 버리기"));
    expect(cardButton("수정")).toHaveFocus();

    await editFirstTitle(user, "포커스 저장");
    await user.click(editorButton("저장"));
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(cardButton("수정")).toHaveFocus();
  });

  it("저장 요청 중 포커스를 편집기 밖으로 옮겼으면, 저장 성공으로 편집기가 사라져도 포커스를 가져가지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { held } = holdPatch(PATCH_PATH);

    await editFirstTitle(user, "포커스 유지");
    await user.click(editorButton("저장"));
    await waitFor(() => expect(held).toHaveLength(1));
    const elsewhere = cardButton("다시 만들기");
    act(() => elsewhere.focus());
    act(() => held[0]!.pass());

    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(elsewhere).toHaveFocus();
    expect(cardButton("수정")).not.toHaveFocus();
  });
});
