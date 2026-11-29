// 화면 ④ 실패 사진 재시도 테스트(`docs/specs/frontend-doctor-status.md` '처리 상태 화면' > '재시도', '조회 규칙' 규칙 5).
// 점심 NS04·NS07을 실패 사진으로 바꿔 둔다. 기본 테스트 런타임(`HOLD_STEP_DELAY_MS`)은 재시도된 사진을
// `queued`에서 멈춰 둔다.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ApiErrorKind } from "../../api/provisional";
import { DEMO_DATE, mealOrderId } from "../../mocks/fixtures";
import { errorHandlers, errorResponse } from "../../mocks/errorHandlers";
import { findPhoto } from "../../mocks/operations";
import { currentMockRuntime } from "../../mocks/runtime";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { holdPost, recordApiRequests } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import { renderRoute } from "../../test/renderRoute";
import {
  currentRows,
  localTime,
  overridePhotoList,
  patchRow,
  photoGets,
  photoRow,
  statusText,
  useStatusScreenEnv,
  waitForPhotoTable,
  waitForStatus,
} from "../../test/statusScreen";

const RETRY_PATH = "/api/photos/:id/retry";

function failedState(): void {
  mockState.reset({
    orders: {
      [mealOrderId("NS04", DEMO_DATE, "lunch")]: { record_status: "failed" },
      [mealOrderId("NS07", DEMO_DATE, "lunch")]: { record_status: "failed" },
    },
    photos: {
      fx_lunch_NS04: { status: "failed", stage: null, error: "intake: VLM timeout" },
      fx_lunch_NS07: { status: "failed", stage: null, outcome: null, error: "alert: db locked" },
    },
  });
}

function retryButton(name: string): HTMLElement {
  return within(photoRow(name)).getByRole("button", { name: `${name} 재시도` });
}

/** 다음 재시도 응답이 클라이언트에 도착할 때까지 기다리는 약속 */
function waitForRetryResponse(): Promise<void> {
  return new Promise((resolve) => {
    const listener = ({ request }: { request: Request }) => {
      if (!request.url.includes("/retry")) return;
      server.events.removeListener("response:mocked", listener);
      resolve();
    };
    server.events.on("response:mocked", listener);
  });
}

/** 기록된 요청에서 마지막 POST 뒤의 사진 목록 조회 수 */
function getsAfterPost(requests: readonly string[]): number {
  const lastPost = requests.findLastIndex((r) => r.startsWith("POST"));
  return photoGets(requests.slice(lastPost + 1)).length;
}

describe("화면 ④ 실패 사진 재시도", () => {
  useStatusScreenEnv(() => localTime(12, 0));
  beforeEach(failedState);

  it("재시도 버튼은 실패 행에만 있다", async () => {
    renderRoute("/status");
    await waitForPhotoTable();

    expect(retryButton("NS04")).toBeEnabled();
    expect(retryButton("NS07")).toBeEnabled();
    for (const name of ["NS02", "NS05", "NS09", "NS10"]) {
      expect(within(photoRow(name)).queryByRole("button")).not.toBeInTheDocument();
    }
  });

  it("202 뒤 목록을 다시 읽어 queued에서 멈춘 사진을 '대기 중'으로 보인다", async () => {
    const user = userEvent.setup();
    const { requests } = recordApiRequests();
    renderRoute("/status");
    await waitForPhotoTable();

    await user.click(retryButton("NS04"));

    await waitForStatus("NS04", "대기 중");
    expect(requests).toContain("POST /api/photos/fx_lunch_NS04/retry");
    expect(getsAfterPost(requests)).toBe(1);
    expect(findPhoto(mockState.get(), "fx_lunch_NS04")?.status).toBe("queued");
    expect(currentMockRuntime().hasJob("fx_lunch_NS04")).toBe(true);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("재조회 응답이 이미 analyzing이면 202 응답(queued)이 아니라 재조회 결과로 보인다", async () => {
    const user = userEvent.setup();
    let rows = currentRows();
    overridePhotoList(() => rows);
    const { requests } = recordApiRequests();
    renderRoute("/status");
    await waitForPhotoTable();
    rows = patchRow(rows, "NS04", { status: "analyzing", stage: "intake", error: null });

    await user.click(retryButton("NS04"));

    await waitForStatus("NS04", "분석 중");
    expect(getsAfterPost(requests)).toBe(1);
  });

  it("요청 중에는 그 행의 버튼만 막는다", async () => {
    const user = userEvent.setup();
    const { gate, arrived } = holdPost(RETRY_PATH);
    renderRoute("/status");
    await waitForPhotoTable();

    await user.click(retryButton("NS04"));
    await arrived.promise;

    expect(retryButton("NS04")).toBeDisabled();
    expect(retryButton("NS07")).toBeEnabled();
    gate.resolve();
    await waitForStatus("NS04", "대기 중");
    expect(retryButton("NS07")).toBeEnabled();
  });

  it.each([
    ["conflict", "지금은 재시도할 수 없는 사진입니다"],
    ["not_found", "사진을 찾을 수 없습니다"],
  ] as const)("%s면 '%s'를 띄우고 목록을 다시 읽는다", async (kind, message) => {
    const user = userEvent.setup();
    server.use(errorHandlers.retry(kind));
    const { requests } = recordApiRequests();
    renderRoute("/status");
    await waitForPhotoTable();

    await user.click(retryButton("NS04"));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    await waitFor(() => expect(getsAfterPost(requests)).toBe(1));
    expect(retryButton("NS04")).toBeEnabled();
  });

  it.each(["network", "server", "invalid"] satisfies ApiErrorKind[])(
    "%s 실패면 연결 안내만 띄우고 다시 읽지 않는다",
    async (kind) => {
      const user = userEvent.setup();
      server.use(errorHandlers.retry(kind));
      const { requests } = recordApiRequests();
      renderRoute("/status");
      await waitForPhotoTable();

      await user.click(retryButton("NS04"));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "서버에 연결할 수 없습니다. 다시 시도하세요.",
      );
      await flushApiRequest();
      expect(getsAfterPost(requests)).toBe(0);
      expect(statusText("NS04")).toBe("실패");
    },
  );

  it.each<readonly [string, () => Response | undefined]>([
    ["409", () => errorResponse("conflict")],
    ["202", () => undefined],
  ])(
    "요청 중 끼니를 바꾸면 늦게 온 재시도 응답(%s)은 안내도 재조회도 하지 않는다",
    async (_label, respond) => {
      const user = userEvent.setup();
      const { gate, arrived } = holdPost(RETRY_PATH, respond);
      const { requests } = recordApiRequests();
      renderRoute("/status");
      await waitForPhotoTable();
      await user.click(retryButton("NS04"));
      await arrived.promise;

      await user.click(screen.getByLabelText("아침"));
      await waitForStatus("NS02", "완료");
      await flushApiRequest();
      const seen = photoGets(requests).length;
      const response = waitForRetryResponse();
      gate.resolve();
      await response;
      await flushApiRequest();

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(photoGets(requests)).toHaveLength(seen);
    },
  );

  it("끼니를 바꾸면 이전 끼니의 재시도 안내를 지운다", async () => {
    const user = userEvent.setup();
    server.use(errorHandlers.retry("conflict"));
    renderRoute("/status");
    await waitForPhotoTable();
    await user.click(retryButton("NS04"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(screen.getByLabelText("아침"));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
