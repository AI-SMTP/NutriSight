// 섭취 추이 차트·표 데이터 변환(`toTrendRows`) 테스트(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 섭취 추이).
// API의 `days`는 발주가 있는 날만 담고, `prescriptions`는 발주와 관계없이 기간 안 처방 확정 시점을 담는다.
import { trendDay as day, trendOf as trend } from "../../test/intakeTrend";
import { prescriptionDates, toTrendRows, type TrendRow } from "./trendChartData";

const mark = (prescription_id: string, confirmed_at: string) => ({ prescription_id, confirmed_at });

describe("toTrendRows", () => {
  it("days만 있으면 날짜순 행을 만들고 섭취 %·끼니 수를 그대로 옮긴다", () => {
    const rows = toTrendRows(
      trend({
        days: [
          day("2026-11-25", { energy_pct: 55.5, protein_pct: 40, unrecorded_meals: 1 }),
          day("2026-11-26", { npo_meals: 1, recorded_meals: 2 }),
        ],
      }),
    );

    expect(rows).toEqual<TrendRow[]>([
      {
        date: "2026-11-25",
        hasOrders: true,
        energyPct: 55.5,
        proteinPct: 40,
        recordedMeals: 3,
        unrecordedMeals: 1,
        npoMeals: 0,
        prescriptionIds: [],
      },
      {
        date: "2026-11-26",
        hasOrders: true,
        energyPct: 80,
        proteinPct: 70,
        recordedMeals: 2,
        unrecordedMeals: 0,
        npoMeals: 1,
        prescriptionIds: [],
      },
    ]);
  });

  it("섭취 %가 null인 날은 null 그대로 둔다(발주는 있음)", () => {
    const [row] = toTrendRows(
      trend({
        days: [
          day("2026-11-27", {
            energy_pct: null,
            protein_pct: null,
            energy_kcal: null,
            protein_g: null,
            recorded_meals: 0,
            unrecorded_meals: 3,
          }),
        ],
      }),
    );

    expect(row).toMatchObject({
      date: "2026-11-27",
      hasOrders: true,
      energyPct: null,
      proteinPct: null,
      recordedMeals: 0,
      unrecordedMeals: 3,
    });
  });

  it("같은 날 처방 두 건은 한 행에 처방 ID 2개로 합친다", () => {
    const rows = toTrendRows(
      trend({
        days: [day("2026-11-26")],
        prescriptions: [
          mark("rx_a", "2026-11-26T09:00:00.000000"),
          mark("rx_b", "2026-11-26T15:30:00.000000"),
        ],
      }),
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.prescriptionIds).toEqual(["rx_a", "rx_b"]);
    expect(rows[0]?.hasOrders).toBe(true);
  });

  it("발주 없는 날의 처방: days가 [D-2, D]이고 처방이 D-1이면 D-1 행이 생기고 섭취 %·끼니 수는 null이다", () => {
    const rows = toTrendRows(
      trend({
        days: [day("2026-11-25"), day("2026-11-27")],
        prescriptions: [mark("rx_gap", "2026-11-26T10:00:00.000000")],
      }),
    );

    // (1) 날짜 축에 D-1 행이 생긴다
    expect(rows.map((r) => r.date)).toEqual(["2026-11-25", "2026-11-26", "2026-11-27"]);
    // (2) 발주가 없으므로 값을 지어내지 않는다
    expect(rows[1]).toEqual<TrendRow>({
      date: "2026-11-26",
      hasOrders: false,
      energyPct: null,
      proteinPct: null,
      recordedMeals: null,
      unrecordedMeals: null,
      npoMeals: null,
      prescriptionIds: ["rx_gap"],
    });
    // (3) 처방 표시선 날짜에 D-1이 있다
    expect(prescriptionDates(rows)).toEqual(["2026-11-26"]);
  });

  it("기간 밖 처방 날짜는 축에 넣지 않는다", () => {
    const rows = toTrendRows(
      trend({
        days: [day("2026-11-20")],
        prescriptions: [
          mark("rx_before", "2026-11-13T23:59:00.000000"),
          mark("rx_first", "2026-11-14T00:00:00.000000"),
          mark("rx_last", "2026-11-27T18:00:00.000000"),
          mark("rx_after", "2026-11-28T08:00:00.000000"),
        ],
      }),
    );

    expect(rows.map((r) => r.date)).toEqual(["2026-11-14", "2026-11-20", "2026-11-27"]);
    expect(rows.flatMap((r) => r.prescriptionIds)).toEqual(["rx_first", "rx_last"]);
  });

  it("days와 처방이 모두 비면 빈 배열이다", () => {
    expect(toTrendRows(trend())).toEqual([]);
  });

  it("입력을 고치지 않는다", () => {
    const input = trend({
      days: [day("2026-11-27"), day("2026-11-25")],
      prescriptions: [mark("rx_a", "2026-11-26T10:00:00.000000")],
    });
    const snapshot = structuredClone(input);

    const rows = toTrendRows(input);

    expect(input).toEqual(snapshot);
    // 서버 순서와 관계없이 오래된 날부터 정렬한다
    expect(rows.map((r) => r.date)).toEqual(["2026-11-25", "2026-11-26", "2026-11-27"]);
  });
});
