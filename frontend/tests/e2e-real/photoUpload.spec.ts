import { expect, test, type Page } from "@playwright/test";

// 실제 백엔드 E2E(스펙 3.11 5): 프록시 모드 Vite → 실제 FastAPI(Fake 섭취 추정, 임시 VAR_DIR).
// 시연일 점심에 화면 ①에서 기준 사진을 올리고, 화면 ②에서 NS03 식후 사진을 올려
// 배지가 "처리 중"을 거쳐 "완료"가 되는지 확인한다. 시연일은 `playwright.real.config.ts`의 `DEMO_DATE`다.
const DEMO_DATE = process.env.E2E_REAL_DEMO_DATE ?? "2026-11-27";

/** 브라우저 캔버스로 만든 작은 합성 JPEG(단색 사각형 두 개, 실제 사진 아님) */
async function syntheticJpeg(
  page: Page,
  name: string,
): Promise<{
  name: string;
  mimeType: string;
  buffer: Buffer;
}> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("캔버스 2D 컨텍스트를 만들 수 없습니다");
    context.fillStyle = "#e8e2d0";
    context.fillRect(0, 0, 64, 48);
    context.fillStyle = "#c0392b";
    context.fillRect(8, 8, 20, 14);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1] ?? "";
  });
  return { name, mimeType: "image/jpeg", buffer: Buffer.from(base64, "base64") };
}

test("실제 백엔드: 점심 기준 사진을 올린 뒤 NS03 식후 사진이 처리 중을 거쳐 완료가 된다", async ({
  page,
}) => {
  // 화면 ① 기준 식전 사진
  await page.goto("/baseline");
  await page.getByLabel("날짜").fill(DEMO_DATE);
  await page.getByRole("radio", { name: "점심", exact: true }).check();
  const baselineStatus = page.getByTestId("baseline-status");
  await expect(baselineStatus).toHaveText("아직 없음");

  await page.getByLabel("앨범에서 선택").setInputFiles(await syntheticJpeg(page, "baseline.jpg"));
  const baselineUpload = page.getByRole("button", { name: "기준 사진 업로드" });
  await expect(baselineUpload).toBeEnabled();
  await baselineUpload.click();
  await expect(page.getByRole("status")).toContainText("기준 사진 등록됨");
  await expect(baselineStatus).toHaveText(/^등록됨 \(/);

  // 화면 ② 식후 사진
  await page.goto("/post-meal");
  await page.getByRole("radio", { name: "오늘 점심", exact: true }).check();
  const ns03 = page
    .getByRole("list", { name: "업로드 현황" })
    .getByRole("button", { name: /NS03/ });
  await expect(ns03).toContainText("미기록");
  await ns03.click();
  await expect(ns03).toHaveAttribute("aria-pressed", "true");

  await page.getByLabel("앨범에서 선택").setInputFiles(await syntheticJpeg(page, "post.jpg"));
  const postUpload = page.getByRole("button", { name: "NS03 식후 사진 업로드" });
  await expect(postUpload).toBeEnabled();
  await postUpload.click();
  await expect(
    page.getByRole("status").filter({ hasText: "NS03 식후 사진을 올렸습니다" }),
  ).toBeVisible();

  // Fake 추정 지연(FAKE_INTAKE_DELAY_S=0.5) 동안 처리 중, 끝나면 SSE로 완료
  await expect(ns03).toContainText("처리 중");
  await expect(ns03).toContainText("완료", { timeout: 15_000 });
});
