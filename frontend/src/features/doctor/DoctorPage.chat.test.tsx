// 화면 ③ 대화 패널 연결 테스트(대화 스펙 G1·G4·D8, 계획 스펙 해석 메모 7).
// - 대화 영역은 `aside`(이름 "대화", 역할 complementary)이고 환자 확인 상태가 `available`일 때만 패널을 그린다.
// - 카드 반영은 `card_updated` → 추천 카드 `refetch` 경로로 확인한다. 시스템 SSE는 첫 `open` 뒤 버스 구독을
//   끊어(`mock.disconnect()`) 모의 핸들러가 내는 `recommendation.updated`가 화면에 닿지 않게 한다.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { eventBus } from "../../mocks/eventBus";
import { assistantMessage, userMessage } from "../../test/chat";
import { expectBefore, questionInput, seedThreads, sendButton } from "../../test/chatPanel";
import {
  DOCTOR_RESOURCES,
  patientLink,
  region,
  renderDoctor,
  resourceCounts,
  waitForDoctorReady,
} from "../../test/doctorScreen";
import { holdGet, recordApiRequests } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import { renderRoute } from "../../test/renderRoute";
import styles from "./DoctorPage.module.css";
import { PANEL_TITLES } from "./messages";

const RECOMMENDATION = DOCTOR_RESOURCES.indexOf("recommendation");

function chatArea(): HTMLElement {
  return screen.getByRole("complementary", { name: PANEL_TITLES.chat });
}

/**
 * 대화 요청(스레드 목록·생성·메시지). 환자 ID와 스레드 ID가 경로 가운데에 있어 `countOf`의 앞부분 비교로는
 * 고를 수 없으므로 경로에 `/threads`가 들어 있는지로 거른다.
 */
function threadRequests(requests: readonly string[]): string[] {
  return requests.filter((r) => r.includes("/threads"));
}

/** 화면 어디에도 대화 패널(메시지 목록·질문 입력칸)이 없고 대화 요청이 나가지 않았다 */
function expectNoChatPanel(requests: readonly string[]): void {
  expect(screen.queryByRole("log")).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "질문" })).not.toBeInTheDocument();
  expect(threadRequests(requests)).toEqual([]);
}

describe("화면 ③ 대화 패널 자리", () => {
  it("/doctor/NS10은 본문 뒤의 대화 영역(aside, 이름 '대화') 안에 메시지 목록(role=log)과 질문 입력칸을 보인다", async () => {
    const { container } = renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const area = chatArea();
    expect(area.tagName).toBe("ASIDE");
    expect(await within(area).findByRole("log")).toBeInTheDocument();
    expect(area).toContainElement(questionInput());
    // 레이아웃 안에서 본문(.main) 바로 뒤에 있어 좁은 화면에서 대시보드 아래로 쌓인다
    const main = container.querySelector<HTMLElement>(`.${styles.main}`)!;
    expect(main.nextElementSibling).toBe(area);
    expectBefore(main, area);
  });

  it("/doctor에서는 대화 영역이 없고 스레드 요청도 나가지 않는다", async () => {
    const { requests } = recordApiRequests();
    renderRoute("/doctor");
    await waitForDoctorReady();
    await flushApiRequest();

    expect(
      screen.queryByRole("complementary", { name: PANEL_TITLES.chat }),
    ).not.toBeInTheDocument();
    expectNoChatPanel(requests);
  });

  it("목록 조회 중(pending)에는 대화 패널을 그리지 않고 스레드 요청이 나가지 않는다", async () => {
    const { held } = holdGet("/api/patients");
    const { requests } = recordApiRequests();
    renderRoute("/doctor/NS10");
    await screen.findByRole("region", { name: "환자 목록" });
    // 환자 자원은 나가지만 목록 응답은 붙잡혀 있다
    await waitFor(() => expect(resourceCounts(requests, "NS10")).toEqual([1, 1, 1, 1, 1, 1]));
    expect(held).toHaveLength(1);
    await flushApiRequest();

    expectNoChatPanel(requests);
    held[0]!.pass();
    expect(await within(chatArea()).findByRole("log")).toBeInTheDocument();
  });

  it("목록에 없는 환자 ID(unknown)는 대화 패널을 그리지 않고 스레드 요청이 나가지 않는다", async () => {
    const { requests } = recordApiRequests();
    renderRoute("/doctor/NS99");
    await waitForDoctorReady();
    expect(await screen.findByText("환자를 찾을 수 없습니다")).toBeInTheDocument();
    await flushApiRequest();

    expectNoChatPanel(requests);
  });
});

describe("화면 ③ 대화 패널 카드 반영과 환자 전환", () => {
  it("수정 분기 질문 뒤 시스템 SSE 없이 추천 카드를 다시 읽어 대화가 추가한 항목과 마지막 수정 주체 '대화'를 보인다", async () => {
    const user = userEvent.setup();
    const { requests, mock } = await renderDoctor("/doctor/NS10", "NS10");
    // 첫 open 재조회 뒤 버스 구독을 끊는다: 모의 핸들러의 recommendation.updated는 화면에 닿지 않는다
    mock.disconnect();
    const published: string[] = [];
    const unsubscribe = eventBus.subscribeSystem((event) => published.push(event.name));
    onTestFinished(unsubscribe);
    const card = region("추천 카드");
    expect(within(card).queryByText("대화에서 추가한 재평가")).not.toBeInTheDocument();
    const before = resourceCounts(requests, "NS10")[RECOMMENDATION]!;

    await user.type(questionInput(), "카드에 추가해 줘");
    await user.click(sendButton());

    expect(await within(card).findByText("대화에서 추가한 재평가")).toBeInTheDocument();
    expect(within(card).getByText(/마지막 수정 대화/)).toBeInTheDocument();
    expect(await within(chatArea()).findByText(/\[모의 응답\]/)).toBeInTheDocument();
    // 카드는 대화 패널의 재조회로 바뀌었다: 버스에는 이벤트가 났지만 화면 연결은 끊겨 있었다
    expect(resourceCounts(requests, "NS10")[RECOMMENDATION]).toBeGreaterThanOrEqual(before + 1);
    expect(published).toContain("recommendation.updated");
  });

  it("환자를 바꾸면 이전 환자의 스레드·메시지가 같은 렌더에서 사라지고 패널을 다시 마운트한다", async () => {
    const user = userEvent.setup();
    seedThreads([
      {
        id: "thr_ns10",
        title: "NS10 상담",
        messages: [userMessage("NS10 질문"), assistantMessage("NS10 답변")],
      },
    ]);
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();
    const area = chatArea();
    expect(await within(area).findByText("NS10 답변")).toBeInTheDocument();
    expect(within(area).getByRole("option", { name: /NS10 상담/ })).toBeInTheDocument();
    const panelBefore = area.firstElementChild;
    const { held } = holdGet("/api/patients/NS03/threads");

    await user.click(patientLink("NS03"));

    expect(patientLink("NS03")).toHaveAttribute("aria-current", "page");
    const after = chatArea();
    expect(within(after).queryByText("NS10 답변")).not.toBeInTheDocument();
    expect(within(after).queryByText("NS10 질문")).not.toBeInTheDocument();
    expect(within(after).queryByRole("option", { name: /NS10 상담/ })).not.toBeInTheDocument();
    // 환자마다 다시 마운트한다(`key={patientId}`): 패널 뿌리 요소가 바뀐다
    expect(after.firstElementChild).not.toBeNull();
    expect(after.firstElementChild).not.toBe(panelBefore);

    await waitFor(() => expect(held).toHaveLength(1));
    held[0]!.pass();
    await waitForDoctorReady();
  });
});
