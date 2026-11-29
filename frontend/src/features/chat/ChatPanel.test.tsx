// 대화 패널 화면 테스트(대화 스펙 3.5 접근성, 3.4 스레드 고르기, 3.6 조회 실패, 3.7 복구 상한).
// 대화 패널(`ChatPanel`)을 모의 API로 그린다. 말풍선·도구 줄 표시 규칙은 MessageList.test.tsx가 본다.
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import type { Thread } from "../../api/threads";
import { errorResponse } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { userMessage } from "../../test/chat";
import {
  A,
  A_RECORD,
  advance,
  B,
  B_RECORD,
  countOf,
  failNextQuestion,
  failWith,
  gated,
  installPollingTimers,
  MESSAGES_A,
  openThreadA,
  PASS,
  PATIENT,
  questionInput,
  queueMessages,
  renderPanelScreen,
  seedThreads,
  statusRegion,
  until,
  type MessagesStep,
} from "../../test/chatPanel";
import { deferred } from "../../test/deferred";
import { recordRequests } from "../../test/heldRequests";
import { RESOURCE_MESSAGES } from "../shared/ResourcePanel";
import { CHAT_BLOCK, CHAT_NOTICES, CHAT_STATUS } from "./messages";

const GLOBAL_CSS = readFileSync(join(import.meta.dirname, "../../styles/global.css"), "utf8");

function picker(): HTMLElement {
  return screen.getByRole("combobox", { name: "대화 목록" });
}

function optionLabels(): (string | null)[] {
  return within(picker())
    .getAllByRole("option")
    .map((option) => option.textContent);
}

describe("접근성", () => {
  it("메시지 목록은 role=log·aria-live=off이고, 보이지 않는 상태 영역이 상태 문구를 알린다", async () => {
    const user = userEvent.setup();
    await openThreadA();

    const log = screen.getByRole("log");
    expect(log).toHaveAttribute("aria-live", "off");
    expect(statusRegion()).toHaveClass("visually-hidden");
    expect(GLOBAL_CSS).toMatch(/\.visually-hidden\s*\{[^}]*clip-path:\s*inset\(50%\)/);
    expect(statusRegion()).toBeEmptyDOMElement();

    await user.type(questionInput(), "섭취 요약 알려 줘{Enter}");

    await waitFor(() => expect(statusRegion().textContent).toBe(CHAT_STATUS.answered));
    expect(within(log).getByText("섭취 요약 알려 줘")).toBeInTheDocument();
    expect(within(log).getByText(/^\[모의 응답\]/)).toBeInTheDocument();
  });

  it("오류 안내는 알림 영역 밖에 두고, 상태 영역은 4개 문구만 알린다", async () => {
    const user = userEvent.setup();
    await openThreadA();
    failNextQuestion(() => errorResponse("invalid"));

    await user.type(questionInput(), "질문{Enter}");

    const notice = await screen.findByText(CHAT_NOTICES.invalid);
    const live = '[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])';
    expect(notice.closest(live)).toBeNull();
    // 422로 턴을 뺐으므로 알릴 상태가 없다
    expect(statusRegion().textContent).toBe("");
  });
});

describe("스레드 고르기", () => {
  it("응답 순서 그대로 나열하고, 제목이 null이면 '새 대화'와 created_at 날짜·시각을 보인다", async () => {
    // 응답 순서는 날짜 오름·내림차순과도, 이름 순서와도 다르다
    const thread = (id: string, title: string | null, createdAt: string): Thread => ({
      thread_id: id,
      patient_id: PATIENT,
      title,
      created_at: createdAt,
    });
    seedThreads([{ id: A, messages: A_RECORD }]);
    server.use(
      http.get(`/api/patients/${PATIENT}/threads`, () =>
        HttpResponse.json([
          thread(A, null, "2026-11-22T14:30:05.000000"),
          thread("thr_c", "하 질문", "2026-11-20T09:15:00.000000"),
          thread(B, "가 질문", "2026-11-21T08:05:59.000000"),
        ]),
      ),
    );
    renderPanelScreen();

    await screen.findByText("a1");
    expect(optionLabels()).toEqual([
      "새 대화 · 2026-11-22 14:30",
      "하 질문 · 2026-11-20 09:15",
      "가 질문 · 2026-11-21 08:05",
    ]);
    expect(picker()).toHaveValue(A);
  });

  it("목록에서 다른 스레드를 고르면 그 기록을 보인다", async () => {
    seedThreads([
      { id: A, messages: A_RECORD },
      { id: B, title: "섭취 질문", messages: B_RECORD },
    ]);
    const user = userEvent.setup();
    renderPanelScreen();
    await screen.findByText("a1");

    await user.selectOptions(picker(), B);

    expect(await screen.findByText("b2")).toBeInTheDocument();
    expect(screen.queryByText("a1")).not.toBeInTheDocument();
  });

  it("'새 대화'는 새 스레드를 만들어 고르고 빈 기록을 보인다", async () => {
    const user = userEvent.setup();
    await openThreadA();

    await user.click(screen.getByRole("button", { name: "새 대화" }));

    await waitFor(() => expect(optionLabels()).toHaveLength(2));
    expect(screen.queryByText("a1")).not.toBeInTheDocument();
    const created = mockState.get().chat.threads.find((t) => t.thread_id !== A)!;
    expect(picker()).toHaveValue(created.thread_id);
  });

  it("스레드가 없으면 목록 없이 빈 대화이고 '새 대화' 버튼만 있다", async () => {
    renderPanelScreen();

    expect(await screen.findByRole("button", { name: "새 대화" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "대화 목록" })).not.toBeInTheDocument();
    expect(screen.getByRole("log")).toBeInTheDocument();
  });

  it("목록 조회가 실패하면 '불러오지 못했습니다'와 '다시 시도'를 보인다", async () => {
    server.use(
      http.get("/api/patients/:id/threads", () => errorResponse("server"), { once: true }),
    );
    renderPanelScreen();

    fireEvent.click(await screen.findByRole("button", { name: "다시 시도" }));

    expect(await screen.findByRole("button", { name: "새 대화" })).toBeInTheDocument();
  });

  it("목록 404는 패널 안내 하나만 보인다", async () => {
    server.use(http.get("/api/patients/:id/threads", () => errorResponse("not_found")));
    renderPanelScreen();

    expect(await screen.findByText(CHAT_NOTICES.patientNotFound)).toBeInTheDocument();
    expect(screen.queryByText(RESOURCE_MESSAGES.notFound)).not.toBeInTheDocument();
  });
});

describe("기록 조회", () => {
  it("기록을 읽는 동안 '불러오는 중'이고, 실패하면 '다시 시도'로 다시 읽는다", async () => {
    seedThreads([{ id: A, messages: A_RECORD }]);
    const gate = deferred<MessagesStep>();
    queueMessages(A, [gated(gate), PASS]);
    renderPanelScreen();

    // 목록을 읽은 뒤(고르기가 보임) 기록 쪽의 불러오는 중 안내다
    await screen.findByRole("combobox", { name: "대화 목록" });
    expect(screen.getByText(RESOURCE_MESSAGES.loading)).toBeInTheDocument();
    gate.resolve(failWith("server"));
    fireEvent.click(await screen.findByRole("button", { name: "다시 시도" }));

    expect(await screen.findByText("a1")).toBeInTheDocument();
  });
});

describe("복구 상한", () => {
  it("상한 뒤 '응답 상태를 확인하지 못했습니다 · 다시 확인'을 한 번 보이고, 버튼은 처음부터 다시 확인한다", async () => {
    installPollingTimers();
    seedThreads([{ id: A, messages: [userMessage("q1")], running: true }]);
    const { requests } = recordRequests();
    renderPanelScreen();
    await until(() => screen.queryByText(CHAT_BLOCK.busy) !== null);

    await advance(150_000);
    await until(() => screen.queryByRole("button", { name: "다시 확인" }) !== null);
    // getByText는 둘 이상이면 실패한다: 막기 안내로 같은 문구를 겹쳐 보이지 않는다
    expect(screen.getByText(CHAT_BLOCK.timedOut)).toBeInTheDocument();
    expect(screen.queryByText(CHAT_BLOCK.busy)).not.toBeInTheDocument();
    mockState.update((s) => ({
      ...s,
      chat: { ...s.chat, running: [], messages: { ...s.chat.messages, [A]: A_RECORD } },
    }));
    const before = countOf(requests, MESSAGES_A);

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
    });

    await until(() => screen.queryByText("a1") !== null);
    expect(countOf(requests, MESSAGES_A)).toBeGreaterThan(before);
    expect(screen.queryByRole("button", { name: "다시 확인" })).not.toBeInTheDocument();
  });
});
