// 화면 ③ 추천 카드 표시와 다시 만들기 테스트(스펙 3.6 '표시'·'다시 만들기'·'오류', 3.4 규칙 4).
// - 카드 표시는 조회 응답에서만 온다. 다시 만들기 201은 카드 재조회(`refetch()`)만 부르고 응답 카드로 화면을 바꾸지 않는다.
// - 재조회가 쓰기 응답 때문임을 보이려고, 필요한 테스트는 첫 `open` 재조회를 끝낸 뒤 SSE를 끊고(`mock.disconnect()`, 커밋이 이벤트를 내는 성공 경로만)
//   요청 수·순서를 단언한다.
// - 카드 A·B는 같은 Fake 내용이라 항목으로는 구분되지 않는다. 카드 요소의 `data-recommendation-id`와
//   마지막 수정 시각 `<time dateTime>`(서버 문자열 그대로)으로 구분한다.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";

import type { PrescriptionType, Recommendation, RecommendationItem } from "../../api/patients";
import { eventBus } from "../../mocks/eventBus";
import { regenerateRecommendation, updateCard } from "../../mocks/clinical";
import { NS10_CARD_ID } from "../../mocks/clinicalFixtures";
import { currentRecommendation } from "../../mocks/clinicalQueries";
import { errorHandlers } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { doctorEvents, publishSystem, region, renderDoctor } from "../../test/doctorScreen";
import { holdGet, holdPost, holdResponse, recordApiRequests } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";

const REGENERATE_PATH = "/api/patients/:id/recommendation/regenerate";
const POST_REGENERATE = "POST /api/patients/NS10/recommendation/regenerate";
const GET_CARD = "GET /api/patients/NS10/recommendation";
const SHEET_MESSAGE = "현재 카드는 이전 카드로 바뀌고 새 카드를 만듭니다";

const TYPE_NAMES: readonly [PrescriptionType, string][] = [
  ["food_fortification", "식사 강화"],
  ["ons", "경구영양보충"],
  ["texture_modification", "식형태 조정"],
  ["snack_addition", "간식 추가"],
  ["dietitian_referral", "영양사 의뢰"],
  ["monitoring_review", "모니터링·재평가"],
  ["other", "기타"],
];

function item(overrides: Partial<RecommendationItem> & Pick<RecommendationItem, "item_id">) {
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
function card(overrides: Partial<Recommendation> = {}): Recommendation {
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

const cardPanel = () => region("추천 카드");

/** 카드 항목 행(목록 "추천 항목"의 항목) */
function itemRows(): HTMLElement[] {
  return within(within(cardPanel()).getByRole("list", { name: "추천 항목" })).getAllByRole(
    "listitem",
  );
}

/** 카드 패널이 보이는 카드 요소. 카드가 없으면 `null` */
function shownCard(): HTMLElement | null {
  return cardPanel().querySelector<HTMLElement>("[data-recommendation-id]");
}

/** 보이는 카드의 ID와 마지막 수정 시각(서버 문자열) */
function shownCardStamp(): { id: string | null; updatedAt: string | null } {
  const shown = shownCard();
  return {
    id: shown?.getAttribute("data-recommendation-id") ?? null,
    updatedAt: shown?.querySelector("time")?.getAttribute("datetime") ?? null,
  };
}

function latestCard(): Recommendation {
  const latest = currentRecommendation(mockState.get(), "NS10");
  if (latest === null) throw new Error("NS10 카드가 없다");
  return latest;
}

function count(requests: readonly string[], entry: string): number {
  return requests.filter((r) => r === entry).length;
}

/** 카드 패널의 버튼 */
const cardButton = (name: string) => within(cardPanel()).getByRole("button", { name });

/** 모의 상태의 NS10 카드를 `recommendations`로 두고 NS10 화면을 연다 */
async function renderWithCards(recommendations: Recommendation[]) {
  mockState.reset({ clinical: { recommendations } });
  return renderDoctor("/doctor/NS10", "NS10");
}

/** 카드 버튼 `label`을 누르고 확인 시트의 확인 버튼을 누른다 */
async function confirmAction(user: UserEvent, label: string): Promise<void> {
  await user.click(cardButton(label));
  const sheet = screen.getByRole("dialog");
  await user.click(within(sheet).getByRole("button", { name: label }));
}

describe("화면 ③ 추천 카드 표시", () => {
  it("카드가 없으면 '추천 카드가 없습니다'와 '추천 만들기'를 보인다", async () => {
    await renderWithCards([]);

    expect(within(cardPanel()).getByText("추천 카드가 없습니다")).toBeInTheDocument();
    expect(cardButton("추천 만들기")).toBeEnabled();
    expect(within(cardPanel()).queryByRole("button", { name: "다시 만들기" })).toBeNull();
    expect(shownCard()).toBeNull();
  });

  it("failed 카드는 '추천 생성에 실패했습니다'와 '다시 만들기'만 보인다", async () => {
    await renderWithCards([card({ status: "failed" })]);

    expect(within(cardPanel()).getByText("추천 생성에 실패했습니다")).toBeInTheDocument();
    expect(cardButton("다시 만들기")).toBeEnabled();
    expect(within(cardPanel()).queryByRole("button", { name: "추천 만들기" })).toBeNull();
    expect(within(cardPanel()).queryByRole("list", { name: "추천 항목" })).toBeNull();
  });

  it("active 카드는 항목(유형·제목·내용·기간·재평가일·추가 주체·근거)·주의 문구·마지막 수정 주체·시각을 보인다", async () => {
    const shown = card({
      items: [
        item({
          item_id: "fortify",
          type: "food_fortification",
          title: "식사 강화 7일",
          detail: "주식·반찬에 에너지·단백질을 더한다.",
          duration_days: 7,
          review_date: "2026-12-04",
          added_by: "agent",
          evidence: [{ doc_id: "espen_geriatrics", section: "R20" }],
        }),
        item({ item_id: "d_doctor01", type: "ons", title: "의사 항목", added_by: "doctor" }),
      ],
      cautions: ["미기록 끼니 2개가 있어 섭취 추이가 실제와 다를 수 있습니다."],
      last_modified_by: "chat",
      updated_at: "2026-11-27T10:05:30.000000",
    });
    await renderWithCards([shown]);

    const [first, second] = itemRows();
    expect(first).toHaveTextContent("식사 강화");
    expect(first).toHaveTextContent("식사 강화 7일");
    expect(first).toHaveTextContent("주식·반찬에 에너지·단백질을 더한다.");
    expect(first).toHaveTextContent("기간 7일");
    expect(first).toHaveTextContent("재평가일 2026-12-04");
    expect(within(first!).getByText("AI 제안")).toBeInTheDocument();
    expect(first).toHaveTextContent("espen_geriatrics · R20");
    expect(within(second!).getByText("의사")).toBeInTheDocument();
    expect(second).toHaveTextContent("경구영양보충");
    expect(
      within(within(cardPanel()).getByRole("list", { name: "주의 문구" })).getByText(
        shown.cautions[0]!,
      ),
    ).toBeInTheDocument();
    expect(within(cardPanel()).getByText(/마지막 수정/)).toHaveTextContent(
      "마지막 수정 대화 · 2026-11-27 10:05",
    );
    expect(shownCardStamp()).toEqual({
      id: "rec_test_NS10",
      updatedAt: "2026-11-27T10:05:30.000000",
    });
    expect(cardButton("다시 만들기")).toBeEnabled();
    // "수정"·"확정"은 다음 단계에서 붙인다
    expect(within(cardPanel()).queryByRole("button", { name: "수정" })).toBeNull();
    expect(within(cardPanel()).queryByRole("button", { name: "확정" })).toBeNull();
  });

  it("항목 유형 7종을 한국어 이름으로, 추가 주체를 'AI 제안'·'의사' 배지로 보인다", async () => {
    const items = TYPE_NAMES.map(([type], i) =>
      item({ item_id: `t${i}`, type, added_by: i % 2 === 0 ? "agent" : "doctor" }),
    );
    await renderWithCards([card({ items })]);

    const rows = itemRows();
    expect(rows).toHaveLength(7);
    TYPE_NAMES.forEach(([, name], i) => {
      expect(within(rows[i]!).getByText(name)).toBeInTheDocument();
      expect(within(rows[i]!).getByText(i % 2 === 0 ? "AI 제안" : "의사")).toBeInTheDocument();
    });
  });

  it("마지막 수정 주체 3종(agent·doctor·chat)을 'AI 제안'·'의사'·'대화'로 보인다", async () => {
    await renderWithCards([card({ last_modified_by: "agent" })]);
    expect(within(cardPanel()).getByText(/마지막 수정/)).toHaveTextContent("마지막 수정 AI 제안");

    for (const [actor, label] of [
      ["doctor", "의사"],
      ["chat", "대화"],
    ] as const) {
      mockState.reset({ clinical: { recommendations: [card({ last_modified_by: actor })] } });
      publishSystem(doctorEvents.recUpdated("NS10"));
      await waitFor(() =>
        expect(within(cardPanel()).getByText(/마지막 수정/)).toHaveTextContent(
          `마지막 수정 ${label}`,
        ),
      );
    }
  });
});

describe("화면 ③ 추천 카드 다시 만들기", () => {
  it("다시 만들기는 확인 시트를 거쳐 POST 1건을 보내고, 201 뒤 카드 재조회로 새 카드를 보인다", async () => {
    const user = userEvent.setup();
    const { requests, mock } = await renderDoctor("/doctor/NS10", "NS10");
    expect(shownCardStamp().id).toBe(NS10_CARD_ID);
    // SSE를 끊어 재조회가 201 응답 처리에서만 나가게 한다
    mock.disconnect();
    const before = count(requests, GET_CARD);

    await user.click(cardButton("다시 만들기"));
    const sheet = screen.getByRole("dialog");
    expect(sheet).toHaveTextContent(SHEET_MESSAGE);
    expect(count(requests, POST_REGENERATE)).toBe(0);
    await user.click(within(sheet).getByRole("button", { name: "다시 만들기" }));

    await waitFor(() =>
      expect(shownCardStamp()).toEqual({
        id: latestCard().recommendation_id,
        updatedAt: latestCard().updated_at,
      }),
    );
    expect(shownCardStamp().id).not.toBe(NS10_CARD_ID);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(count(requests, POST_REGENERATE)).toBe(1);
    expect(count(requests, GET_CARD)).toBe(before + 1);
    expect(requests.lastIndexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(POST_REGENERATE));
    // 시트가 닫히면 포커스는 시트를 연 버튼으로 돌아간다
    expect(cardButton("다시 만들기")).toHaveFocus();
  });

  it("카드가 없을 때 '추천 만들기'를 확인하면 새 active 카드를 다시 읽어 보인다", async () => {
    const user = userEvent.setup();
    const { requests, mock } = await renderWithCards([]);
    mock.disconnect();

    await confirmAction(user, "추천 만들기");

    await waitFor(() => expect(shownCardStamp().id).toBe(latestCard().recommendation_id));
    expect(within(cardPanel()).getByText("식사 강화 7일")).toBeInTheDocument();
    expect(within(cardPanel()).queryByText("추천 카드가 없습니다")).toBeNull();
    expect(requests.lastIndexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(POST_REGENERATE));
  });

  it("확인 시트에서 취소하면 요청을 보내지 않는다", async () => {
    const user = userEvent.setup();
    const { requests } = await renderDoctor("/doctor/NS10", "NS10");

    await user.click(cardButton("다시 만들기"));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "취소" }));
    await flushApiRequest();

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(count(requests, POST_REGENERATE)).toBe(0);
    expect(shownCardStamp().id).toBe(NS10_CARD_ID);
  });

  it("요청이 끝나기 전에는 다시 누를 수 없다: 보류 중 두 번째 클릭에도 요청은 1건이다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    const { gate, arrived } = holdPost(REGENERATE_PATH);
    // 도착 시점에 기록하려고 보류 핸들러 위에 얹는다
    const { requests } = recordApiRequests();

    await confirmAction(user, "다시 만들기");
    await arrived.promise;

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("button", { name: "다시 만들기" })).toBeDisabled();
    expect(cardButton("다시 만들기")).toBeDisabled();
    await user.click(within(sheet).getByRole("button", { name: "다시 만들기" }));
    await user.click(cardButton("다시 만들기"));
    await flushApiRequest();
    expect(count(requests, POST_REGENERATE)).toBe(1);

    gate.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cardButton("다시 만들기")).toBeEnabled();
    expect(count(requests, POST_REGENERATE)).toBe(1);
  });

  it("다시 만들기 201 failed: 201 뒤 카드 GET으로 실패 카드를 보이고 오류 안내는 없다", async () => {
    const user = userEvent.setup();
    mockState.reset({ clinical: { failGeneration: ["NS10"] } });
    const { mock } = await renderDoctor("/doctor/NS10", "NS10");
    expect(within(cardPanel()).getByText("식사 강화 7일")).toBeInTheDocument();
    expect(shownCardStamp().id).toBe(NS10_CARD_ID);
    mock.disconnect();
    const { requests } = recordApiRequests();

    await confirmAction(user, "다시 만들기");

    await waitFor(() => expect(count(requests, POST_REGENERATE)).toBe(1));
    expect(latestCard().status).toBe("failed");
    // 3. 201 뒤 화면이 보낸 카드 GET이 기록에 있고, 그 결과로 실패 카드를 보인다
    await waitFor(() =>
      expect(requests.indexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(POST_REGENERATE)),
    );
    expect(await within(cardPanel()).findByText("추천 생성에 실패했습니다")).toBeInTheDocument();
    expect(cardButton("다시 만들기")).toBeEnabled();
    expect(within(cardPanel()).queryByText("식사 강화 7일")).toBeNull();
    // 4. 201은 성공 경로라 오류 안내가 없다
    expect(within(cardPanel()).queryByText(/서버에 연결할 수 없습니다/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["not_found", "환자 또는 카드를 찾을 수 없습니다."],
    ["network", "서버에 연결할 수 없습니다. 다시 시도하세요."],
    ["server", "서버에 연결할 수 없습니다. 다시 시도하세요."],
  ] as const)(
    "다시 만들기 %s 실패는 '%s'를 보이고 카드를 다시 읽으며 자동 재전송은 없다",
    async (kind, message) => {
      const user = userEvent.setup();
      await renderDoctor("/doctor/NS10", "NS10");
      server.use(errorHandlers.regenerate(kind));
      const { requests } = recordApiRequests();

      await confirmAction(user, "다시 만들기");

      expect(await within(cardPanel()).findByRole("alert")).toHaveTextContent(message);
      await waitFor(() => expect(count(requests, GET_CARD)).toBe(1));
      expect(requests.indexOf(GET_CARD)).toBeGreaterThan(requests.indexOf(POST_REGENERATE));
      await flushApiRequest();
      expect(count(requests, POST_REGENERATE)).toBe(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(shownCardStamp().id).toBe(NS10_CARD_ID);
      expect(cardButton("다시 만들기")).toBeEnabled();
    },
  );

  it("늦은 과거 다시 만들기 응답(201)은 SSE로 읽은 최신 카드를 되돌리지 않는다", async () => {
    const user = userEvent.setup();
    await renderDoctor("/doctor/NS10", "NS10");
    expect(shownCardStamp().id).toBe(NS10_CARD_ID);

    // 1. 첫 쓰기: 기본 핸들러가 카드 A를 커밋하고 이벤트를 발행한다. 201(본문 카드 A) 전달은 보류된다
    const hold = holdResponse("post", REGENERATE_PATH);
    await confirmAction(user, "다시 만들기");
    await hold.committed.promise;
    const cardA = latestCard();
    expect(cardA.recommendation_id).not.toBe(NS10_CARD_ID);

    // 2. SSE 재조회로 카드 A, 다른 곳의 다시 만들기와 SSE 재조회로 카드 B
    await waitFor(() => expect(shownCardStamp().id).toBe(cardA.recommendation_id));
    act(() => {
      const outcome = regenerateRecommendation(mockState.get(), "NS10");
      if (!outcome.ok) throw new Error("다른 곳의 다시 만들기가 실패했다");
      mockState.update(() => outcome.state);
      eventBus.publishSystem(doctorEvents.recCreated("NS10"));
    });
    const cardB = latestCard();
    expect(cardB.recommendation_id).not.toBe(cardA.recommendation_id);
    expect(cardB.updated_at).not.toBe(cardA.updated_at);
    await waitFor(() =>
      expect(shownCardStamp()).toEqual({
        id: cardB.recommendation_id,
        updatedAt: cardB.updated_at,
      }),
    );

    // 3. 이후 카드 GET을 보류한다
    const { held } = holdGet("/api/patients/:id/recommendation");

    // 4. 과거 카드 A가 담긴 201을 해제한다. 화면은 카드 재조회를 보내고 그 GET이 보류된다
    hold.release();
    await waitFor(() => expect(held).toHaveLength(1));
    expect(held[0]!.path).toBe("/api/patients/NS10/recommendation");

    // 5. 후속 GET이 응답하지 않은 시점: 카드 B 그대로, 카드 A는 보이지 않는다
    await flushApiRequest();
    expect(shownCardStamp()).toEqual({ id: cardB.recommendation_id, updatedAt: cardB.updated_at });
    expect(
      cardPanel().querySelector(`[data-recommendation-id="${cardA.recommendation_id}"]`),
    ).toBeNull();

    // 6. GET을 풀면 최종 화면도 카드 B이고 모의 상태의 최신 active 카드와 같다.
    //    보류한 GET의 응답이 실제로 반영됐는지 드러나도록, 풀기 전에 카드 B의 updated_at만 모의 상태에서 바꿔 둔다(이벤트 없음)
    const refreshedAt = "2026-11-27T23:59:59.000000";
    mockState.update((state) => updateCard(state, { ...latestCard(), updated_at: refreshedAt }));
    act(() => held[0]!.pass());
    await waitFor(() =>
      expect(shownCardStamp()).toEqual({ id: cardB.recommendation_id, updatedAt: refreshedAt }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(latestCard().status).toBe("active");
    expect(shownCardStamp().id).toBe(latestCard().recommendation_id);
    expect(held).toHaveLength(1);
  });
});
