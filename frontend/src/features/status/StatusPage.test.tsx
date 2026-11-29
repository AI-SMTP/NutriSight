// 화면 ④ 시스템 처리 상태 테스트(`docs/specs/frontend-doctor-status.md` '조회 규칙'·'SSE 구독과 재조회 대상'·'처리 상태 화면', 시스템 구조 4절 "화면 ④ 표시").
// 기본 MSW 핸들러와 픽스처를 쓴다. 점심: NS02·NS07·NS10 완료, NS04 분석 중(섭취 추정), NS05 판단 불가,
// NS09 대기 중, NS06은 전량 거부라 사진 없음. 저녁: 사진 없음(기준 사진도 없음).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";

import { mealPlanId, recordStaffZero } from "../../api/provisional";
import type { SystemEvent } from "../../api/systemEvents";
import { eventBus } from "../../mocks/eventBus";
import { DEMO_DATE, mealOrderId } from "../../mocks/fixtures";
import { errorHandlers } from "../../mocks/errorHandlers";
import { acceptPostPhoto, findPhoto } from "../../mocks/operations";
import { postPhotoEvent } from "../../mocks/pipeline";
import { currentMockRuntime } from "../../mocks/runtime";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { deferred } from "../../test/deferred";
import { recordApiRequests } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import { createMockConnect } from "../../test/mockConnect";
import { renderRoute } from "../../test/renderRoute";
import {
  cellOf,
  currentRows,
  dataRows,
  localTime,
  overridePhotoList,
  patchRow,
  photoGets,
  photoRow,
  publishSystem,
  queryPhotoRow,
  statusText,
  useStatusScreenEnv,
  waitForPhotoTable,
  waitForStatus,
} from "../../test/statusScreen";
import { formatClock } from "../../lib/format";

const LUNCH_PLAN = mealPlanId(DEMO_DATE, "lunch");
const OTHER_DATE = "2026-11-26";
const TRACEBACK = "intake: Traceback (most recent call last): File app.py, line 3 secret";
const COMMON_GUIDE = "처리 중 오류가 났습니다. 재시도하면 섭취 추정부터 다시 합니다.";

function photoEvent(mealPlan: string, status: "queued" | "done" = "queued"): SystemEvent {
  return {
    name: "photo.status_changed",
    data: {
      photo_id: "fx_lunch_NS09",
      patient_id: "NS09",
      meal_plan_id: mealPlan,
      meal_order_id: mealOrderId("NS09", DEMO_DATE, "lunch"),
      status,
      stage: null,
      at: "2026-11-27T12:55:00+09:00",
    },
  };
}

function intakeEvent(date: string): SystemEvent {
  return {
    name: "intake.updated",
    data: {
      patient_id: "NS02",
      meal_order_id: mealOrderId("NS02", date, "lunch"),
      date,
      at: "2026-11-27T12:55:00+09:00",
    },
  };
}

/** 첫 `open`을 보내고 그 재조회가 끝날 때까지 기다린다 */
async function openAndSettle(
  mock: ReturnType<typeof createMockConnect>,
  requests: readonly string[],
) {
  const before = photoGets(requests).length;
  act(() => mock.open());
  await waitFor(() => expect(photoGets(requests)).toHaveLength(before + 1));
  await flushApiRequest();
}

/**
 * 요청 기록 → 모의 연결로 화면 그리기 → `ready`(첫 목록 표시) → 첫 `open` 재조회 완료까지 준비한다.
 * `seen`은 그 시점의 사진 목록 조회 수다. 응답 덮어쓰기(`overridePhotoList`)는 이보다 먼저 부른다.
 */
async function renderConnected(ready: () => Promise<unknown> = waitForPhotoTable) {
  const { requests } = recordApiRequests();
  const mock = createMockConnect();
  renderRoute("/status", mock.connect);
  await ready();
  await openAndSettle(mock, requests);
  return { requests, mock, seen: photoGets(requests).length };
}

describe("화면 ④ 선택과 사진 목록", () => {
  useStatusScreenEnv(() => localTime(12, 0));

  it("기본값은 시연일과 지금 시각의 끼니이고, 그 끼니의 현재 식후 사진을 환자 순으로 보인다", async () => {
    renderRoute("/status");
    await waitForPhotoTable();

    expect(screen.getByLabelText<HTMLInputElement>("날짜")).toHaveValue(DEMO_DATE);
    expect(screen.getByLabelText("점심")).toBeChecked();
    expect(
      dataRows().map((row) => row.querySelector("[data-column=patient]")?.textContent),
    ).toEqual(["NS02", "NS04", "NS05", "NS07", "NS09", "NS10"].map((id) => `${id}${id}`));
  });

  it("상태·단계(분석 중일 때만)·결과(완료일 때만)·시각을 보인다", async () => {
    renderRoute("/status");
    await waitForPhotoTable();

    expect(statusText("NS04")).toBe("분석 중");
    const stage = within(cellOf("NS04", "stage")).getByRole("list", { name: "처리 단계" });
    expect(within(stage).getByText("섭취 추정")).toHaveAttribute("aria-current", "step");
    expect(within(stage).getByText("영양 계산")).not.toHaveAttribute("aria-current");
    expect(cellOf("NS04", "outcome")).toBeEmptyDOMElement();

    expect(statusText("NS02")).toBe("완료");
    expect(cellOf("NS02", "outcome")).toHaveTextContent("변화 없음");
    expect(cellOf("NS02", "stage")).toBeEmptyDOMElement();

    expect(statusText("NS05")).toBe("판단 불가");
    expect(statusText("NS09")).toBe("대기 중");
    expect(cellOf("NS09", "time")).toHaveTextContent(
      `업로드 ${formatClock("2026-11-27T12:49:00+09:00")}`,
    );
    expect(cellOf("NS09", "time")).toHaveTextContent(
      `갱신 ${formatClock("2026-11-27T12:49:00+09:00")}`,
    );
    expect(within(photoRow("NS09")).queryByRole("button")).not.toBeInTheDocument();
  });

  it("상태 칸 문구를 상태별 tone 배지로 보인다", async () => {
    renderRoute("/status");
    await waitForPhotoTable();

    const toneOf = (patientId: string) =>
      within(photoRow(patientId)).getByTestId("status-label").querySelector("[data-tone]");
    expect(toneOf("NS02")).toHaveAttribute("data-tone", "primary");
    expect(toneOf("NS04")).toHaveAttribute("data-tone", "accent");
    expect(toneOf("NS05")).toHaveAttribute("data-tone", "caution");
    expect(toneOf("NS09")).toHaveAttribute("data-tone", "neutral");
    expect(toneOf("NS02")).toHaveTextContent("완료");
  });

  it("상태 7종을 시스템 구조 4절의 문구로 보인다", async () => {
    const statuses = [
      "uploaded",
      "waiting_baseline",
      "queued",
      "analyzing",
      "done",
      "not_determinable",
      "failed",
    ] as const;
    overridePhotoList(() =>
      currentRows()
        .slice(0, 6)
        .concat({ ...currentRows()[0]!, patient_id: "NS08", display_name: "NS08", photo_id: "p8" })
        .map((row, index) => ({ ...row, status: statuses[index]!, stage: "intake" as const })),
    );
    renderRoute("/status");
    await waitForPhotoTable();

    expect(dataRows().map((row) => within(row).getByTestId("status-label").textContent)).toEqual([
      "업로드됨",
      "기준 사진 대기",
      "대기 중",
      "분석 중",
      "완료",
      "판단 불가",
      "실패",
    ]);
  });

  it("실패 사진의 오류 원문은 접힌 '상세' 안에만 있고 기본 표시에는 단계 이름과 공통 안내만 보인다", async () => {
    mockState.reset({
      photos: { fx_lunch_NS04: { status: "failed", stage: null, error: TRACEBACK } },
    });
    renderRoute("/status");
    await waitForPhotoTable();

    const cell = cellOf("NS04", "error");
    const details = within(cell).getByText("상세").closest("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    expect(within(cell).getByText(TRACEBACK)).not.toBeVisible();
    expect(details).toContainElement(within(cell).getByText(TRACEBACK));
    // details를 뺀 기본 표시
    const visible = cell.cloneNode(true) as HTMLElement;
    visible.querySelector("details")?.remove();
    expect(visible.textContent).toBe(`섭취 추정${COMMON_GUIDE}`);
    expect(visible.textContent).not.toContain("Traceback");
    expect(statusText("NS04")).toBe("실패");
  });

  it("오류 앞부분의 단계를 알 수 없으면 '알 수 없는 단계'로 보인다", async () => {
    mockState.reset({
      photos: { fx_lunch_NS04: { status: "failed", stage: null, error: "boom" } },
    });
    renderRoute("/status");
    await waitForPhotoTable();

    expect(cellOf("NS04", "error")).toHaveTextContent(`알 수 없는 단계${COMMON_GUIDE}`);
  });

  it("사진이 0건인 끼니는 '이 끼니에 올라온 식후 사진이 없습니다'다", async () => {
    const user = userEvent.setup();
    renderRoute("/status");
    await waitForPhotoTable();

    await user.click(screen.getByLabelText("저녁"));

    expect(await screen.findByText("이 끼니에 올라온 식후 사진이 없습니다")).toBeInTheDocument();
  });

  it("404면 '이 날짜·끼니의 배식 계획이 없습니다'다", async () => {
    server.use(errorHandlers.photos("not_found"));
    renderRoute("/status");

    expect(await screen.findByText("이 날짜·끼니의 배식 계획이 없습니다")).toBeInTheDocument();
  });

  it("날짜를 바꾸면 그 날짜로 다시 읽는다(비우면 유지, 배식 계획이 없으면 404 안내)", async () => {
    const seen: string[] = [];
    server.use(
      http.get("/api/photos", ({ request }) => {
        seen.push(new URL(request.url).search);
        return undefined;
      }),
    );
    renderRoute("/status");
    await waitForPhotoTable();

    const date = screen.getByLabelText<HTMLInputElement>("날짜");
    fireEvent.change(date, { target: { value: "" } });
    expect(date).toHaveValue(DEMO_DATE);
    fireEvent.change(date, { target: { value: OTHER_DATE } });

    expect(await screen.findByText("이 날짜·끼니의 배식 계획이 없습니다")).toBeInTheDocument();
    expect(seen).toContain(`?date=${OTHER_DATE}&meal=lunch`);
  });

  it("목록을 읽지 못하면 연결 실패 안내와 '다시 시도'를 보인다", async () => {
    const user = userEvent.setup();
    server.use(errorHandlers.photos("network"));
    renderRoute("/status");

    expect(await screen.findByText("서버에 연결할 수 없습니다")).toBeInTheDocument();
    server.resetHandlers();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitForPhotoTable();
  });

  it("시연일을 읽지 못하면 화면 ①②와 같은 안내와 '다시 시도'를 보인다", async () => {
    const user = userEvent.setup();
    server.use(errorHandlers.meta("server"));
    renderRoute("/status");

    expect(await screen.findByText("시연일을 불러오지 못했습니다")).toBeInTheDocument();
    server.resetHandlers();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitForPhotoTable();
  });

  it("끼니를 바꾸면 이전 끼니의 행이 새 응답을 기다리지 않고 같은 렌더에서 사라진다", async () => {
    const user = userEvent.setup();
    renderRoute("/status");
    await waitForPhotoTable();
    const gate = deferred<void>();
    server.use(
      http.get("/api/photos", async () => {
        await gate.promise;
        return undefined;
      }),
    );

    await user.click(screen.getByLabelText("아침"));

    expect(queryPhotoRow("NS04")).toBeNull();
    expect(screen.getByText("불러오는 중…")).toBeInTheDocument();
    gate.resolve();
    await waitForStatus("NS02", "완료");
    expect(queryPhotoRow("NS03")).toBeNull();
  });

  it.each([
    ["done", null, "완료", "경고 상승"],
    ["analyzing", "recommendation", "분석 중", ""],
  ] as const)(
    "중간 전이 없이 intake → %s(%s)로 바로 바뀌어도 올바르게 보인다",
    async (status, stage, label, outcome) => {
      let rows = currentRows();
      overridePhotoList(() => rows);
      // open 재조회까지 끝낸 뒤 응답을 바꿔, 바뀐 행이 이벤트 재조회로만 보이게 한다
      const { requests, seen } = await renderConnected();
      expect(statusText("NS04")).toBe("분석 중");

      rows = patchRow(rows, "NS04", {
        status,
        stage,
        outcome: status === "done" ? "warning_raised" : null,
      });
      publishSystem(photoEvent(LUNCH_PLAN));

      // 분석 중 → 분석 중(처방 추천)은 상태 문구가 같으므로 단계 표시까지 기다린다
      await waitFor(() => {
        expect(statusText("NS04")).toBe(label);
        if (stage === "recommendation") {
          expect(within(cellOf("NS04", "stage")).getByText("처방 추천")).toHaveAttribute(
            "aria-current",
            "step",
          );
        } else {
          expect(cellOf("NS04", "stage")).toBeEmptyDOMElement();
        }
      });
      expect(cellOf("NS04", "outcome")).toHaveTextContent(outcome);
      expect(photoGets(requests)).toHaveLength(seen + 1);
      // 지난 단계(섭취 추정)는 지금 단계로 보이지 않는다
      const intake = within(cellOf("NS04", "stage")).queryByText("섭취 추정");
      expect(intake?.getAttribute("aria-current") ?? null).toBeNull();
    },
  );
});

describe("화면 ④ SSE 재조회", () => {
  useStatusScreenEnv(() => localTime(12, 0));

  it("첫 연결 open에서 목록을 다시 읽는다", async () => {
    const { requests } = recordApiRequests();
    const mock = createMockConnect();
    renderRoute("/status", mock.connect);
    await waitForPhotoTable();
    await flushApiRequest();
    expect(photoGets(requests)).toHaveLength(1);

    act(() => mock.open());

    await waitFor(() => expect(photoGets(requests)).toHaveLength(2));
  });

  it("재연결 open에서 놓친 변경을 다시 읽는다", async () => {
    const { requests, mock, seen } = await renderConnected();

    // 끊긴 동안 NS09가 끝났고 그 이벤트를 화면이 놓친다
    mock.disconnect();
    mockState.update((state) => ({
      ...state,
      photos: state.photos.map((p) =>
        p.photo_id === "fx_lunch_NS09"
          ? { ...p, status: "done", stage: "alert", outcome: "warning_raised" }
          : p,
      ),
    }));
    act(() => {
      const state = mockState.get();
      eventBus.publish(postPhotoEvent(state, findPhoto(state, "fx_lunch_NS09")!, "t"));
    });
    await flushApiRequest();
    expect(photoGets(requests)).toHaveLength(seen);
    expect(statusText("NS09")).toBe("대기 중");

    act(() => mock.open());

    await waitForStatus("NS09", "완료");
    expect(cellOf("NS09", "outcome")).toHaveTextContent("경고 상승");
    expect(photoGets(requests)).toHaveLength(seen + 1);
  });

  it.each<{ label: string; event: SystemEvent; extra: number }>([
    {
      label: "다른 계획 ID의 사진 이벤트",
      event: photoEvent(mealPlanId(DEMO_DATE, "dinner")),
      extra: 0,
    },
    {
      label: "다른 날짜 같은 끼니의 사진 이벤트",
      event: photoEvent(mealPlanId(OTHER_DATE, "lunch")),
      extra: 0,
    },
    { label: "같은 계획 ID의 사진 이벤트", event: photoEvent(LUNCH_PLAN), extra: 1 },
    { label: "다른 날짜의 intake.updated", event: intakeEvent(OTHER_DATE), extra: 0 },
    { label: "같은 날짜의 intake.updated", event: intakeEvent(DEMO_DATE), extra: 1 },
    {
      label: "alert.changed",
      event: {
        name: "alert.changed",
        data: {
          patient_id: "NS02",
          alert_id: "a",
          level: "warning",
          previous_level: null,
          at: "t",
        },
      },
      extra: 0,
    },
  ])("$label → 사진 목록 재조회 $extra 건", async ({ event, extra }) => {
    const { requests, seen } = await renderConnected();

    publishSystem(event);
    // 뒤이어 양성 이벤트를 보낸다. 요청은 받은 순서대로 나가므로 그 재조회가 기록된 시점에는 앞 이벤트의
    // 재조회(있다면)도 이미 기록돼 있다
    publishSystem(photoEvent(LUNCH_PLAN));
    await waitFor(() => expect(photoGets(requests).length).toBeGreaterThanOrEqual(seen + 1));
    await flushApiRequest();

    expect(photoGets(requests)).toHaveLength(seen + extra + 1);
  });

  it("사진이 0건인 끼니(저녁)에서 첫 업로드 이벤트로 행이 생긴다", async () => {
    vi.setSystemTime(localTime(18, 0));
    const { requests, seen } = await renderConnected(() =>
      screen.findByText("이 끼니에 올라온 식후 사진이 없습니다"),
    );

    let photoId = "";
    mockState.update((state) => {
      const accepted = acceptPostPhoto(state, {
        patientId: "NS03",
        date: DEMO_DATE,
        meal: "dinner",
        now: "2026-11-27T17:40:00+09:00",
      });
      if (!accepted.ok) throw new Error("업로드 준비 실패");
      photoId = accepted.value.photo_id;
      return accepted.state;
    });
    act(() => currentMockRuntime().photoAccepted(photoId));

    await waitForStatus("NS03", "기준 사진 대기");
    expect(dataRows()).toHaveLength(1);
    expect(photoGets(requests)).toHaveLength(seen + 1);
  });

  it("판단 불가 사진(점심 NS05)은 전량 기록 뒤 intake.updated로 목록에서 빠진다", async () => {
    const { requests, seen } = await renderConnected();
    expect(statusText("NS05")).toBe("판단 불가");

    await act(() => recordStaffZero(mealOrderId("NS05", DEMO_DATE, "lunch"), "refused"));

    await waitFor(() => expect(queryPhotoRow("NS05")).toBeNull());
    expect(queryPhotoRow("NS04")).not.toBeNull();
    expect(photoGets(requests)).toHaveLength(seen + 1);
  });
});
