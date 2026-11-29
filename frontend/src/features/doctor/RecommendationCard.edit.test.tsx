// 화면 ③ 추천 카드 편집(PATCH)과 충돌 뒤 다시 저장 테스트(스펙 3.6 '수정'·'오류'·'stale 뒤 다시 저장', 계획 Story 12).
// - 화면 데이터는 조회 응답에서만 온다. PATCH 200은 편집을 끝내고 카드 재조회만 부른다(스펙 3.4 규칙 4).
// - 409(`stale`·`not_editable`) 뒤 충돌 재조회는 카드 자원의 `refetch()` 결과로만 판정한다.
// - PATCH 응답과 충돌 조회 결과는 그 요청을 시작한 편집 세션에만 귀속된다. 세션 테스트는 "요청 보류 → 초안 버림 →
//   같은 카드 새 편집 → 보류 해제" 순서로, 새 편집의 제목 입력값과 다음 저장 본문의 `expected_updated_at`을 단언한다.
// - 모의 상태 변경은 이벤트 없이 하고(`changeFirstItem`), SSE 재조회가 필요한 테스트만 이벤트를 발행한다.
//   그래서 화면이 보이는 카드는 첫 `open` 재조회 결과(T0) 그대로이고, 변화는 검증하려는 경로 때문이다.
// 편집 기본 동작(저장 성공·오류 안내·중복 제출)은 `RecommendationCard.editForm.test.tsx`에 있다.
import { fireEvent } from "@testing-library/dom";
import { act, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  confirmRecommendation as confirmInMock,
  regenerateRecommendation,
} from "../../mocks/clinical";
import { NS10_CARD_ID } from "../../mocks/clinicalFixtures";
import { eventBus } from "../../mocks/eventBus";
import { mockState } from "../../mocks/state";
import { doctorEvents, patientLink, publishSystem, renderDoctor } from "../../test/doctorScreen";
import {
  holdGet,
  holdPatch,
  holdResponse,
  nextStatus,
  recordApiRequests,
  recordBodies,
} from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import {
  CARD_GET_PATH,
  cardButton,
  cardPanel,
  changeFirstItem,
  count,
  editFirstTitle,
  editor,
  editorButton,
  GET_CARD,
  itemField,
  latestCard,
  nextSaveBaseline,
  PATCH_CARD,
  PATCH_PATH,
  type PatchBody,
  pressSaveShortcut,
  pinnedUpdatedAt,
  queryEditor,
  queryEditorButton,
  queryPinned,
  retype,
  saveIntoHeldReload,
  shownCardStamp,
} from "../../test/recommendationCard";

const STALE = "다른 곳에서 카드가 바뀌었습니다. 최신 카드를 확인하고 다시 저장하세요.";
const NOT_EDITABLE = "이 카드는 더 이상 고칠 수 없습니다.";
const PINNED_NOTICE =
  "저장하면 최신 카드의 항목 목록이 내 초안으로 바뀝니다. 초안에 없는 항목은 지워집니다.";
const CLOSED = /카드가 새로 만들어졌거나 확정되어 이 초안은 저장할 수 없습니다/;
const RELOAD_FAILED = "최신 카드를 읽지 못했습니다";
const V1_AT = "2026-11-27T09:30:00.000000";
const V2_AT = "2026-11-27T09:40:00.000000";

/** 편집기 안에 `text`가 보이는지 */
function editorHas(text: string | RegExp): boolean {
  return within(editor()).queryByText(text) !== null;
}

/** 다른 곳의 다시 만들기(모의 상태 + `recommendation.created`) */
function regenerateElsewhere(): void {
  act(() => {
    const outcome = regenerateRecommendation(mockState.get(), "NS10");
    if (!outcome.ok) throw new Error("다른 곳의 다시 만들기가 실패했다");
    mockState.update(() => outcome.state);
    eventBus.publishSystem(doctorEvents.recCreated("NS10"));
  });
}

/** 다른 곳의 확정(지금 카드 기준, 모의 상태 + `prescription.confirmed`) */
function confirmElsewhere(): void {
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

/** 첫 PATCH가 `stale`이 되게 카드를 V1으로 바꿔 두고 저장해 V1이 고정될 때까지 기다린다 */
async function pinV1(user: ReturnType<typeof userEvent.setup>) {
  await editFirstTitle(user, "내 초안");
  changeFirstItem(V1_AT, "다른 곳 제목 V1");
  await user.click(editorButton("저장"));
  await waitFor(() => expect(pinnedUpdatedAt()).toBe(V1_AT));
}

describe("화면 ③ 추천 카드 편집 입력 검사", () => {
  it("존재하지 않는 날짜 2026-02-30은 그 칸에 오류를 보이고 PATCH를 보내지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { requests } = recordApiRequests();

    await editFirstTitle(user, "제목");
    const reviewDate = itemField(1, "재평가일");
    await retype(user, reviewDate, "2026-02-30");
    await user.click(editorButton("저장"));
    await flushApiRequest();

    expect(reviewDate).toHaveAttribute("aria-invalid", "true");
    expect(reviewDate).toHaveAccessibleDescription("존재하지 않는 날짜입니다");
    expect(within(editor()).getByText("존재하지 않는 날짜입니다")).toBeInTheDocument();
    expect(requests.filter((r) => r.startsWith("PATCH"))).toEqual([]);

    // 고치면 오류가 사라지고 저장된다
    await retype(user, reviewDate, "2026-02-28");
    expect(reviewDate).not.toHaveAttribute("aria-invalid", "true");
    await user.click(editorButton("저장"));
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(count(requests, PATCH_CARD)).toBe(1);
    expect(latestCard().items[0]!.review_date).toBe("2026-02-28");
  });
});

describe("화면 ③ 추천 카드 편집 충돌", () => {
  it("PATCH stale: 초안 유지 → 고정 버전 표시 → 다시 저장의 expected_updated_at이 고정 버전 값", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const t0 = shownCardStamp().updatedAt!;
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    const { requests } = recordApiRequests();

    await pinV1(user);

    expect(bodies[0]!.expected_updated_at).toBe(t0);
    expect(editorHas(STALE)).toBe(true);
    expect(editorHas(PINNED_NOTICE)).toBe(true);
    expect(within(queryPinned()!).getByText("다른 곳 제목 V1")).toBeInTheDocument();
    expect(itemField(1, "제목")).toHaveValue("내 초안");
    expect(queryEditorButton("저장")).toBeNull();
    // 충돌 재조회는 409 뒤에 나간다
    expect(requests.indexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(PATCH_CARD));

    await user.click(editorButton("내 수정으로 다시 저장"));
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(bodies[1]!.expected_updated_at).toBe(V1_AT);
    expect(latestCard().items[0]!.title).toBe("내 초안");
  });

  it("stale 고정 뒤 SSE로 카드가 또 바뀌어도 고정 사본 표시와 다시 저장 기준값이 그대로다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    await pinV1(user);

    changeFirstItem(V2_AT, "다른 곳 제목 V2");
    publishSystem(doctorEvents.recUpdated("NS10"));
    // 원본 카드 표시는 V2로 바뀐다
    await waitFor(() => expect(shownCardStamp().updatedAt).toBe(V2_AT));
    await flushApiRequest();

    expect(pinnedUpdatedAt()).toBe(V1_AT);
    expect(within(queryPinned()!).getByText("다른 곳 제목 V1")).toBeInTheDocument();
    expect(within(queryPinned()!).queryByText("다른 곳 제목 V2")).toBeNull();

    const status = nextStatus("patch", PATCH_PATH);
    await user.click(editorButton("내 수정으로 다시 저장"));
    expect(await status).toBe(409);
    expect(bodies[1]!.expected_updated_at).toBe(V1_AT);
  });

  it("stale 다시 저장이 또 stale이면 새 버전으로 다시 고정한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    await pinV1(user);

    changeFirstItem(V2_AT, "다른 곳 제목 V2");
    await user.click(editorButton("내 수정으로 다시 저장"));
    await waitFor(() => expect(pinnedUpdatedAt()).toBe(V2_AT));
    expect(bodies[1]!.expected_updated_at).toBe(V1_AT);
    expect(within(queryPinned()!).getByText("다른 곳 제목 V2")).toBeInTheDocument();
    expect(itemField(1, "제목")).toHaveValue("내 초안");

    await user.click(editorButton("내 수정으로 다시 저장"));
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(bodies[2]!.expected_updated_at).toBe(V2_AT);
  });

  it("stale 뒤 다시 읽기 실패: 다시 저장 닫힘 → '다시 시도' 성공 시 고정 상태로 간다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);

    const { held } = await saveIntoHeldReload(user, "내 초안", V1_AT);
    act(() => held[0]!.fail("server"));

    await waitFor(() => expect(editorHas(RELOAD_FAILED)).toBe(true));
    expect(queryEditorButton("내 수정으로 다시 저장")).toBeNull();
    expect(queryEditorButton("저장")).toBeNull();
    expect(queryPinned()).toBeNull();

    await user.click(editorButton("다시 시도"));
    await waitFor(() => expect(held).toHaveLength(2));
    act(() => held[1]!.pass());
    await waitFor(() => expect(pinnedUpdatedAt()).toBe(V1_AT));
    expect(editorHas(RELOAD_FAILED)).toBe(false);

    expect(await nextSaveBaseline(user, bodies, "내 수정으로 다시 저장")).toBe(V1_AT);
    await waitFor(() => expect(queryEditor()).toBeNull());
  });

  it("stale 충돌 재조회와 SSE 재조회가 겹치면 더 최신 응답으로 판정한다(응답 순서 뒤집기)", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);

    const { held, changed: v1 } = await saveIntoHeldReload(user, "내 초안", V1_AT);
    // 충돌 재조회(held[0])가 응답하기 전에 카드가 V2가 되고 SSE 재조회(held[1])가 나간다
    changeFirstItem(V2_AT, "다른 곳 제목 V2");
    publishSystem(doctorEvents.recUpdated("NS10"));
    await waitFor(() => expect(held).toHaveLength(2));

    // 나중 요청(V2)이 먼저 응답한다 → 충돌 재조회도 그 결과로 판정한다
    act(() => held[1]!.pass());
    await waitFor(() => expect(pinnedUpdatedAt()).toBe(V2_AT));
    // 늦게 온 이전 요청(V1 본문)은 버려진다
    act(() => held[0]!.respond(v1));
    await flushApiRequest();
    expect(pinnedUpdatedAt()).toBe(V2_AT);
    expect(shownCardStamp().updatedAt).toBe(V2_AT);

    expect(await nextSaveBaseline(user, bodies, "내 수정으로 다시 저장")).toBe(V2_AT);
    await waitFor(() => expect(queryEditor()).toBeNull());
  });

  it("반복 충돌 중 다시 저장 차단: 충돌 재조회 보류 동안 PATCH가 늘지 않고, 해제 뒤 새 버전으로 저장한다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    const { requests } = recordApiRequests();
    // 1. PATCH stale로 V1 고정
    await pinV1(user);

    // 2. 카드가 V2가 되고, 카드 GET을 보류한 뒤 다시 저장 → 409 stale, 충돌 재조회 GET 보류
    changeFirstItem(V2_AT, "다른 곳 제목 V2");
    const { held } = holdGet(CARD_GET_PATH);
    await user.click(editorButton("내 수정으로 다시 저장"));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(count(requests, PATCH_CARD)).toBe(2);

    // 3. 보류 중: 다시 저장 버튼 없음, 저장 단축 동작(Ctrl+Enter)에도 PATCH가 늘지 않음, V1 고정 사본 없음
    expect(queryEditorButton("내 수정으로 다시 저장")).toBeNull();
    expect(queryEditorButton("저장")).toBeNull();
    await pressSaveShortcut(user);
    await flushApiRequest();
    expect(count(requests, PATCH_CARD)).toBe(2);
    expect(queryPinned()).toBeNull();
    expect(editorHas(PINNED_NOTICE)).toBe(false);
    expect(within(editor()).getByRole("status")).toHaveTextContent(
      "최신 카드를 다시 읽는 중입니다",
    );

    // 4. GET을 풀면 V2로 다시 고정되고, 다시 저장은 V2 기준값으로 나간다
    act(() => held[0]!.pass());
    await waitFor(() => expect(pinnedUpdatedAt()).toBe(V2_AT));
    await user.click(editorButton("내 수정으로 다시 저장"));
    await waitFor(() => expect(queryEditor()).toBeNull());
    expect(count(requests, PATCH_CARD)).toBe(3);
    expect(bodies[2]!.expected_updated_at).toBe(V2_AT);
  });

  it.each([
    ["다시 만들기", regenerateElsewhere],
    ["확정", confirmElsewhere],
  ] as const)(
    "not_editable: 다른 곳의 %s 뒤 첫 저장은 초안을 읽기 전용으로 두고 다시 저장을 닫는다",
    async (_, happenElsewhere) => {
      const user = userEvent.setup();
      await renderDoctor("/doctor/NS10", "NS10");
      const { requests } = recordApiRequests();
      await editFirstTitle(user, "내 초안");
      happenElsewhere();
      await waitFor(() => expect(shownCardStamp().id).not.toBe(NS10_CARD_ID));

      await user.click(editorButton("저장"));

      await waitFor(() => expect(editorHas(CLOSED)).toBe(true));
      expect(within(editor()).getByRole("status")).toHaveTextContent(CLOSED);
      expect(editorHas(NOT_EDITABLE)).toBe(true);
      expect(itemField(1, "제목")).toHaveValue("내 초안");
      expect(itemField(1, "제목")).toHaveAttribute("readonly");
      expect(queryEditorButton("저장")).toBeNull();
      expect(queryEditorButton("내 수정으로 다시 저장")).toBeNull();
      expect(queryEditorButton("항목 추가")).toBeNull();
      expect(queryPinned()).toBeNull();
      await pressSaveShortcut(user);
      await flushApiRequest();
      expect(count(requests, PATCH_CARD)).toBe(1);

      await user.click(editorButton("내 수정 버리기"));
      expect(queryEditor()).toBeNull();
    },
  );
});

describe("화면 ③ 추천 카드 편집 렌더 전 단축 동작", () => {
  it.each([
    ["409", true],
    ["200", false],
  ] as const)(
    "PATCH %s 처리 직후 다음 렌더 전의 저장 단축 동작은 PATCH를 보내지 않는다",
    async (_, conflict) => {
      const user = userEvent.setup();
      await renderDoctor("/doctor/NS10", "NS10");
      await editFirstTitle(user, "내 초안");
      if (conflict) changeFirstItem(V1_AT, "다른 곳 제목 V1");
      const patch = holdPatch(PATCH_PATH);
      const get = holdGet(CARD_GET_PATH);
      const { requests } = recordApiRequests();
      await user.click(editorButton("저장"));
      await waitFor(() => expect(patch.held).toHaveLength(1));
      const title = itemField(1, "제목");

      // 같은 act 안: 응답 처리(충돌 재조회 또는 성공 뒤 재조회 GET 도착)까지 진행하고, 상태 갱신이 그려지기 전에
      // 이전 렌더의 편집기에서 단축 동작을 한다. 판정은 렌더 클로저가 아니라 바로 바뀌는 값으로 해야 한다
      await act(async () => {
        patch.held[0]!.pass();
        // 200이면 SSE 재조회도 함께 나가므로 1건 이상
        await vi.waitFor(() => expect(get.held.length).toBeGreaterThanOrEqual(1));
        fireEvent.keyDown(title, { key: "Enter", ctrlKey: true });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await flushApiRequest();
      expect(count(requests, PATCH_CARD)).toBe(1);
      expect(patch.held).toHaveLength(1);

      act(() => get.held.forEach((request) => request.pass()));
      await flushApiRequest();
    },
  );

  it("같은 렌더에서 저장 단축 동작을 두 번 하면 PATCH는 한 번만 보낸다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await editFirstTitle(user, "내 초안");
    const patch = holdPatch(PATCH_PATH);
    const { requests } = recordApiRequests();
    const title = itemField(1, "제목");

    // 같은 act 안이라 첫 저장의 상태 갱신이 그려지기 전에 두 번째 단축 동작이 같은 렌더의 편집기로 들어간다
    await act(async () => {
      fireEvent.keyDown(title, { key: "Enter", ctrlKey: true });
      fireEvent.keyDown(title, { key: "Enter", ctrlKey: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await flushApiRequest();
    expect(count(requests, PATCH_CARD)).toBe(1);
    expect(patch.held).toHaveLength(1);

    act(() => patch.held[0]!.pass());
    await waitFor(() => expect(queryEditor()).toBeNull());
  });
});

describe("화면 ③ 추천 카드 편집 세션", () => {
  it("이전 세션 PATCH 성공 응답은 새 편집을 닫거나 기준값을 바꾸지 않는다", async () => {
    const user = userEvent.setup();
    const { mock } = await renderDoctor("/doctor/NS10", "NS10");
    const t0 = shownCardStamp().updatedAt!;

    // 1. 제목 A로 저장 → PATCH 보류(요청 기록은 보류보다 나중에 얹어 도착 시점에 남긴다)
    await editFirstTitle(user, "제목 A");
    const { held } = holdPatch(PATCH_PATH);
    const { requests } = recordApiRequests();
    await user.click(editorButton("저장"));
    await waitFor(() => expect(held).toHaveLength(1));
    // 2. 초안 버림
    await user.click(editorButton("내 수정 버리기"));
    expect(queryEditor()).toBeNull();
    // 3. 같은 카드에서 새 편집(기준값 T0), 제목 B
    expect(shownCardStamp().updatedAt).toBe(t0);
    await editFirstTitle(user, "제목 B");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    // 원본 갱신이 SSE가 아니라 이전 세션 성공 응답의 재조회 때문임을 보이려고 SSE를 끊는다
    mock.disconnect();
    expect(count(requests, GET_CARD)).toBe(0);

    // 4. 보류한 PATCH를 기본 핸들러로 푼다 → 200, 카드 updated_at T1
    act(() => held[0]!.pass());
    await waitFor(() => expect(latestCard().updated_at).not.toBe(t0));
    const t1 = latestCard().updated_at;
    // 원본 카드 표시는 A(T1)로 갱신된다: PATCH 다음에 카드 GET 1건
    await waitFor(() => expect(shownCardStamp().updatedAt).toBe(t1));
    expect(within(cardPanel()).getByText("제목 A")).toBeInTheDocument();
    await flushApiRequest();
    expect(count(requests, GET_CARD)).toBe(1);
    expect(requests.indexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(PATCH_CARD));

    // 5. 새 편집은 열린 채 제목 B, 다음 저장의 기준값은 T0
    expect(queryEditor()).not.toBeNull();
    expect(itemField(1, "제목")).toHaveValue("제목 B");
    expect(editorHas(STALE)).toBe(false);
    expect(await nextSaveBaseline(user, bodies)).toBe(t0);
    expect(bodies[0]!.items[0]!.title).toBe("제목 B");
    act(() => held[1]!.pass());
    await flushApiRequest();
  });

  it("이전 세션 PATCH 409 응답은 충돌 재조회를 시작하지 않고 새 편집을 바꾸지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const t0 = shownCardStamp().updatedAt!;

    // 1. 제목 A, 카드가 바뀌어(이벤트 없음) 저장이 stale이 될 상태에서 PATCH 보류
    await editFirstTitle(user, "제목 A");
    changeFirstItem(V1_AT, "다른 곳 제목 V1");
    const { held } = holdPatch(PATCH_PATH);
    await user.click(editorButton("저장"));
    await waitFor(() => expect(held).toHaveLength(1));
    // 2. 초안 버림 3. 같은 카드 새 편집(화면 카드는 T0 그대로), 제목 B
    await user.click(editorButton("내 수정 버리기"));
    expect(shownCardStamp().updatedAt).toBe(t0);
    await editFirstTitle(user, "제목 B");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);
    const { requests } = recordApiRequests();

    // 4. 보류한 PATCH를 푼다 → 409 stale
    const status = nextStatus("patch", PATCH_PATH);
    act(() => held[0]!.pass());
    expect(await status).toBe(409);
    await flushApiRequest();
    await flushApiRequest();

    // 5. 충돌 재조회 GET 없음, 안내 없음, 새 편집 그대로
    expect(count(requests, GET_CARD)).toBe(0);
    expect(editorHas(STALE)).toBe(false);
    expect(editorHas(PINNED_NOTICE)).toBe(false);
    expect(queryPinned()).toBeNull();
    expect(itemField(1, "제목")).toHaveValue("제목 B");
    expect(await nextSaveBaseline(user, bodies)).toBe(t0);
    act(() => held[1]!.pass());
    await flushApiRequest();
  });

  it("이전 편집 세션 충돌 조회 무효화: 첫 충돌 조회 결과는 새 편집에 쓰지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    // 1~2. 저장이 stale이 되게 하고, 카드 GET을 보류한 뒤 저장 → 409 뒤 충돌 재조회 보류
    const { held } = await saveIntoHeldReload(user, "제목 A", V1_AT);
    // 3. 초안 버림 4. 같은 카드 새 편집(기준값은 보이는 카드의 updated_at)
    await user.click(editorButton("내 수정 버리기"));
    const baseline = shownCardStamp().updatedAt!;
    await editFirstTitle(user, "제목 B");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);

    // 5. 보류한 GET을 푼다(같은 카드 ID·active의 최신 카드 V1) → 원본 표시는 V1
    act(() => held[0]!.pass());
    await waitFor(() => expect(shownCardStamp().updatedAt).toBe(V1_AT));
    await flushApiRequest();

    // 6. 새 초안·기준값 그대로, 고정 안내 없음
    expect(itemField(1, "제목")).toHaveValue("제목 B");
    expect(editorHas(PINNED_NOTICE)).toBe(false);
    expect(queryPinned()).toBeNull();
    expect(editorHas(STALE)).toBe(false);
    expect(await nextSaveBaseline(user, bodies)).toBe(baseline);
    expect(bodies[0]!.expected_updated_at).not.toBe(V1_AT);
  });

  it("이전 편집 세션 충돌 조회 무효화: '다시 시도' 조회 결과는 새 편집에 쓰지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    // 카드 GET은 이 보류가 계속 붙잡는다(첫 충돌 조회 = held[0], "다시 시도" 조회 = held[1])
    const { held } = await saveIntoHeldReload(user, "제목 A", V1_AT);
    act(() => held[0]!.fail("server"));
    await waitFor(() => expect(editorHas(RELOAD_FAILED)).toBe(true));

    // "다시 시도" 조회를 보류한 채 초안을 버리고 같은 카드에서 새 편집
    await user.click(editorButton("다시 시도"));
    await waitFor(() => expect(held).toHaveLength(2));
    await user.click(editorButton("내 수정 버리기"));
    const baseline = shownCardStamp().updatedAt!;
    await editFirstTitle(user, "제목 B");
    const { bodies } = recordBodies<PatchBody>("patch", PATCH_PATH);

    act(() => held[1]!.pass());
    await waitFor(() => expect(shownCardStamp().updatedAt).toBe(V1_AT));
    await flushApiRequest();

    expect(itemField(1, "제목")).toHaveValue("제목 B");
    expect(queryPinned()).toBeNull();
    expect(editorHas(PINNED_NOTICE)).toBe(false);
    expect(editorHas(RELOAD_FAILED)).toBe(false);
    expect(await nextSaveBaseline(user, bodies)).toBe(baseline);
  });

  it("편집 상태 유지: 다른 곳의 다시 만들기·확정 뒤에도 초안 편집기가 남고, 환자를 바꾸면 사라진다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    await editFirstTitle(user, "내 초안");

    regenerateElsewhere();
    const regenerated = latestCard();
    await waitFor(() => expect(shownCardStamp().id).toBe(regenerated.recommendation_id));
    expect(itemField(1, "제목")).toHaveValue("내 초안");

    confirmElsewhere();
    await waitFor(() =>
      expect(within(cardPanel()).getByText("추천 카드가 없습니다")).toBeInTheDocument(),
    );
    expect(itemField(1, "제목")).toHaveValue("내 초안");
    expect(editorButton("저장")).toBeEnabled();

    await user.click(patientLink("NS09"));
    await waitFor(() => expect(cardButton("추천 만들기")).toBeEnabled());
    expect(queryEditor()).toBeNull();
    expect(within(cardPanel()).queryByRole("textbox")).toBeNull();
  });

  it("늦은 과거 PATCH 응답(200)은 SSE로 읽은 '카드 없음'을 이전 카드로 되돌리지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");

    // 1. 저장: 기본 핸들러가 커밋(V2)하고 recommendation.updated를 발행한다. 200(본문 V2) 전달은 보류된다
    await editFirstTitle(user, "V2 제목");
    const hold = holdResponse("patch", PATCH_PATH);
    await user.click(editorButton("저장"));
    await hold.committed.promise;
    expect(latestCard().items[0]!.title).toBe("V2 제목");

    // 2. 다른 곳의 확정(V2 기준)과 SSE 재조회로 카드 없음
    confirmElsewhere();
    await waitFor(() =>
      expect(within(cardPanel()).getByText("추천 카드가 없습니다")).toBeInTheDocument(),
    );

    // 3. 이후 카드 GET을 보류한다
    const { held } = holdGet(CARD_GET_PATH);

    // 4. 과거 카드 V2가 담긴 200을 해제한다 → 편집을 끝내고 카드 재조회 GET이 보류된다
    hold.release();
    await waitFor(() => expect(held).toHaveLength(1));
    expect(held[0]!.path).toBe("/api/patients/NS10/recommendation");

    // 5. 후속 GET 미응답 시점: 카드 없음 그대로, V2 카드 제목은 보이지 않는다
    await flushApiRequest();
    expect(within(cardPanel()).getByText("추천 카드가 없습니다")).toBeInTheDocument();
    expect(within(cardPanel()).queryByText("V2 제목")).toBeNull();
    expect(shownCardStamp().id).toBeNull();
    expect(queryEditor()).toBeNull();

    // 6. GET을 풀면 최종 화면도 카드 없음
    act(() => held[0]!.pass());
    await flushApiRequest();
    await waitFor(() =>
      expect(within(cardPanel()).getByText("추천 카드가 없습니다")).toBeInTheDocument(),
    );
    expect(within(cardPanel()).queryByText("V2 제목")).toBeNull();
    expect(held).toHaveLength(1);
  });
});
