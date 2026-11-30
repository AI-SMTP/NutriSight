/**
 * 섭취 추이 차트·표가 함께 쓰는 행 변환(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 섭취 추이).
 *
 * - API의 `days`는 기간 안에서 발주가 있는 날만 담는다(`docs/specs/patient-recommendation-api.md` '일별 섭취 규칙').
 * - `prescriptions`는 발주 유무와 관계없이 기간 안의 처방 확정 시점을 담는다. 그래서 처방 날짜가 `days`에 없을 수 있다.
 * - 날짜 축 = `days`의 날짜 ∪ 기간 안 처방 확정 날짜(`confirmed_at` 앞 10자). 오래된 날부터, 중복 없이.
 * - `days`에 없는 처방 날은 `hasOrders = false`이고 섭취 %·끼니 수가 모두 `null`이다. 값을 지어내지 않는다.
 */
import type { IntakeTrend } from "../../api/patients";

export interface TrendRow {
  /** `YYYY-MM-DD` */
  date: string;
  /** 그날 발주가 있는지(`days`에 있는 날) */
  hasOrders: boolean;
  energyPct: number | null;
  proteinPct: number | null;
  recordedMeals: number | null;
  unrecordedMeals: number | null;
  npoMeals: number | null;
  /** 그날 확정된 처방 ID(확정 시각 순). 없으면 빈 배열 */
  prescriptionIds: readonly string[];
}

/** 기간 안 처방 확정 날짜(`confirmed_at` 앞 10자) → 그날 처방 ID 목록(확정 시각 순). 기간 밖 처방은 뺀다 */
function prescriptionsByDate(trend: IntakeTrend): ReadonlyMap<string, readonly string[]> {
  const byDate = new Map<string, string[]>();
  for (const mark of trend.prescriptions) {
    const date = mark.confirmed_at.slice(0, 10);
    if (date < trend.period_start || date > trend.period_end) continue;
    byDate.set(date, [...(byDate.get(date) ?? []), mark.prescription_id]);
  }
  return byDate;
}

/** 차트 x축과 표의 행. 입력은 고치지 않는다 */
export function toTrendRows(trend: IntakeTrend): TrendRow[] {
  const marks = prescriptionsByDate(trend);
  const days = new Map(trend.days.map((d) => [d.date, d] as const));
  const dates = [...new Set([...days.keys(), ...marks.keys()])].sort();
  return dates.map((date) => {
    const day = days.get(date);
    return {
      date,
      hasOrders: day !== undefined,
      energyPct: day?.energy_pct ?? null,
      proteinPct: day?.protein_pct ?? null,
      recordedMeals: day?.recorded_meals ?? null,
      unrecordedMeals: day?.unrecorded_meals ?? null,
      npoMeals: day?.npo_meals ?? null,
      prescriptionIds: marks.get(date) ?? [],
    };
  });
}

/** 처방 표시선을 그릴 날짜(행 순서) */
export function prescriptionDates(rows: readonly TrendRow[]): string[] {
  return rows.filter((r) => r.prescriptionIds.length > 0).map((r) => r.date);
}
