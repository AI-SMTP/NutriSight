/**
 * 섭취 추이 선 그래프(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 섭취 추이): 열량·단백질 목표 대비 %, 100% 기준선, 처방 확정 날짜 표시선.
 *
 * - x축은 `toTrendRows`의 날짜 축이다. 값이 `null`인 날(기록 없음·발주 없음)은 선을 끊는다(`connectNulls={false}`).
 * - 발주가 없는 처방 날도 축에 있으므로 그 날짜에 처방 표시선이 그려진다.
 * - 색은 tokens.css 변수 이름을 그대로 넘긴다. 같은 값은 옆의 표에도 있으므로 차트는 요약 이름(`role="img"`)만 둔다.
 * - `recharts`는 화면 ③ lazy 청크 안에서만 불러온다(`check:bundle`의 `--forbid-eager`).
 */
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatPct } from "./doctorFormat";
import styles from "./IntakeTrend.module.css";
import { NUTRIENT_LABELS } from "./labels";
import { DOCTOR_MESSAGES } from "./messages";
import { prescriptionDates, type TrendRow } from "./trendChartData";

const CHART_HEIGHT_PX = 240;
/** 100% 기준선이 늘 보이도록 y축 위 끝을 이 값 이상으로 둔다 */
const MIN_Y_MAX_PCT = 120;
const Y_STEP_PCT = 20;
const MARGIN = { top: 8, right: 16, bottom: 0, left: 0 };
const TICK = { fill: "var(--color-text-muted)", fontSize: 12 };

/** y축 위 끝: 최댓값을 20 단위로 올린 값과 120 중 큰 값. 값이 모두 `null`이라 최댓값이 유한하지 않으면 120 */
export function yMax(dataMax: number): number {
  if (!Number.isFinite(dataMax)) return MIN_Y_MAX_PCT;
  return Math.max(MIN_Y_MAX_PCT, Math.ceil(dataMax / Y_STEP_PCT) * Y_STEP_PCT);
}

/** Tooltip 값은 표와 같은 정수 % 표기로 보인다 */
function tooltipValue(value: unknown): string {
  return formatPct(typeof value === "number" ? value : null);
}

/** `YYYY-MM-DD` → `MM-DD` */
function shortDate(date: string): string {
  return date.slice(5);
}

/** 차트 요약 이름. 처방 확정 날짜를 담는다 */
function chartLabel(dates: readonly string[]): string {
  const marks = dates.length === 0 ? DOCTOR_MESSAGES.none : dates.join(", ");
  return `${NUTRIENT_LABELS.energy}·${NUTRIENT_LABELS.protein} 목표 대비 % 추이(100% 기준선). ${DOCTOR_MESSAGES.prescriptionMark} ${marks}`;
}

export function IntakeTrendChart({ rows }: { rows: TrendRow[] }) {
  const marks = prescriptionDates(rows);
  return (
    <div role="img" aria-label={chartLabel(marks)} className={styles.chart}>
      <ResponsiveContainer width="100%" height={CHART_HEIGHT_PX}>
        <LineChart data={rows} margin={MARGIN}>
          <CartesianGrid stroke="var(--color-line)" vertical={false} />
          <XAxis dataKey="date" tickFormatter={shortDate} tick={TICK} />
          <YAxis domain={[0, yMax]} unit="%" tick={TICK} width={48} />
          <Tooltip formatter={tooltipValue} />
          <Legend />
          <ReferenceLine y={100} stroke="var(--color-chart-baseline)" strokeDasharray="4 4" />
          {marks.map((date) => (
            <ReferenceLine key={date} x={date} stroke="var(--color-chart-prescription)" />
          ))}
          <Line
            type="linear"
            dataKey="energyPct"
            name={NUTRIENT_LABELS.energy}
            stroke="var(--color-chart-energy)"
            strokeWidth={2}
            connectNulls={false}
          />
          <Line
            type="linear"
            dataKey="proteinPct"
            name={NUTRIENT_LABELS.protein}
            stroke="var(--color-chart-protein)"
            strokeWidth={2}
            strokeDasharray="6 4"
            connectNulls={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
