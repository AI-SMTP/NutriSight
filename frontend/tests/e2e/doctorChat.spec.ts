import { expect, test, type Locator, type Page } from "@playwright/test";

import { cardPanel, openPatientFromList, openWithFreshMock } from "./helpers";

// 화면 ③ 대화 패널 모의 E2E(대화 스펙 3.9 '모의 E2E').
// T7 모의 E2E와 같은 규칙: 모의 상태는 페이지 메모리에 있어 문서를 다시 불러오면 초기화되므로, 각 테스트는 처음 한 번만
// `openWithFreshMock`으로 들어가 `reset()`하고 이후 이동은 환자 목록 링크로만 한다.
// 모의 토큰 간격은 브라우저 기본값(20ms, `VITE_MOCK_CHAT_TOKEN_MS` 미설정)이다.

/** 모의 답변 앞 표시(`src/mocks/chat.ts`) */
const ANSWER_PREFIX = "[모의 응답]";
/** 시나리오 턴이 첫 토큰 뒤 멈출 때 남는 부분 답변(첫 어절) */
const PARTIAL_ANSWER = "[모의";
/** 요약 분기 답변의 앞부분 */
const SUMMARY_ANSWER = /^\[모의 응답\] 최근 7일 경고 수준은/;
const RECONNECTING = "연결이 끊겨 기록을 다시 읽는 중입니다";
const BUSY = "이전 질문에 답하는 중입니다";
const TIMEOUT_ERROR = "응답 시간이 초과되었습니다. 다시 질문해 주세요.";
const CHAT_FOLLOWUP_TITLE = "대화에서 추가한 재평가";
/** 보내기 버튼을 관찰할 때 입력칸에 넣는 유효한 후속 질문 */
const FOLLOW_UP = "다음 질문";

test.describe("PC 배치", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("카드 수정: 대화로 NS03 카드에 항목을 더하면 도구 줄·답변이 보이고 새로 고침 없이 카드가 바뀐다", async ({
    page,
  }) => {
    const chat = await openChat(page, "NS03");
    const panel = cardPanel(page);
    const items = await createCard(page);
    await expect(items).not.toContainText(CHAT_FOLLOWUP_TITLE);

    await ask(chat, "카드에 추가해 줘");

    const { log } = chatControls(chat);
    await expect(log.getByText(/^섭취 요약 조회 성공/)).toBeVisible();
    await expect(log.getByText(/^추천 카드 수정 성공.*추천 카드를 고쳤습니다$/)).toBeVisible();
    await expect(log.getByText(/^\[모의 응답\] 추천 카드 초안을 수정했습니다/)).toBeVisible();

    // 새로 고침 없이 카드에 새 항목이 나타나고 마지막 수정 주체가 "대화"다
    await expect(items).toContainText(CHAT_FOLLOWUP_TITLE);
    await expect(panel.getByText(/^마지막 수정 대화 · /)).toBeVisible();
  });

  test("스레드: 첫 질문 뒤 이름이 질문 앞부분으로 바뀌고, 새 대화 뒤 이전 스레드를 고르면 기록이 다시 보인다", async ({
    page,
  }) => {
    const chat = await openChat(page, "NS10");
    const { log } = chatControls(chat);

    // 40자를 넘는 질문: 스레드 이름은 앞 40자다(연속 공백은 한 칸)
    const head = "오늘 점심 섭취량이 어땠는지 알려 주세요 그리고 지난주와 비교하면";
    const question = `${head}   어떻게 달라졌는지도 함께 설명해 주세요`;
    const title = question.split(/\s+/).join(" ").slice(0, 40);
    await ask(chat, question);
    await expect(log.getByText(SUMMARY_ANSWER)).toBeVisible();

    const picker = chat.getByRole("combobox", { name: "대화 목록" });
    const firstThread = picker.getByRole("option", {
      name: new RegExp(`^${escapeRegExp(title)} · `),
    });
    await expect(firstThread).toHaveCount(1);
    await expect(firstThread).not.toContainText("함께 설명해 주세요");
    await expect(picker.getByRole("option")).toHaveCount(1);

    // "새 대화": 빈 대화가 열리고 목록에 제목 없는 스레드가 더해진다
    await chat.getByRole("button", { name: "새 대화", exact: true }).click();
    await expect(picker.getByRole("option")).toHaveCount(2);
    await expect(picker.getByRole("option", { name: /^새 대화 · / })).toHaveCount(1);
    await expect(log).toBeEmpty();

    // 목록에서 이전 스레드를 고르면 기록이 다시 보인다
    const firstLabel = await firstThread.textContent();
    if (!firstLabel) throw new Error("이전 스레드 이름을 읽을 수 없습니다");
    await picker.selectOption({ label: firstLabel });
    await expect(log.getByText(head)).toBeVisible();
    await expect(log.getByText(SUMMARY_ANSWER)).toBeVisible();
  });

  test("끊김 복구: 스트림이 끊기면 다시 읽는 중 동안 보내기가 막히고, 기록이 끝나면 답변이 기록으로 보이며 보내기가 열린다", async ({
    page,
  }) => {
    const chat = await openChat(page, "NS10");
    const { input, send, log } = chatControls(chat);

    // 끊긴 턴의 기록을 보류해 복구 중 상태를 기록 타이머와 경쟁하지 않고 본다
    await page.evaluate(() => window.__nutrisightMock?.chat.dropNextStream({ hold: true }));
    await ask(chat, "오늘 섭취 상태를 알려 주세요");

    await input.fill(FOLLOW_UP);
    await expect(input).toHaveValue(FOLLOW_UP);
    // 상태 영역은 화면에 보이지 않는(visually-hidden) 알림 영역이라 글자로 확인한다
    await expect(chat.getByRole("status").filter({ hasText: RECONNECTING })).toHaveText(
      RECONNECTING,
    );
    await expect(chat.getByText(BUSY, { exact: true })).toBeVisible();
    await expect(send).toBeDisabled();

    // 기록을 마치면 복구 폴링이 끝난 기록을 읽는다
    await page.evaluate(() => window.__nutrisightMock?.chat.releaseDroppedTurn());
    await expect(log.getByText(SUMMARY_ANSWER)).toBeVisible();
    await expect(log.getByText(PARTIAL_ANSWER, { exact: true })).toHaveCount(0);
    await expect(chat.getByText(BUSY, { exact: true })).toBeHidden();
    await expect(input).toHaveValue(FOLLOW_UP);
    await expect(send).toBeEnabled();
  });

  test("오류 뒤 연속 질문: 시간 초과 턴의 부분 답변·오류 문장이 남고 후속 질문의 답변이 그 아래에 보인다", async ({
    page,
  }) => {
    const chat = await openChat(page, "NS10");
    const { log } = chatControls(chat);

    await page.evaluate(() => window.__nutrisightMock?.chat.failNextTurn("timeout"));
    const first = "오늘 섭취 상태를 알려 주세요";
    await ask(chat, first);
    await expect(log.getByText(PARTIAL_ANSWER, { exact: true })).toBeVisible();
    await expect(log.getByText(TIMEOUT_ERROR, { exact: true })).toBeVisible();

    // 실행 상태 확인이 끝나 보내기가 열리면 후속 질문을 보낸다(`ask`가 열림을 기다린다)
    const second = "지난주와 비교해 주세요";
    await ask(chat, second);

    await expect(log.getByText(SUMMARY_ANSWER)).toBeVisible();
    await expect(log.getByText(PARTIAL_ANSWER, { exact: true })).toBeVisible();
    await expect(log.getByText(TIMEOUT_ERROR, { exact: true })).toBeVisible();
    // 순서: 첫 질문 → (도구 줄) → 부분 답변 → 오류 문장 → 후속 질문 → (도구 줄) → 새 답변
    const order = [first, PARTIAL_ANSWER, TIMEOUT_ERROR, second, `${ANSWER_PREFIX} 최근 7일`];
    await expect(log).toHaveText(new RegExp(order.map(escapeRegExp).join(".*"), "s"));
  });
});

test.describe("PC 최소 너비 배치", () => {
  test.use({ viewport: { width: 1024, height: 800 } });

  test("1024px 너비에서 긴 이름 스레드가 있어도 '새 대화' 버튼은 대화 영역 안에 있다", async ({
    page,
  }) => {
    const chat = await openChat(page, "NS10");
    const { log } = chatControls(chat);
    await ask(chat, "오늘 점심 섭취량이 어땠는지 알려 주세요 그리고 지난주와 비교하면 어떤가요");
    await expect(log.getByText(SUMMARY_ANSWER)).toBeVisible();
    await expect(chat.getByRole("combobox", { name: "대화 목록" }).getByRole("option")).toHaveCount(
      1,
    );

    const newThread = chat.getByRole("button", { name: "새 대화", exact: true });
    await expect
      .poll(async () => {
        const [buttonBox, chatBox] = await Promise.all([
          newThread.boundingBox(),
          chat.boundingBox(),
        ]);
        if (buttonBox === null || chatBox === null) return "상자를 잴 수 없습니다";
        return {
          left: buttonBox.x >= chatBox.x,
          right: buttonBox.x + buttonBox.width <= chatBox.x + chatBox.width + 0.5,
        };
      })
      .toEqual({ left: true, right: true });
  });
});

test.describe("좁은 화면 배치", () => {
  test.use({ viewport: { width: 900, height: 900 } });

  test("900px 너비에서는 대화 영역이 본문 아래에 같은 너비로 쌓인다", async ({ page }) => {
    const chat = await openChat(page, "NS10");
    const main = page.getByRole("region", { name: "환자 정보" });
    await expect(main.getByRole("region", { name: "처방 이력" })).toBeVisible();

    // 패널이 늦게 자라도 같은 시점의 두 상자로 판정하도록 함께 잰다
    await expect
      .poll(async () => {
        const [chatBox, mainBox] = await Promise.all([chat.boundingBox(), main.boundingBox()]);
        if (chatBox === null || mainBox === null) return "상자를 잴 수 없습니다";
        return {
          below: chatBox.y >= mainBox.y + mainBox.height,
          sameWidth: Math.abs(chatBox.width - mainBox.width) < 0.5,
          sameLeft: Math.abs(chatBox.x - mainBox.x) < 0.5,
        };
      })
      .toEqual({ below: true, sameWidth: true, sameLeft: true });
  });
});

/** 처음 한 번 모의 상태를 되돌려 들어간 뒤 환자 목록 링크로 그 환자를 열고, 입력칸이 보이면 대화 영역을 돌려준다 */
async function openChat(page: Page, patientId: string): Promise<Locator> {
  await openWithFreshMock(page, "/doctor");
  await openPatientFromList(page, patientId);
  const chat = page.getByRole("complementary", { name: "대화" });
  await expect(chatControls(chat).input).toBeVisible();
  return chat;
}

function chatControls(chat: Locator): { input: Locator; send: Locator; log: Locator } {
  return {
    input: chat.getByRole("textbox", { name: "질문" }),
    send: chat.getByRole("button", { name: "보내기", exact: true }),
    log: chat.getByRole("log", { name: "대화 기록" }),
  };
}

/** 카드가 없는 환자에서 "추천 만들기" 시트로 `active` 카드를 만들고 항목 목록을 돌려준다 */
async function createCard(page: Page): Promise<Locator> {
  const panel = cardPanel(page);
  await expect(panel).toContainText("추천 카드가 없습니다");
  await panel.getByRole("button", { name: "추천 만들기", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "추천 카드를 만들까요?" });
  await sheet.getByRole("button", { name: "추천 만들기", exact: true }).click();
  await expect(sheet).toBeHidden();
  const items = panel.getByRole("list", { name: "추천 항목" });
  await expect(items).toBeVisible();
  return items;
}

/** 질문을 입력하고 보내기가 열리면 보낸다. 보내면 입력칸이 빈다 */
async function ask(chat: Locator, question: string): Promise<void> {
  const { input, send } = chatControls(chat);
  await input.fill(question);
  await expect(send).toBeEnabled();
  await send.click();
  await expect(input).toHaveValue("");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
