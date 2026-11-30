// 화면 ③ 추천 항목 확정의 오류·잠금·포커스 테스트(`docs/specs/frontend-doctor-status.md` '확정'·'오류').
// - 오류 표: 확정 409(`stale`·`not_editable`) → 시트 닫기·카드 재조회·선택 기본값, 404 → 시트 닫기·카드 재조회,
//   422·연결 실패 → 시트·선택 유지. 409·404 뒤 카드 재조회가 끝날 때까지 확정 조작(확정·체크 상자)을 막는다.
// - 시트(확정·다시 만들기)가 열린 동안과 확정 요청 중에는 카드 조작을 막는다. 배경막을 우회한 클릭을 가정해
//   disabled로 단언한다. 잠금 표 자체는 `panelLocks.test.ts`에 있다.
// - 카드가 사라져 포커스가 있던 카드 안 요소가 빠지면 패널 제목("추천 카드")으로 포커스를 옮긴다.
// 확정 흐름·확정 묶음 고정 테스트는 `ConfirmItems.test.tsx`에 있다.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { NS10_CARD_ID } from "../../mocks/clinicalFixtures";
import { errorHandlers } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import {
  after,
  cardPanelTitle,
  CONFIRM_PATH,
  CONFLICT,
  confirmPost,
  dialog,
  expectCardControls,
  expectClosedAndReloaded,
  FIXTURE_SHEET,
  FORTIFY,
  itemCheckbox,
  NO_CARD,
  ONS,
  openConfirmSheet,
  recordConfirm,
  sheetButton,
  sheetItemTexts,
} from "../../test/confirmItems";
import { patientLink, renderDoctor, waitForDoctorReady } from "../../test/doctorScreen";
import { holdGet, holdPost, nextStatus } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import {
  CARD_GET_PATH,
  cardButton,
  cardPanel,
  confirmAction,
  confirmElsewhere,
  count,
  GET_CARD,
  startEdit,
} from "../../test/recommendationCard";

type User = ReturnType<typeof userEvent.setup>;

/** 바로 확정해 409 안내가 보일 때까지 진행한다 */
async function failWithConflict(user: User) {
  await confirmAction(user, "확정");
  await waitFor(() => expect(within(cardPanel()).getByRole("alert")).toHaveTextContent(CONFLICT));
}

describe("화면 ③ 추천 항목 확정 오류", () => {
  it("확정 409 not_editable: 안내를 보이고 시트를 닫고 카드를 다시 읽어 선택을 기본값으로 되돌린다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    server.use(errorHandlers.confirmRecommendation("conflict", "not_editable"));
    const { requests } = recordConfirm();
    await user.click(itemCheckbox(ONS));

    await openConfirmSheet(user);
    expect(sheetItemTexts()).toHaveLength(2);
    await user.click(sheetButton("확정"));

    await expectClosedAndReloaded(requests, NS10_CARD_ID, CONFLICT);
    // 재조회가 끝나면 확정 조작이 풀린다. 같은 ID 카드라도 선택은 기본값(전부)으로 돌아간다
    await waitFor(() => expect(cardButton("확정")).toBeEnabled());
    expect(itemCheckbox(ONS)).toBeChecked();
    expect(itemCheckbox(FORTIFY)).toBeChecked();
    // 다시 열면 안내가 지워진다
    await openConfirmSheet(user);
    expect(within(cardPanel()).queryByRole("alert")).toBeNull();
    expect(sheetItemTexts()).toEqual(FIXTURE_SHEET);
  });

  it("확정 404: 안내를 보이고 시트를 닫고 카드를 다시 읽는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    server.use(errorHandlers.confirmRecommendation("not_found"));
    const { requests } = recordConfirm();

    await confirmAction(user, "확정");

    await expectClosedAndReloaded(requests, NS10_CARD_ID, "환자 또는 카드를 찾을 수 없습니다.");
  });

  it.each([
    ["invalid", "입력값을 확인하세요."],
    ["network", "서버에 연결할 수 없습니다. 다시 시도하세요."],
  ] as const)(
    "확정 %s: 안내를 시트 안에 보이고 시트와 선택을 유지하며 다시 보내지 않는다",
    async (kind, message) => {
      const user = userEvent.setup();
      await renderDoctor("/doctor/NS10", "NS10");
      server.use(errorHandlers.confirmRecommendation(kind));
      const { bodies, requests } = recordConfirm();
      await user.click(itemCheckbox(ONS));

      await confirmAction(user, "확정");

      await waitFor(() => expect(within(dialog()!).getByRole("alert")).toHaveTextContent(message));
      expect(sheetItemTexts()).toEqual(FIXTURE_SHEET.slice(0, 2));
      expect(sheetButton("확정")).toBeEnabled();
      expect(count(requests, confirmPost(NS10_CARD_ID))).toBe(1);
      expect(bodies).toHaveLength(1);
      expect(count(after(requests, confirmPost(NS10_CARD_ID)), GET_CARD)).toBe(0);

      // 취소해도 선택은 그대로다
      await user.click(sheetButton("취소"));
      expect(dialog()).toBeNull();
      expect(itemCheckbox(ONS)).not.toBeChecked();
      expect(itemCheckbox(FORTIFY)).toBeChecked();
    },
  );

  it("확정 409 뒤 카드 재조회가 끝날 때까지 확정과 체크 상자를 막는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    server.use(errorHandlers.confirmRecommendation("conflict", "stale"));
    const { held } = holdGet(CARD_GET_PATH);

    await failWithConflict(user);
    await waitFor(() => expect(held).toHaveLength(1));
    expect(dialog()).toBeNull();
    expect(cardButton("확정")).toBeDisabled();
    expect(itemCheckbox(ONS)).toBeDisabled();
    // 수정·다시 만들기는 막지 않는다
    expect(cardButton("수정")).toBeEnabled();
    expect(cardButton("다시 만들기")).toBeEnabled();

    held[0]!.pass();
    await waitFor(() => expect(cardButton("확정")).toBeEnabled());
    expect(itemCheckbox(ONS)).toBeEnabled();
  });

  it("확정 실패 안내는 다시 만들기 시트를 열거나 편집을 시작하면 지운다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    server.use(errorHandlers.confirmRecommendation("conflict", "not_editable"));

    await failWithConflict(user);
    await waitFor(() => expect(cardButton("확정")).toBeEnabled());
    await user.click(cardButton("다시 만들기"));
    expect(within(cardPanel()).queryByText(CONFLICT)).toBeNull();
    await user.click(sheetButton("취소"));

    await failWithConflict(user);
    await waitFor(() => expect(cardButton("확정")).toBeEnabled());
    await startEdit(user);
    expect(within(cardPanel()).queryByText(CONFLICT)).toBeNull();
  });
});

describe("화면 ③ 추천 항목 확정 잠금", () => {
  it("중복 제출 방지: 확정 요청 중에는 시트 버튼과 카드 조작을 막고 요청은 1건만 나간다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { gate, arrived } = holdPost(CONFIRM_PATH);
    const { requests } = recordConfirm();

    await confirmAction(user, "확정");
    await arrived.promise;

    expect(sheetButton("확정")).toBeDisabled();
    expect(sheetButton("취소")).toBeDisabled();
    expectCardControls(false);
    fireEvent.click(sheetButton("확정"));
    fireEvent.click(cardButton("확정"));

    gate.resolve();
    await waitFor(() => expect(dialog()).toBeNull());
    expect(count(requests, confirmPost(NS10_CARD_ID))).toBe(1);
  });

  it("확정 시트가 열린 동안 카드의 수정·다시 만들기·확정·체크 상자가 막힌다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    await openConfirmSheet(user);
    // 배경막을 우회해 눌러도 동작하지 않도록 막혀 있어야 한다
    expectCardControls(false);
    fireEvent.click(cardButton("다시 만들기"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    await user.click(sheetButton("취소"));
    expectCardControls(true);
  });

  it("다시 만들기 시트가 열린 동안 확정과 체크 상자가 막힌다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    await user.click(cardButton("다시 만들기"));
    expectCardControls(false);
    fireEvent.click(cardButton("확정"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog()!).queryByRole("list", { name: "확정할 항목" })).toBeNull();
  });

  it("편집 중에는 체크 상자도 막는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await startEdit(user);
    expect(itemCheckbox(ONS)).toBeDisabled();
    expect(cardButton("확정")).toBeDisabled();
  });

  it("확정 201로 카드가 사라지면 포커스를 패널 제목으로 옮긴다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    await confirmAction(user, "확정");
    await waitFor(() => expect(within(cardPanel()).getByText(NO_CARD)).toBeInTheDocument());

    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(cardPanelTitle());
  });

  it("다른 곳의 확정으로 카드가 사라져 포커스가 있던 체크 상자가 빠지면 패널 제목으로 포커스를 옮긴다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await user.click(itemCheckbox(ONS));
    expect(document.activeElement).toBe(itemCheckbox(ONS));

    confirmElsewhere();
    await waitFor(() => expect(within(cardPanel()).getByText(NO_CARD)).toBeInTheDocument());

    expect(document.activeElement).toBe(cardPanelTitle());
  });

  it("확정 요청 중 환자를 바꾸면 응답을 버린다: 새 환자 패널에 시트·안내가 없고 원 환자를 다시 읽지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { gate, arrived } = holdPost(CONFIRM_PATH);
    const { requests } = recordConfirm();

    await confirmAction(user, "확정");
    await arrived.promise;
    await user.click(patientLink("NS09"));
    await waitForDoctorReady();
    expect(patientLink("NS09")).toHaveAttribute("aria-current", "page");
    const switchedAt = requests.length;
    const status = nextStatus("post", CONFIRM_PATH);

    gate.resolve();
    // 서버는 커밋한다(201). 응답 처리까지 흘려 보낸다
    expect(await status).toBe(201);
    await flushApiRequest();

    expect(dialog()).toBeNull();
    expect(within(cardPanel()).queryByRole("alert")).toBeNull();
    expect(
      requests.slice(switchedAt).filter((r) => r.startsWith("GET /api/patients/NS10")),
    ).toEqual([]);
  });
});
