// 화면 ③ 직접 처방 테스트(`docs/specs/frontend-doctor-status.md` '직접 처방'). 환자는 카드와 처방 이력이 없는 NS03이다.
// - 201은 SSE와 관계없이 처방 이력·섭취 추이를 직접 다시 읽는다. 성공 테스트는 SSE를 끊고 확인한다.
// - 응답 유실(연결 오류)이면 처방 자원을 다시 읽어 보낼 때 잡은 제출 묶음과 대조한다. 확인 결과는 그 요청을 보낸
//   묶음이 아직 현재 묶음일 때만 반영한다. 원인을 가르려고 SSE 이벤트가 끼면 안 되는 테스트는 SSE를 끊는다(`renderDirect`).
// - 이력 GET 보류는 `holdGet(DIRECT_PATH)`를 쓴다. 보류한 요청은 `pass()`(그 시점 모의 상태)·`respond(body)`·`fail(kind)`로 끝낸다.
// 응답 분류(4xx·5xx)·안내·포커스 테스트는 `DirectPrescription.errors.test.tsx`, 상한 판정은 `directPrescriptionState.test.ts`에 있다.
import { fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { after, dialog, sheetButton } from "../../test/confirmItems";
import { deferred } from "../../test/deferred";
import {
  CHECKING,
  commitElsewhere,
  confirmButton,
  confirmDraft,
  DIRECT_PATH,
  DIRECT_POST,
  directButton,
  directCount,
  directEditor,
  directField,
  GET_HISTORY,
  GET_TREND,
  losePrescriptionResponse,
  queryDirectButton,
  queryDirectEditor,
  reachChecking,
  reachUnconfirmed,
  RECHECK,
  renderDirect,
  REWRITE,
  REWRITE_WARNING,
  SAVED,
  shows,
  submitDirect,
  TITLE,
  UNCONFIRMED,
  waitHistoryShows,
  waitUnconfirmed,
  writeDraft,
  type DirectBody,
} from "../../test/directPrescription";
import { region } from "../../test/doctorScreen";
import { holdGet, type HeldRequest } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import { count } from "../../test/recommendationCard";
import { RESOURCE_MESSAGES } from "../shared/ResourcePanel";

type User = ReturnType<typeof userEvent.setup>;

/** 결과 미확인 상태에서 확정·재제출이 막혀 있고 두 선택지가 보이는지 단언한다 */
function expectResubmitBlocked() {
  expect(confirmButton()).toBeDisabled();
  expect(directField(1, "제목")).toHaveAttribute("readonly");
  expect(directButton(REWRITE)).toBeEnabled();
}

/** "새 처방으로 다시 작성"을 고르고 경고를 확인한다 */
async function chooseRewrite(user: User) {
  await user.click(directButton(REWRITE));
  expect(dialog()).toHaveTextContent(REWRITE_WARNING);
  await user.click(sheetButton(REWRITE));
}

/** 새 초안 편집기가 열려 있고 저장 확인·결과 미확인 안내가 없으며 확정이 열려 있는지 단언한다 */
function expectFreshDraft() {
  expect(directEditor()).toBeInTheDocument();
  expect(directField(1, "제목")).toHaveValue(TITLE);
  expect(shows(SAVED)).toBe(false);
  expect(shows(UNCONFIRMED)).toBe(false);
  expect(confirmButton()).toBeEnabled();
}

/** 새 초안을 정상 제출해 본문을 받고, 앞 묶음과 항목 ID가 모두 다르고 제목은 같은지 단언한다 */
async function expectNewIdsOnSubmit(user: User, bodies: readonly DirectBody[]) {
  await confirmDraft(user);
  await waitFor(() => expect(bodies).toHaveLength(2));
  const [first, second] = bodies;
  const firstIds = first!.items.map((i) => i.item_id);
  expect(second!.items.map((i) => i.title)).toEqual(first!.items.map((i) => i.title));
  for (const next of second!.items) expect(firstIds).not.toContain(next.item_id);
}

describe("화면 ③ 직접 처방", () => {
  it("성공(SSE 없이): 201 뒤 편집기를 닫고 처방 이력·섭취 추이를 직접 다시 읽는다", async () => {
    const user = userEvent.setup();
    // 1. 첫 연결 뒤 초기 조회 완료 2. SSE를 끊는다. 이후 재연결하지 않는다
    const { requests } = await renderDirect({ sse: false });
    // 3. 직접 처방을 작성해 확정한다. 모의 핸들러의 prescription.confirmed는 끊긴 연결로 전달되지 않는다
    await submitDirect(user);

    // 4-(1) 편집기가 닫힌다
    await waitFor(() => expect(queryDirectEditor()).toBeNull());
    // 4-(3) 처방 이력에 새 처방
    await waitHistoryShows();
    expect(within(region("처방 이력")).getByText("직접 작성")).toBeInTheDocument();
    // 4-(2) POST 뒤 처방 이력·추이 GET이 각각 1건 이상
    expect(requests).toContain(DIRECT_POST);
    const later = after(requests, DIRECT_POST);
    expect(later).toContain(GET_HISTORY);
    expect(later).toContain(GET_TREND);
    expect(directCount()).toBe(1);
  });

  it("항목 101개는 상한 안내를 보이고 확정을 막는다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: true });
    await writeDraft(user);
    const add = within(directEditor()).getByRole("button", { name: "항목 추가" });
    const confirm = confirmButton();

    for (let i = 0; i < 100; i += 1) fireEvent.click(add);

    expect(within(directEditor()).getAllByRole("group")).toHaveLength(101);
    expect(confirm).toBeDisabled();
    expect(within(directEditor()).getByText("한 번에 100개까지 확정할 수 있습니다")).toBeVisible();
  });

  it("칸 오류 있는 초안은 시트를 열지 않고 칸 오류를 보인다", async () => {
    const user = userEvent.setup();
    const { requests } = await renderDirect({ sse: true });
    await user.click(directButton("직접 처방"));

    await user.click(confirmButton());

    expect(dialog()).toBeNull();
    expect(directField(1, "제목")).toHaveAttribute("aria-invalid", "true");
    expect(requests).not.toContain(DIRECT_POST);
  });

  it("(가) 커밋 뒤 응답 유실: 이력 일치로 저장 확인, 모의 상태 처방 1건", async () => {
    const user = userEvent.setup();
    // 저장 확인이 SSE 재조회가 아니라 확인 조회 때문임을 보이려고 끊는다
    const { requests } = await renderDirect({ sse: false });
    losePrescriptionResponse({ commit: true });
    // 응답 유실 핸들러가 POST에 응답하므로 POST는 요청 기록에 없다. 제출 전 기록 길이 뒤만 본다
    const mark = requests.length;

    await submitDirect(user);

    await waitFor(() => expect(shows(SAVED)).toBe(true));
    expect(queryDirectEditor()).toBeNull();
    expect(requests.slice(mark)).toEqual([GET_HISTORY]);
    expect(directCount()).toBe(1);
  });

  it.each([
    { label: "불일치", end: (held: HeldRequest) => held.respond([]) },
    { label: "오류", end: (held: HeldRequest) => held.fail("server") },
  ])(
    "첫 자동 확인 중 선택지 숨김($label): 보류 중 두 선택지 없음, 해제 뒤 나타남",
    async ({ end }) => {
      const user = userEvent.setup();
      await renderDirect({ sse: false });
      // 1. POST를 연결 오류로 끝내기 전에 첫 자동 확인 GET을 보류한다
      const { held } = await reachChecking(user);

      // 2. 보류 중: 확인 중 안내, 두 선택지 없음, 확정 막힘
      expect(shows(CHECKING)).toBe(true);
      expect(queryDirectButton(REWRITE)).toBeNull();
      expect(queryDirectButton(RECHECK)).toBeNull();
      expect(confirmButton()).toBeDisabled();

      // 3·4. 불일치·오류로 풀면 결과 미확인과 두 선택지
      end(held[0]!);
      await waitUnconfirmed();
      expect(directButton(REWRITE)).toBeEnabled();
      expect(directButton(RECHECK)).toBeEnabled();
      expect(shows(CHECKING)).toBe(false);
    },
  );

  it("(나-SSE) 결과 미확인 뒤 이벤트 재조회로 저장 확인, 재제출 막힘, 처방 1건", async () => {
    const user = userEvent.setup();
    const { requests } = await renderDirect({ sse: true });
    const { bodies } = await reachUnconfirmed(user);
    expectResubmitBlocked();
    const checks = count(requests, GET_HISTORY);

    // 원래 처방을 다른 곳에서 커밋하고 prescription.confirmed를 발행한다. "다시 확인"은 누르지 않는다
    commitElsewhere(bodies[0]!, true);

    await waitFor(() => expect(shows(SAVED)).toBe(true));
    expect(queryDirectEditor()).toBeNull();
    expect(count(requests, GET_HISTORY)).toBe(checks + 1);
    expect(directCount()).toBe(1);
  });

  it("(나-다시 확인) 결과 미확인 뒤 '다시 확인'으로 저장 확인, 재제출 막힘, 처방 1건", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    const { bodies } = await reachUnconfirmed(user);
    expectResubmitBlocked();

    // 원래 처방을 커밋하되 이벤트는 발행하지 않는다
    commitElsewhere(bodies[0]!, false);
    expect(shows(SAVED)).toBe(false);
    await user.click(directButton(RECHECK));

    await waitFor(() => expect(shows(SAVED)).toBe(true));
    expect(queryDirectEditor()).toBeNull();
    expect(directCount()).toBe(1);
  });

  it("(다) 이력 조회 실패: 결과 미확인, 재제출 막힘", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    const { held } = await reachChecking(user);

    held[0]!.fail("server");

    await waitUnconfirmed();
    expectResubmitBlocked();
    expect(shows(SAVED)).toBe(false);
    expect(directCount()).toBe(0);
  });

  it("옛 이력으로 판정하지 않음: 실패 전에 보낸 조회의 이력은 판정에 쓰지 않는다", async () => {
    const user = userEvent.setup();
    // SSE를 붙여 둔다. 커밋 이벤트의 재조회(기준 번호 이전)가 실패 응답보다 먼저 일치하는 이력을 화면에 그린다
    await renderDirect({ sse: true });
    const gate = deferred<void>();
    const { committed } = losePrescriptionResponse({ commit: true, gate });
    await submitDirect(user);
    await committed.promise;
    await waitHistoryShows();

    // 실패 응답을 풀고 첫 자동 확인 GET을 보류한다
    const { held } = holdGet(DIRECT_PATH);
    gate.resolve();
    await waitFor(() => expect(held).toHaveLength(1));
    // 보류 중에는 판정하지 않는다. 판정 근거 검증은 아래 실패 뒤 단언
    expect(shows(CHECKING)).toBe(true);
    expect(shows(SAVED)).toBe(false);

    held[0]!.fail("server");

    await waitUnconfirmed();
    // 결과 미확인에 들어선 렌더의 이펙트(늦은 대조)까지 끝난 뒤 단언한다
    await flushApiRequest();
    expect(shows(UNCONFIRMED)).toBe(true);
    expect(shows(SAVED)).toBe(false);
    expect(directEditor()).toBeInTheDocument();
    expect(within(region("처방 이력")).getByText(new RegExp(TITLE))).toBeInTheDocument();
  });

  it("옛 이력으로 판정하지 않음(실패 전 GET 보류): 확인 GET 뒤에 풀어도 판정은 바뀌지 않는다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: true });
    // 실패 전에 시작될 이력 GET(커밋 이벤트의 재조회)부터 보류한다
    const { held } = holdGet(DIRECT_PATH);
    const gate = deferred<void>();
    const { committed } = losePrescriptionResponse({ commit: true, gate });
    await submitDirect(user);
    await committed.promise;
    await waitFor(() => expect(held).toHaveLength(1));

    // 실패 응답 → 첫 자동 확인 GET(두 번째 보류). 확인 GET을 불일치로 먼저 푼다
    gate.resolve();
    await waitFor(() => expect(held).toHaveLength(2));
    held[1]!.respond([]);
    await waitUnconfirmed();

    // 실패 전에 시작된 GET을 늦게 푼다(일치하는 처방 포함). 판정은 바뀌지 않는다
    held[0]!.pass();
    await flushApiRequest();
    expect(shows(UNCONFIRMED)).toBe(true);
    expect(shows(SAVED)).toBe(false);
    expect(directEditor()).toBeInTheDocument();
  });

  it.each([
    {
      label: "일치 응답",
      end: (held: HeldRequest) => held.pass(),
      // 보류했던 확인 결과(일치하는 처방 포함)가 처방 자원에는 반영된다
      applied: () => waitHistoryShows(),
    },
    {
      label: "실패 응답",
      end: (held: HeldRequest) => held.fail("server"),
      applied: () =>
        waitFor(() =>
          expect(
            within(region("처방 이력")).getByText(RESOURCE_MESSAGES.refreshFailed),
          ).toBeInTheDocument(),
        ),
    },
  ])("이전 묶음 확인 무효화($label): 새 초안은 그대로 남는다", async ({ end, applied }) => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    // 1. 결과 미확인 뒤 원래 처방을 커밋한다(이벤트 없음)
    const { bodies } = await reachUnconfirmed(user);
    commitElsewhere(bodies[0]!, false);
    // 2. "다시 확인"의 이력 GET을 보류한다
    const { held } = holdGet(DIRECT_PATH);
    await user.click(directButton(RECHECK));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(directButton(RECHECK)).toBeDisabled();
    // 3. 보류된 동안 새 초안으로 전환한다
    await chooseRewrite(user);
    expectFreshDraft();

    // 4. 보류한 GET을 푼다
    end(held[0]!);
    await applied();

    // 5. 새 초안 유지, 저장 확인·결과 미확인 안내 없음, 확정 열림. 새 초안의 항목 ID는 새 값
    expectFreshDraft();
    await expectNewIdsOnSubmit(user, bodies);
  });

  it("이전 묶음과 늦은 이벤트: 새 초안으로 바꾼 뒤 앞 묶음이 커밋되어도 새 초안은 닫히지 않는다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: true });
    const { bodies } = await reachUnconfirmed(user);
    await chooseRewrite(user);

    commitElsewhere(bodies[0]!, true);
    await waitHistoryShows();

    expectFreshDraft();
  });

  it("새 처방으로 다시 작성: 경고 확인 뒤 새 초안의 항목 ID는 모두 바뀌고 내용은 같다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    const { bodies } = await reachUnconfirmed(user);

    await chooseRewrite(user);

    expectFreshDraft();
    await expectNewIdsOnSubmit(user, bodies);
    await waitFor(() => expect(queryDirectEditor()).toBeNull());
  });
});
