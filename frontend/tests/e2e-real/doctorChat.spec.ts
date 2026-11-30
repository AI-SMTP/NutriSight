import { expect, test, type Locator, type Page } from "@playwright/test";

// 화면 ③ 대화 패널 실제 백엔드 E2E(대화 스펙 3.9 '실제 백엔드 E2E').
// 프록시 모드 Vite → 실제 FastAPI(`AGENT=fake`, 토큰 간격 기본값). 대화 에이전트는 `FakeChatModel`
// (`backend/app/recommender/agent/fake_model.py`)이라 "추가"가 든 질문은 섭취 요약 조회 → 추천 카드 수정 순서로
// 도구를 부르고 카드에 `chat_followup` 항목을 더한다.
//
// 공용 DB 전제: 같은 서버·DB를 쓰는 `doctorFlow.spec.ts`가 NS02·NS03·NS04를 쓰므로 이 파일은 NS05만 쓴다(D12).
// 설정 파일이 실행마다 새 VAR_DIR을 만들지만, 같은 DB를 다시 쓰더라도 통과하도록 이미 있는 `active` 카드와
// 기존 스레드를 받아들인다(카드가 없을 때만 "추천 만들기", 스레드가 있으면 "새 대화"로 빈 스레드에서 시작).
test.use({ viewport: { width: 1280, height: 800 } });

const PATIENT_ID = "NS05";
const QUESTION = "카드에 추가해 줘";
/** Fake 추천 생성기의 첫 항목 제목(`backend/app/recommender/fake_generator.py`) */
const FAKE_FIRST_TITLE = "식사 강화 7일";
/** `FakeChatModel`이 카드에 더하는 `chat_followup` 항목 제목 */
const CHAT_FOLLOWUP_TITLE = "대화에서 추가한 재평가";
/** 카드 수정 분기의 답변(앞에 "[모의 응답] "이 붙는다) */
const EDIT_ANSWER = /^\[모의 응답\] 추천 카드 초안을 수정했습니다\(항목 \d+개\)/;

function cardPanel(page: Page): Locator {
  return page.getByRole("region", { name: "추천 카드" });
}

/** 패널의 카드 본문 항목 목록(편집기 고정 사본과 구분된다) */
function cardItems(page: Page): Locator {
  return cardPanel(page)
    .locator("[data-recommendation-id]")
    .getByRole("list", { name: "추천 항목" });
}

function chatArea(page: Page): Locator {
  return page.getByRole("complementary", { name: "대화" });
}

function chatControls(page: Page): {
  input: Locator;
  send: Locator;
  log: Locator;
  picker: Locator;
  toolLines: Locator;
} {
  const chat = chatArea(page);
  const log = chat.getByRole("log", { name: "대화 기록" });
  return {
    input: chat.getByRole("textbox", { name: "질문" }),
    send: chat.getByRole("button", { name: "보내기", exact: true }),
    log,
    picker: chat.getByRole("combobox", { name: "대화 목록" }),
    // 도구 줄(`ToolStatus`)은 실행 상태 속성을 단다. 서버 기록에는 도구 호출이 없어 다시 읽으면 사라진다
    toolLines: log.locator("[data-tool-status]"),
  };
}

/** SSE 구독이 열리고 대화 입력칸이 보일 때까지 기다린다 */
async function openDoctor(page: Page): Promise<void> {
  await page.goto(`/doctor/${PATIENT_ID}`);
  await expect(page.locator('[data-events-state="open"]')).toBeVisible();
  await expect(chatControls(page).input).toBeVisible();
}

/** `active` 카드가 없으면 "추천 만들기" 시트로 만든다. 이미 있으면 그대로 쓴다 */
async function ensureActiveCard(page: Page): Promise<void> {
  const panel = cardPanel(page);
  const create = panel.getByRole("button", { name: "추천 만들기", exact: true });
  await expect(cardItems(page).or(create)).toBeVisible();
  if (await create.isVisible()) {
    await create.click();
    const sheet = page.getByRole("dialog", { name: "추천 카드를 만들까요?" });
    await sheet.getByRole("button", { name: "추천 만들기", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(cardItems(page)).toContainText(FAKE_FIRST_TITLE);
    await expect(cardItems(page)).not.toContainText(CHAT_FOLLOWUP_TITLE);
  }
  await expect(cardPanel(page).getByRole("button", { name: "확정", exact: true })).toBeVisible();
}

/**
 * 스레드 목록을 다 읽은 뒤, 기존 스레드가 있으면 "새 대화"로 빈 스레드를 연다.
 * 빈 목록이면 첫 질문 때 스레드가 만들어진다(D6)
 */
async function startFromEmptyThread(page: Page): Promise<void> {
  const chat = chatArea(page);
  const { picker, log } = chatControls(page);
  const newThread = chat.getByRole("button", { name: "새 대화", exact: true });
  await expect(newThread).toBeEnabled();
  // "새 대화" 버튼은 목록을 다 읽은 뒤에 그려지므로 이 시점의 고르기 유무가 기존 스레드 유무다
  if ((await picker.count()) > 0) {
    await newThread.click();
    await expect(newThread).toBeEnabled();
    await expect(log).toBeEmpty();
  }
}

test("실제 백엔드: NS05 대화로 카드에 항목을 더하면 새로 고침 없이 반영되고, 다시 읽으면 기록만 보이며 둘째 페이지에도 보인다", async ({
  page,
  context,
}) => {
  // 1. 카드 준비 → "카드에 추가해 줘" → 도구 줄·답변, 새로 고침 없이 카드에 chat_followup 항목
  await openDoctor(page);
  await ensureActiveCard(page);
  await startFromEmptyThread(page);

  const { input, send, log, picker, toolLines } = chatControls(page);
  await input.fill(QUESTION);
  await expect(send).toBeEnabled();
  await send.click();
  await expect(input).toHaveValue("");

  await expect(log.getByText(/^섭취 요약 조회 성공/)).toBeVisible();
  await expect(log.getByText(/^추천 카드 수정 성공.*추천 카드를 고쳤습니다$/)).toBeVisible();
  await expect(toolLines).toHaveCount(2);
  await expect(log.getByText(EDIT_ANSWER)).toBeVisible();
  await expect(cardItems(page)).toContainText(CHAT_FOLLOWUP_TITLE);
  await expect(send).toBeDisabled(); // 입력칸이 비어 있다
  await expect(cardPanel(page).getByText(/^마지막 수정 대화 · /)).toBeVisible();

  // 첫 턴 뒤 목록을 다시 읽어 스레드 이름이 질문이 될 때까지 기다리고, 그 스레드 ID를 잡는다
  await expect(picker.locator("option:checked")).toHaveText(new RegExp(`^${QUESTION} · `));
  const threadId = await picker.inputValue();
  expect(threadId, "고른 스레드 ID").not.toBe("");

  // 2. 새로 고침 → 최신 스레드(같은 스레드)가 열리고 질문·답변이 기록으로 보인다. 도구 줄은 없다(스펙 6절 2)
  await page.reload();
  await expect(chatControls(page).input).toBeVisible();
  await expect(picker).toHaveValue(threadId);
  await expect(
    log.locator('[data-role="user"]').getByText(QUESTION, { exact: true }),
  ).toBeVisible();
  await expect(log.locator('[data-role="assistant"]').getByText(EDIT_ANSWER)).toBeVisible();
  await expect(toolLines).toHaveCount(0);
  await expect(cardItems(page)).toContainText(CHAT_FOLLOWUP_TITLE);

  // 3. 같은 컨텍스트의 둘째 페이지에서 같은 환자를 열면 첫 페이지의 대화가 보인다
  const second = await context.newPage();
  await openDoctor(second);
  const secondChat = chatControls(second);
  await expect(secondChat.picker).toHaveValue(threadId);
  await expect(
    secondChat.log.locator('[data-role="user"]').getByText(QUESTION, { exact: true }),
  ).toBeVisible();
  await expect(
    secondChat.log.locator('[data-role="assistant"]').getByText(EDIT_ANSWER),
  ).toBeVisible();
  await expect(secondChat.toolLines).toHaveCount(0);
  await expect(cardItems(second)).toContainText(CHAT_FOLLOWUP_TITLE);
});
