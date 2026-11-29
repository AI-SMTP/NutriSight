// 화면 ③ 섭취 추이 패널 테스트(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 섭취 추이).
// 차트 SVG는 jsdom에서 크기가 없어 자세히 검사하지 않는다. 같은 값의 표와 차트 데이터(`toTrendRows`)를 검사한다.
import { waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import type { DailyIntake, IntakeTrend } from "../../api/patients";
import { DEMO_DATE } from "../../mocks/fixtures";
import { server } from "../../mocks/server";
import {
  bump,
  doctorEvents,
  makePrescription,
  publishSystem,
  region,
  renderDoctor,
  resourceCounts,
  updateClinical,
} from "../../test/doctorScreen";
import { trendDay, trendOf } from "../../test/intakeTrend";
import { yMax } from "./IntakeTrendChart";
import { prescriptionDates, toTrendRows } from "./trendChartData";

const TITLE = "섭취 추이";
/** 화면 하루. 소수 섭취 %가 표에서 정수 %로 반올림되는지 보도록 80.4%·69.6%를 기본으로 둔다 */
function day(date: string, overrides: Partial<DailyIntake> = {}): DailyIntake {
  return trendDay(date, { energy_pct: 80.4, protein_pct: 69.6, ...overrides });
}

/** NS10 추이 응답을 `trend`로 덮는다 */
function useTrend(trend: IntakeTrend): void {
  server.use(http.get("/api/patients/NS10/intake", () => HttpResponse.json(trend)));
}

/** 표에서 그 날짜 행의 칸 글자(날짜 칸 제외): [열량, 단백질, 기록, 미기록, 금식, 처방] */
function rowCells(date: string): string[] {
  const header = within(region(TITLE)).getByRole("rowheader", { name: date });
  const row = header.closest("tr");
  if (row === null) throw new Error(`${date} 행이 없다`);
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent ?? "");
}

/** 표의 날짜 칸 목록(행 순서) */
function tableDates(): string[] {
  return within(region(TITLE))
    .getAllByRole("rowheader")
    .map((cell) => cell.textContent ?? "");
}

describe("화면 ③ 섭취 추이", () => {
  it("표는 날짜별 열량·단백질 %, 끼니 수, 처방 표시를 보이고 null 값은 '기록 없음'이다", async () => {
    useTrend(
      trendOf({
        days: [
          day("2026-11-25", { unrecorded_meals: 1, npo_meals: 1, recorded_meals: 1 }),
          day("2026-11-26"),
          day("2026-11-27", {
            energy_pct: null,
            protein_pct: null,
            energy_kcal: null,
            protein_g: null,
            recorded_meals: 0,
            unrecorded_meals: 3,
          }),
        ],
        prescriptions: [
          { prescription_id: "rx_a", confirmed_at: "2026-11-26T09:00:00.000000" },
          { prescription_id: "rx_b", confirmed_at: "2026-11-26T15:00:00.000000" },
        ],
      }),
    );
    await renderDoctor("/doctor/NS10", "NS10");

    const table = within(region(TITLE)).getByRole("table", { name: "날짜별 섭취 추이 표" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual(["날짜", "열량", "단백질", "기록", "미기록", "금식", "처방"]);
    expect(tableDates()).toEqual(["2026-11-25", "2026-11-26", "2026-11-27"]);
    expect(rowCells("2026-11-25")).toEqual(["80%", "70%", "1끼", "1끼", "1끼", ""]);
    expect(rowCells("2026-11-26")).toEqual(["80%", "70%", "3끼", "0끼", "0끼", "처방 확정 2건"]);
    expect(rowCells("2026-11-27")).toEqual(["기록 없음", "기록 없음", "0끼", "3끼", "0끼", ""]);
  });

  it("차트는 처방 확정 날짜를 접근 가능한 이름에 담는다", async () => {
    useTrend(
      trendOf({
        days: [day("2026-11-25"), day("2026-11-26")],
        prescriptions: [{ prescription_id: "rx_a", confirmed_at: "2026-11-26T09:00:00.000000" }],
      }),
    );
    await renderDoctor("/doctor/NS10", "NS10");

    const chart = within(region(TITLE)).getByRole("img");
    expect(chart).toHaveAccessibleName(/처방 확정 2026-11-26/);
  });

  it("발주 없는 날의 처방: days에 없는 D-1 처방 날은 표에 행이 생기고 '발주 없음'이며 처방 표시가 있다", async () => {
    const gap = trendOf({
      days: [day("2026-11-25"), day("2026-11-27")],
      prescriptions: [{ prescription_id: "rx_gap", confirmed_at: "2026-11-26T10:00:00.000000" }],
    });
    useTrend(gap);
    await renderDoctor("/doctor/NS10", "NS10");

    // (1) 표에 D-1 행이 생긴다
    expect(tableDates()).toEqual(["2026-11-25", "2026-11-26", "2026-11-27"]);
    // (2) 섭취·끼니 칸은 "발주 없음"이고 숫자를 지어내지 않는다
    const cells = rowCells("2026-11-26");
    const intakeAndMeals = cells.slice(0, 5);
    expect(intakeAndMeals).toEqual(Array<string>(5).fill("발주 없음"));
    expect(intakeAndMeals.join("")).not.toMatch(/\d/);
    // (3) 처방 칸에 처방 표시가 있고, 차트 처방 표시선 날짜에도 D-1이 있다
    expect(cells[5]).toBe("처방 확정");
    expect(prescriptionDates(toTrendRows(gap))).toContain("2026-11-26");
    expect(within(region(TITLE)).getByRole("img")).toHaveAccessibleName(/처방 확정 2026-11-26/);
  });

  it("기록할 날이 없으면 빈 안내를 보인다", async () => {
    useTrend(trendOf({}));
    await renderDoctor("/doctor/NS10", "NS10");

    expect(within(region(TITLE)).getByText("기간 안에 섭취 기록이 없습니다")).toBeInTheDocument();
    expect(within(region(TITLE)).queryByRole("table")).not.toBeInTheDocument();
  });

  it("prescription.confirmed 이벤트로 추이를 다시 읽어 새 처방 표시를 보인다", async () => {
    const { requests } = await renderDoctor("/doctor/NS10", "NS10");
    const before = resourceCounts(requests, "NS10");
    const marked = () => tableDates().filter((date) => rowCells(date)[5] !== "");
    const markedBefore = marked();
    // 새 처방은 모의 시연일(DEMO_DATE)에 확정한다. 이벤트 전에는 그날 처방 표시가 없어야 증가를 검증할 수 있다
    expect(markedBefore).not.toContain(DEMO_DATE);
    updateClinical((clinical) => ({
      prescriptions: [
        ...clinical.prescriptions,
        makePrescription({
          prescription_id: "rx_event",
          confirmed_at: `${DEMO_DATE}T12:50:00.000000`,
        }),
      ],
    }));

    publishSystem(doctorEvents.prescription("NS10"));

    await waitFor(() =>
      expect(resourceCounts(requests, "NS10")).toEqual(
        bump(before, ["prescriptions", "recommendation", "trend"]),
      ),
    );
    await waitFor(() => expect(marked()).toEqual([...markedBefore, DEMO_DATE]));
    expect(rowCells(DEMO_DATE)[5]).toMatch(/^처방 확정/);
  });
});

describe("섭취 추이 y축 위 끝", () => {
  it.each<[number, number]>([
    [80, 120],
    [121, 140],
    [140, 140],
    [-Infinity, 120],
    [Number.NaN, 120],
  ])("최댓값 %s → %s", (dataMax, expected) => {
    expect(yMax(dataMax)).toBe(expected);
  });
});
