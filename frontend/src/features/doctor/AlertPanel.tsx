/**
 * 경고 패널(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 경고): 수준, 부족 영양소, 영양소별 평균 %·최장 연속 부족 일수, 근거 기간,
 * 미기록 끼니 수. 제목은 "섭취 부족 위험"이고 "영양불량"이라는 말은 쓰지 않는다. 판정이 없으면 "판정 없음"이다.
 */
import type { Alert } from "../../api/patients";
import { Badge } from "../../components/Badge";
import mealStyles from "../shared/MealScreen.module.css";
import type { ResourcePanelState } from "../shared/ResourcePanel";
import { formatPct, formatPeriod } from "./doctorFormat";
import { DoctorPanel, Field } from "./DoctorPanel";
import styles from "./DoctorPage.module.css";
import { alertBadge, NO_ALERT_LABEL, NUTRIENT_LABELS } from "./labels";
import { DOCTOR_MESSAGES, PANEL_TITLES } from "./messages";

function AlertFields({ alert }: { alert: Alert }) {
  const badge = alertBadge(alert.level);
  const nutrients = alert.nutrients.map((n) => NUTRIENT_LABELS[n]).join(", ");
  return (
    <dl className={styles.fields}>
      <Field label="수준">
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </Field>
      <Field label="부족 영양소">{nutrients || DOCTOR_MESSAGES.none}</Field>
      <Field label="영양소별 평균">
        <ul className={styles.nutrientCells}>
          {alert.evidence.map((e) => (
            <li
              key={e.nutrient}
              className={styles.nutrientCell}
              data-short={alert.nutrients.includes(e.nutrient)}
            >
              <span className={styles.nutrientName}>{NUTRIENT_LABELS[e.nutrient]}</span>
              <span className={styles.nutrientPct}>{` 평균 ${formatPct(e.avg_pct)}`}</span>
              <span className={styles.nutrientStreak}>
                {` · 최장 연속 부족 ${e.low_days_streak}일`}
              </span>
            </li>
          ))}
        </ul>
      </Field>
      <Field label="근거 기간">{formatPeriod(alert.period_start, alert.period_end)}</Field>
      <Field label="미기록 끼니">{`${alert.unrecorded_meals}끼`}</Field>
    </dl>
  );
}

export function AlertPanel({ resource }: { resource: ResourcePanelState<Alert | null> }) {
  return (
    <DoctorPanel title={PANEL_TITLES.alert} resource={resource}>
      {(alert) =>
        alert === null ? (
          <p className={mealStyles.messageText}>{NO_ALERT_LABEL}</p>
        ) : (
          <AlertFields alert={alert} />
        )
      }
    </DoctorPanel>
  );
}
