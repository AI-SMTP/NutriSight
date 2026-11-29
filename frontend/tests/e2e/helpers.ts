import path from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";

/** 합성 식판 이미지(단색 도형, 실제 사진 아님) */
export const TRAY_IMAGE = path.join(import.meta.dirname, "fixtures", "tray.jpg");

/** 터치 최소 크기(`docs/specs/frontend-shell-upload.md` '디자인 토큰'의 `--touch-min`) */
const TOUCH_MIN_PX = 44;

/** 요소의 실제 크기가 가로·세로 모두 44px 이상인지 확인한다 */
export async function expectTouchTarget(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, "요소의 크기를 잴 수 없습니다").not.toBeNull();
  if (box === null) return;
  expect.soft(box.height, "터치 영역 높이").toBeGreaterThanOrEqual(TOUCH_MIN_PX);
  expect.soft(box.width, "터치 영역 너비").toBeGreaterThanOrEqual(TOUCH_MIN_PX);
}

/** 화면 ③ 환자 목록에서 그 환자의 링크(이름이 "환자 ID "로 시작)를 누른다. 준비 대기는 부르는 쪽이 한다 */
export async function openPatientFromList(page: Page, patientId: string): Promise<void> {
  await page
    .getByRole("region", { name: "환자 목록" })
    .getByRole("link", { name: new RegExp(`^${patientId} `) })
    .click();
}

/** 화면 ③ 추천 카드 패널 */
export function cardPanel(page: Page): Locator {
  return page.getByRole("region", { name: "추천 카드" });
}

/** 화면에 들어간 뒤 모의 전역이 생기기를 기다려 모의 상태를 초기값으로 되돌린다 */
export async function openWithFreshMock(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => window.__nutrisightMock !== undefined);
  await page.evaluate(() => window.__nutrisightMock?.reset());
}
