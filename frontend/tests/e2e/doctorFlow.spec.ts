import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectTouchTarget, openWithFreshMock, TRAY_IMAGE } from "./helpers";

// 화면 ③ 의사·화면 ④ 처리 상태 모의 E2E(`docs/specs/frontend-doctor-status.md` '모의 E2E').
// 모의 상태는 페이지 메모리에 있어 문서를 다시 불러오면 초기화된다. 그래서 각 테스트는 처음 한 번만
// `openWithFreshMock`으로 들어가 `reset()`하고, 이후 이동은 상단 "NutriSight" → 역할 선택 링크와
// 환자 목록 링크로만 한다. 끼니는 시각 규칙에 기대지 않고 화면 ②·④에서 시연일 점심을 명시적으로 고른다.
test.use({ viewport: { width: 1280, height: 800 } });

/** 메인 시연에서 첫 항목 제목을 바꿀 값 */
const EDITED_TITLE = "식사 강화 10일 (의사 수정)";
/** stale 시연에서 NS10 카드 첫 항목 제목을 바꿀 값 */
const DRAFT_TITLE = "식사 강화 14일 (내 초안)";
/** NS10 픽스처 카드 첫 항목 제목과 외부 수정 뒤 제목(`src/mocks/clinicalOutcome.ts`) */
const NS10_FIRST_TITLE = "식사 강화 7일";
const NS10_EXTERNAL_TITLE = `${NS10_FIRST_TITLE} (외부 수정)`;
const STALE_NOTICE = "다른 곳에서 카드가 바뀌었습니다. 최신 카드를 확인하고 다시 저장하세요.";

/** 모의 전역을 부른다. 전역은 `openWithFreshMock`이 생긴 것을 확인한 뒤에만 쓴다 */
async function finishAll(page: Page): Promise<void> {
  await page.evaluate(() => window.__nutrisightMock?.finishAll());
}

/** 상단 "NutriSight"로 역할 선택에 간 뒤 역할 링크(이름이 역할 이름으로 시작)를 누른다 */
async function goToRole(page: Page, role: "의사" | "처리 상태"): Promise<void> {
  await page.getByRole("link", { name: "NutriSight", exact: true }).click();
  await page.getByRole("link", { name: new RegExp(`^${role}`) }).click();
}

/** 다음 NS08 섭취 추정을 한 번 실패시킨다. 모의 상태는 `openWithFreshMock`이 이미 `reset()`했다 */
async function failNextNs08(page: Page): Promise<void> {
  await page.evaluate(() => window.__nutrisightMock?.failNext("NS08"));
}

/** 화면 ②에서 시연일 점심을 고르고 그 환자의 식후 사진을 올린 뒤 `finishAll()`로 처리를 끝낸다 */
async function uploadLunchPhoto(page: Page, patientId: string): Promise<void> {
  await page.getByRole("radio", { name: "오늘 점심", exact: true }).check();
  const orders = page.getByRole("list", { name: "업로드 현황" });
  const order = orders.getByRole("button", { name: new RegExp(patientId) });
  await expect(order).toContainText("미기록");
  await order.click();
  await expect(order).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("앨범에서 선택").setInputFiles(TRAY_IMAGE);
  const uploadButton = page.getByRole("button", { name: `${patientId} 식후 사진 업로드` });
  await expect(uploadButton).toBeEnabled();
  await uploadButton.click();
  await expect(
    page.getByRole("status").filter({ hasText: `${patientId} 식후 사진을 올렸습니다` }),
  ).toBeVisible();
  await finishAll(page);
}

/** 화면 ④로 가서 시연일 점심을 고르고 사진 처리 상태 표가 보일 때까지 기다린다 */
async function openLunchStatus(page: Page): Promise<void> {
  await goToRole(page, "처리 상태");
  await page.getByRole("radio", { name: "점심", exact: true }).check();
  await expect(page.getByRole("table", { name: "사진 처리 상태" })).toBeVisible();
}

function statusRow(page: Page, patientId: string): Locator {
  return page
    .getByRole("table", { name: "사진 처리 상태" })
    .getByRole("row")
    .filter({ has: page.getByTestId(`patient-${patientId}`) });
}

/** 화면 ③에서 환자 목록 링크로 그 환자를 고르고, SSE 연결이 열릴 때까지 기다린다 */
async function openDoctorPatient(page: Page, patientId: string): Promise<void> {
  await goToRole(page, "의사");
  await page
    .getByRole("region", { name: "환자 목록" })
    .getByRole("link", { name: new RegExp(`^${patientId} `) })
    .click();
  await expect(page.locator('[data-events-state="open"]')).toBeVisible();
}

function cardPanel(page: Page): Locator {
  return page.getByRole("region", { name: "추천 카드" });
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

test("메인 시연: NS03 점심 업로드 → 처리 완료·경고 상승 → 경고·추천 카드 → 수정·확정 → 처방 이력", async ({
  page,
}) => {
  await openWithFreshMock(page, "/post-meal");

  // 1. 화면 ②: 점심 NS03 식후 사진을 올리고 처리를 끝낸다
  await uploadLunchPhoto(page, "NS03");

  // 2. 화면 ④ 점심: NS03 행이 완료이고 결과가 경고 상승
  await openLunchStatus(page);
  const ns03Row = statusRow(page, "NS03");
  await expect(ns03Row.getByTestId("status-label")).toHaveText("완료");
  await expect(ns03Row).toContainText("경고 상승");

  // 3. 화면 ③ NS03: 경고 수준이 "경고"이고 추천 카드가 있다
  await openDoctorPatient(page, "NS03");
  await expect(
    page.getByRole("region", { name: "섭취 부족 위험" }).getByText("경고", { exact: true }),
  ).toBeVisible();
  const panel = cardPanel(page);
  await expect(panel.getByRole("list", { name: "추천 항목" })).toBeVisible();

  // 4. 첫 항목 제목을 고쳐 저장하고 확정한다
  await panel.getByRole("button", { name: "수정", exact: true }).click();
  await editorTitle(page, 1).fill(EDITED_TITLE);
  await cardEditor(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(cardEditor(page)).toBeHidden();
  await expect(panel.getByRole("list", { name: "추천 항목" })).toContainText(EDITED_TITLE);

  await panel.getByRole("button", { name: "확정", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "선택한 항목을 확정할까요?" });
  await expect(sheet.getByRole("list", { name: "확정할 항목" })).toContainText(EDITED_TITLE);
  await sheet.getByRole("button", { name: "확정", exact: true }).click();

  // 5. 시트가 닫히고 카드가 없으며 처방 이력 첫 줄에 고친 제목이 있다
  await expect(sheet).toBeHidden();
  await expect(panel).toContainText("추천 카드가 없습니다");
  const firstPrescription = page
    .getByRole("region", { name: "처방 이력" })
    .getByRole("article")
    .first();
  await expect(firstPrescription).toContainText("추천에서 확정");
  await expect(firstPrescription.getByRole("listitem").first()).toContainText(EDITED_TITLE);
});

test("실패 사진 재시도: NS08 점심이 섭취 추정에서 실패하고 재시도 뒤 완료가 된다", async ({
  page,
}) => {
  await openWithFreshMock(page, "/post-meal");
  await failNextNs08(page);

  await uploadLunchPhoto(page, "NS08");

  await openLunchStatus(page);
  const ns08Row = statusRow(page, "NS08");
  const statusLabel = ns08Row.getByTestId("status-label");
  await expect(statusLabel).toHaveText("실패");
  // 오류 열은 단계 이름(섭취 추정)과 공통 안내를 보인다. 공통 안내에도 "섭취 추정"이 들어 있어 단계 이름은 정확히 맞춘다
  await expect(ns08Row.getByText("섭취 추정", { exact: true })).toBeVisible();
  await expect(ns08Row).toContainText("재시도하면 섭취 추정부터 다시 합니다");

  await ns08Row.getByRole("button", { name: "NS08 재시도" }).click();
  // 수동 단계 모드라 대기열을 거쳐 첫 분석 단계에서 멈춘다
  await expect(statusLabel).toHaveText(/^(대기 중|분석 중)$/);

  await finishAll(page);
  await expect(statusLabel).toHaveText("완료");
});

test("stale 다시 저장: 편집 중 다른 곳에서 NS10 카드가 바뀌면 초안을 지키고 내 수정으로 다시 저장한다", async ({
  page,
}) => {
  await openWithFreshMock(page, "/post-meal");
  await openDoctorPatient(page, "NS10");
  const panel = cardPanel(page);
  const items = panel.getByRole("list", { name: "추천 항목" });
  await expect(items).toContainText(NS10_FIRST_TITLE);

  // 편집을 시작해 첫 항목 제목을 고친다(아직 저장하지 않는다)
  await panel.getByRole("button", { name: "수정", exact: true }).click();
  await editorTitle(page, 1).fill(DRAFT_TITLE);

  // 다른 곳에서 카드가 바뀌면 원본은 새로 고침 없이 바뀌고 초안은 그대로다
  await page.evaluate(() => window.__nutrisightMock?.editCardExternally("NS10"));
  await expect(items).toContainText(NS10_EXTERNAL_TITLE);
  await expect(editorTitle(page, 1)).toHaveValue(DRAFT_TITLE);

  // 저장하면 stale 안내와 최신 카드(고정 사본)가 보이고 "저장" 대신 "내 수정으로 다시 저장"이 있다
  await cardEditor(page).getByRole("button", { name: "저장", exact: true }).click();
  const editor = cardEditor(page);
  await expect(editor.getByRole("alert")).toHaveText(STALE_NOTICE);
  await expect(editor.getByRole("region", { name: "최신 카드" })).toContainText(
    NS10_EXTERNAL_TITLE,
  );
  await expect(editorTitle(page, 1)).toHaveValue(DRAFT_TITLE);
  await expect(editor.getByRole("button", { name: "저장", exact: true })).toHaveCount(0);

  await editor.getByRole("button", { name: "내 수정으로 다시 저장" }).click();
  await expect(editor).toBeHidden();
  await expect(items).toContainText(DRAFT_TITLE);
  await expect(items).not.toContainText(NS10_EXTERNAL_TITLE);
});

test("터치 크기: 역할 링크·환자 목록 행·재시도·수정·확정·다시 만들기·직접 처방이 44×44px 이상이다", async ({
  page,
}) => {
  await openWithFreshMock(page, "/post-meal");
  await failNextNs08(page);
  await uploadLunchPhoto(page, "NS08");

  // 역할 선택의 의사·처리 상태 링크
  await page.getByRole("link", { name: "NutriSight", exact: true }).click();
  await expectTouchTarget(page.getByRole("link", { name: /^의사/ }));
  await expectTouchTarget(page.getByRole("link", { name: /^처리 상태/ }));

  // 화면 ④ 실패 행의 재시도
  await openLunchStatus(page);
  await expectTouchTarget(statusRow(page, "NS08").getByRole("button", { name: "NS08 재시도" }));

  // 화면 ③ 환자 목록 행 전부와 NS10 카드·직접 처방 버튼
  await openDoctorPatient(page, "NS10");
  const patientLinks = page.getByRole("region", { name: "환자 목록" }).getByRole("link");
  await expect(patientLinks).toHaveCount(10);
  for (const link of await patientLinks.all()) await expectTouchTarget(link);

  const panel = cardPanel(page);
  for (const name of ["수정", "확정", "다시 만들기"]) {
    await expectTouchTarget(panel.getByRole("button", { name, exact: true }));
  }
  await expectTouchTarget(page.getByRole("button", { name: "직접 처방", exact: true }));
});
