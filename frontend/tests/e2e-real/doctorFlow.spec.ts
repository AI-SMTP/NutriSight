import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

// 화면 ③ 의사·화면 ④ 처리 상태 실제 백엔드 E2E(`docs/specs/frontend-doctor-status.md` '실제 백엔드 E2E').
// 프록시 모드 Vite → 실제 FastAPI(Fake 구현, 임시 VAR_DIR). `NUTRITION_ENGINE=fake`라 업로드로 경고가 오르지 않으므로
// 처리 진행의 SSE 반영, 카드 조작·확정, 두 탭 반영·stale만 확인한다.
//
// 공용 DB 전제: 같은 서버·DB를 쓰는 `photoUpload.spec.ts`는 시연일 점심의 기준 사진 미등록과 NS03 점심 미기록을
// 전제로 하고, 파일 이름 순서로는 이 파일이 먼저 돈다. 그래서 이 파일의 사진 업로드는 시연일 저녁과 NS02만 쓴다.
// 카드 조작은 사진과 무관하며, 테스트끼리 간섭하지 않게 환자를 나눈다(처리 진행 NS02, 카드 확정 NS03, 두 탭 NS04).
test.use({ viewport: { width: 1280, height: 800 } });

/** 시연일. `playwright.real.config.ts`의 `DEMO_DATE`를 환경 변수로 물려받는다 */
const DEMO_DATE = process.env.E2E_REAL_DEMO_DATE ?? "2026-11-27";
/** 합성 식판 이미지(단색 도형, 실제 사진 아님). 모의 E2E와 같은 파일을 쓴다 */
const TRAY_IMAGE = path.join(import.meta.dirname, "..", "e2e", "fixtures", "tray.jpg");
/** 이 파일이 사진에 쓰는 유일한 끼니·환자 */
const UPLOAD_MEAL_LABEL = "저녁";
const UPLOAD_PATIENT = "NS02";

/** Fake 추천 생성기의 첫 두 항목 제목(`backend/app/recommender/fake_generator.py`) */
const FAKE_FIRST_TITLE = "식사 강화 7일";
const FAKE_SECOND_TITLE = "재평가";
/** 카드 확정 테스트에서 첫 항목 제목을 바꿀 값 */
const EDITED_TITLE = "식사 강화 10일 (의사 수정)";
/** 두 탭 테스트: A의 초안(첫 항목)과 B가 저장하는 값(둘째 항목) */
const DRAFT_TITLE_A = "식사 강화 14일 (A 초안)";
const SAVED_TITLE_B = "재평가 (B 저장)";
const STALE_NOTICE = "다른 곳에서 카드가 바뀌었습니다. 최신 카드를 확인하고 다시 저장하세요.";

/**
 * SSE 구독이 열렸는지(`DeskScreensLayout`의 테스트 관찰용 속성). 백엔드는 연결 직후 바이트를 보내지 않지만
 * 개발 프록시가 event-stream 응답 헤더를 바로 넘기므로(`vite.config.ts`) 기본 대기 시간 안에 열린다
 */
async function expectEventsOpen(page: Page): Promise<void> {
  await expect(page.locator('[data-events-state="open"]')).toBeVisible();
}

/** 화면 ①에서 시연일 저녁 기준 사진을 올린다 */
async function uploadDinnerBaseline(page: Page): Promise<void> {
  await page.goto("/baseline");
  await page.getByLabel("날짜").fill(DEMO_DATE);
  await page.getByRole("radio", { name: UPLOAD_MEAL_LABEL, exact: true }).check();
  const baselineStatus = page.getByTestId("baseline-status");
  await expect(baselineStatus).toHaveText("아직 없음");
  await page.getByLabel("앨범에서 선택").setInputFiles(TRAY_IMAGE);
  const upload = page.getByRole("button", { name: "기준 사진 업로드" });
  await expect(upload).toBeEnabled();
  await upload.click();
  await expect(baselineStatus).toHaveText(/^등록됨 \(/);
}

/** 화면 ②에서 시연일 저녁 NS02 식후 사진을 올린다 */
async function uploadDinnerPostPhoto(page: Page): Promise<void> {
  await page.goto("/post-meal");
  await page.getByRole("radio", { name: `오늘 ${UPLOAD_MEAL_LABEL}`, exact: true }).check();
  const order = page
    .getByRole("list", { name: "업로드 현황" })
    .getByRole("button", { name: new RegExp(UPLOAD_PATIENT) });
  await expect(order).toContainText("미기록");
  await order.click();
  await expect(order).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("앨범에서 선택").setInputFiles(TRAY_IMAGE);
  const upload = page.getByRole("button", { name: `${UPLOAD_PATIENT} 식후 사진 업로드` });
  await expect(upload).toBeEnabled();
  await upload.click();
  await expect(
    page.getByRole("status").filter({ hasText: `${UPLOAD_PATIENT} 식후 사진을 올렸습니다` }),
  ).toBeVisible();
}

/** 화면 ③에서 그 환자를 직접 열고 SSE 구독이 열릴 때까지 기다린다 */
async function openDoctor(page: Page, patientId: string): Promise<void> {
  await page.goto(`/doctor/${patientId}`);
  await expectEventsOpen(page);
}

function cardPanel(page: Page): Locator {
  return page.getByRole("region", { name: "추천 카드" });
}

/** 패널의 카드 본문(편집기의 "최신 카드" 고정 사본과 구분된다) */
function cardBody(page: Page): Locator {
  return cardPanel(page).locator("[data-recommendation-id]");
}

/** 카드 본문의 항목 목록 */
function cardItems(page: Page): Locator {
  return cardBody(page).getByRole("list", { name: "추천 항목" });
}

/** 카드 본문의 마지막 수정 시각(`<time dateTime>`에 서버 문자열 그대로) */
function cardStamp(page: Page): Locator {
  return cardBody(page).locator("time");
}

function cardEditor(page: Page): Locator {
  return page.getByRole("form", { name: "카드 편집" });
}

/** 편집기 N번째 항목(1부터)의 제목 칸 */
function editorTitle(page: Page, index: number): Locator {
  return cardEditor(page)
    .getByRole("group", { name: `항목 ${index}` })
    .getByLabel("제목");
}

/** 카드가 없는 환자에게 "추천 만들기" 시트를 거쳐 `active` 카드를 만든다 */
async function createCard(page: Page): Promise<void> {
  const panel = cardPanel(page);
  await expect(panel).toContainText("추천 카드가 없습니다");
  await panel.getByRole("button", { name: "추천 만들기", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "추천 카드를 만들까요?" });
  await sheet.getByRole("button", { name: "추천 만들기", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(cardItems(page)).toContainText(FAKE_FIRST_TITLE);
  await expect(cardItems(page)).toContainText(FAKE_SECOND_TITLE);
}

test("실제 백엔드: 처리 상태 화면에 NS02 저녁 사진이 새로 고침 없이 나타나 완료가 된다", async ({
  page,
  context,
}) => {
  // 페이지 S: 처리 상태 화면을 시연일 저녁으로 열고 구독이 열린 것을 확인한다
  await page.goto("/status");
  await page.getByLabel("날짜").fill(DEMO_DATE);
  await page.getByRole("radio", { name: UPLOAD_MEAL_LABEL, exact: true }).check();
  await expectEventsOpen(page);
  await expect(page.getByText("이 끼니에 올라온 식후 사진이 없습니다")).toBeVisible();

  // 페이지 U(같은 컨텍스트): 저녁 기준 사진과 NS02 저녁 식후 사진을 올린다
  const uploader = await context.newPage();
  await uploadDinnerBaseline(uploader);
  await uploadDinnerPostPhoto(uploader);

  // 페이지 S: 화면 이동·새로 고침 없이 NS02 행이 생기고 완료가 된다.
  // 분석 중 구간은 Fake 지연 0.5초라 화면에 그려지지 않을 수 있어 단정하지 않는다(단계 전이는 모의 테스트가 다룬다)
  const row = page
    .getByRole("table", { name: "사진 처리 상태" })
    .getByRole("row")
    .filter({ has: page.getByTestId(`patient-${UPLOAD_PATIENT}`) });
  const statusLabel = row.getByTestId("status-label");
  await expect(row).toBeVisible();
  await expect(statusLabel).toHaveText("완료", { timeout: 15_000 });
  // 판정 `none` 고정(Fake 영양 엔진)이라 결과는 변화 없음이다
  await expect(row).toContainText("변화 없음");
});

test("실제 백엔드: NS03 추천 만들기 → 항목 수정·저장 → 확정 → 처방 이력에 나타난다", async ({
  page,
}) => {
  await openDoctor(page, "NS03");
  await createCard(page);

  // 첫 항목 제목을 고쳐 저장한다
  const panel = cardPanel(page);
  await panel.getByRole("button", { name: "수정", exact: true }).click();
  await editorTitle(page, 1).fill(EDITED_TITLE);
  await cardEditor(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(cardEditor(page)).toBeHidden();
  await expect(cardItems(page)).toContainText(EDITED_TITLE);
  await expect(cardItems(page)).not.toContainText(FAKE_FIRST_TITLE);

  // 확정 시트를 거쳐 확정한다
  await panel.getByRole("button", { name: "확정", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "선택한 항목을 확정할까요?" });
  await expect(sheet.getByRole("list", { name: "확정할 항목" })).toContainText(EDITED_TITLE);
  await sheet.getByRole("button", { name: "확정", exact: true }).click();

  // 카드가 닫히고 처방 이력 첫 줄에 고친 항목이 있다
  await expect(sheet).toBeHidden();
  await expect(panel).toContainText("추천 카드가 없습니다");
  const firstPrescription = page
    .getByRole("region", { name: "처방 이력" })
    .getByRole("article")
    .first();
  await expect(firstPrescription).toContainText("추천에서 확정");
  await expect(firstPrescription).toContainText(EDITED_TITLE);
});

test("실제 백엔드: NS04 두 탭에서 다른 탭의 저장이 새로 고침 없이 반영되고 stale 뒤 내 수정으로 다시 저장한다", async ({
  page: pageA,
  context,
}) => {
  // 1. A에서 추천 만들기로 active 카드를 준비한다
  await openDoctor(pageA, "NS04");
  await createCard(pageA);

  // 2. B(같은 컨텍스트의 둘째 페이지)도 같은 카드의 같은 마지막 수정 시각을 보인다
  const pageB = await context.newPage();
  await openDoctor(pageB, "NS04");
  const cardId = await cardBody(pageA).getAttribute("data-recommendation-id");
  const initialStamp = await cardStamp(pageA).getAttribute("datetime");
  expect(cardId, "A 카드 ID").not.toBeNull();
  expect(initialStamp, "A 마지막 수정 시각").not.toBeNull();
  await expect(cardBody(pageB)).toHaveAttribute("data-recommendation-id", cardId ?? "");
  await expect(cardStamp(pageB)).toHaveAttribute("datetime", initialStamp ?? "");

  // 3. A가 편집을 시작해 첫 항목 제목을 바꾼다(저장하지 않음)
  await cardPanel(pageA).getByRole("button", { name: "수정", exact: true }).click();
  await editorTitle(pageA, 1).fill(DRAFT_TITLE_A);

  // 4. B가 둘째 항목을 고쳐 저장한다
  await cardPanel(pageB).getByRole("button", { name: "수정", exact: true }).click();
  await editorTitle(pageB, 2).fill(SAVED_TITLE_B);
  await cardEditor(pageB).getByRole("button", { name: "저장", exact: true }).click();
  await expect(cardEditor(pageB)).toBeHidden();
  await expect(cardItems(pageB)).toContainText(SAVED_TITLE_B);

  // 5. A의 원본 표시가 새로 고침 없이 B의 내용으로 바뀌고 A의 초안은 그대로다
  await expect(cardItems(pageA)).toContainText(SAVED_TITLE_B);
  await expect(cardStamp(pageA)).not.toHaveAttribute("datetime", initialStamp ?? "");
  await expect(editorTitle(pageA, 1)).toHaveValue(DRAFT_TITLE_A);

  // 6. A가 기존 초안을 저장하면 stale 안내와 고정된 최신 카드(B의 내용)가 보인다
  const editorA = cardEditor(pageA);
  await editorA.getByRole("button", { name: "저장", exact: true }).click();
  await expect(editorA.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(editorA.getByRole("region", { name: "최신 카드" })).toContainText(SAVED_TITLE_B);
  await expect(editorTitle(pageA, 1)).toHaveValue(DRAFT_TITLE_A);
  await expect(editorA.getByRole("button", { name: "저장", exact: true })).toHaveCount(0);

  // "내 수정으로 다시 저장"이 성공하고 A의 초안(둘째 항목은 원래 제목)이 카드가 된다
  await editorA.getByRole("button", { name: "내 수정으로 다시 저장" }).click();
  await expect(editorA).toBeHidden();
  await expect(cardItems(pageA)).toContainText(DRAFT_TITLE_A);
  await expect(cardItems(pageA)).not.toContainText(SAVED_TITLE_B);

  // B의 화면도 새로 고침 없이 A의 내용으로 바뀐다
  await expect(cardItems(pageB)).toContainText(DRAFT_TITLE_A);
  await expect(cardItems(pageB)).not.toContainText(SAVED_TITLE_B);
});
