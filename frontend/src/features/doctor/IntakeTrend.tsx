/**
 * 섭취 추이 패널(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 섭취 추이): 선 그래프와 같은 값의 날짜별 표.
 *
 * - 행은 `toTrendRows`와 같다. 발주가 있는 날의 `null` 값은 "기록 없음"이다.
 * - 발주가 없는 처방 날(`hasOrders = false`)은 섭취 %·끼니 수 칸에 "발주 없음"을 보이고 처방 칸에 처방 표시를 둔다.
 *   섭취량이나 끼니 수를 지어내지 않는다.
 * - 이 패널은 `DoctorPage`(lazy 청크)에서만 불러온다.
 */
import { useMemo } from "react";

import type { IntakeTrend as IntakeTrendData } from "../../api/patients";
import mealStyles from "../shared/MealScreen.module.css";
import type { ResourcePanelState } from "../shared/ResourcePanel";
import { formatPct } from "./doctorFormat";
import { DoctorPanel } from "./DoctorPanel";
import styles from "./IntakeTrend.module.css";
import { IntakeTrendChart } from "./IntakeTrendChart";
import { NUTRIENT_LABELS } from "./labels";
import { DOCTOR_MESSAGES, PANEL_TITLES, TREND_COLUMNS } from "./messages";
import { toTrendRows, type TrendRow } from "./trendChartData";

/** 표 열 정의. 머리글과 칸 글자를 한곳에서 짝짓는다(날짜 칸은 행 머리글이라 따로 그린다) */
const INTAKE_COLUMNS: readonly { header: string; cell: (row: TrendRow) => string }[] = [
  { header: NUTRIENT_LABELS.energy, cell: (row) => formatPct(row.energyPct) },
  { header: NUTRIENT_LABELS.protein, cell: (row) => formatPct(row.proteinPct) },
  { header: TREND_COLUMNS.recorded, cell: (row) => mealsText(row.recordedMeals) },
  { header: TREND_COLUMNS.unrecorded, cell: (row) => mealsText(row.unrecordedMeals) },
  { header: TREND_COLUMNS.npo, cell: (row) => mealsText(row.npoMeals) },
];

function mealsText(count: number | null): string {
  return count === null ? DOCTOR_MESSAGES.noRecord : `${count}끼`;
}

/** 처방 표시: 없으면 빈 칸, 1건은 "처방 확정", 여러 건은 건수를 붙인다 */
function prescriptionCell(ids: readonly string[]): string {
  if (ids.length === 0) return "";
  const mark = DOCTOR_MESSAGES.prescriptionMark;
  return ids.length === 1 ? mark : `${mark} ${ids.length}건`;
}

/** 날짜 칸을 뺀 칸 글자. 발주가 없는 날은 섭취 %·끼니 수 칸이 모두 "발주 없음"이다 */
function rowCells(row: TrendRow): string[] {
  const intake = INTAKE_COLUMNS.map((column) =>
    row.hasOrders ? column.cell(row) : DOCTOR_MESSAGES.noOrders,
  );
  return [...intake, prescriptionCell(row.prescriptionIds)];
}

const HEADERS = [
  TREND_COLUMNS.date,
  ...INTAKE_COLUMNS.map((column) => column.header),
  TREND_COLUMNS.prescription,
];

function TrendTableRow({ row }: { row: TrendRow }) {
  return (
    <tr>
      <th scope="row" className={`${styles.cell} ${styles.dateCell}`}>
        {row.date}
      </th>
      {rowCells(row).map((text, i) => (
        <td key={HEADERS[i + 1]} className={styles.cell}>
          {text}
        </td>
      ))}
    </tr>
  );
}

function TrendTable({ rows }: { rows: TrendRow[] }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} aria-label={DOCTOR_MESSAGES.trendTable}>
        <thead>
          <tr>
            {HEADERS.map((name, i) => (
              <th
                key={name}
                scope="col"
                className={`${styles.cell} ${styles.headCell} ${i === 0 ? styles.dateCell : ""}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <TrendTableRow key={row.date} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TrendBody({ trend }: { trend: IntakeTrendData }) {
  // 다른 패널의 재조회로 다시 렌더될 때 같은 응답이면 행 배열 참조를 유지해 차트 재계산을 줄인다
  const rows = useMemo(() => toTrendRows(trend), [trend]);
  if (rows.length === 0) return <p className={mealStyles.messageText}>{DOCTOR_MESSAGES.noTrend}</p>;
  return (
    <>
      <IntakeTrendChart rows={rows} />
      <TrendTable rows={rows} />
    </>
  );
}

export function IntakeTrend({ resource }: { resource: ResourcePanelState<IntakeTrendData> }) {
  return (
    <DoctorPanel title={PANEL_TITLES.trend} resource={resource}>
      {(trend) => <TrendBody trend={trend} />}
    </DoctorPanel>
  );
}
