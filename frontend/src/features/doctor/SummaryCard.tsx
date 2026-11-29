/**
 * 요약 카드(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 환자 상세): 성별·나이·키·최근 체중과 30일 변화·BMI·질환·식사 제한·투석 여부·
 * 현재 목표(열량·단백질·출처)·최근 평가. 값이 `null`(빈 목록·빈 문자열 포함)이면 "기록 없음"이다 (제안).
 * 환자 이름 옆 경고 수준 배지는 화면의 경고 판정 자원 값을 받는다(`alertLevel`). `undefined`(판정을 아직 못 읽음)면 배지가 없다.
 */
import type { AlertLevel, PatientDetail } from "../../api/patients";
import { Badge } from "../../components/Badge";
import type { ResourcePanelState } from "../shared/ResourcePanel";
import { formatDecimal } from "./doctorFormat";
import { DoctorPanel, Field } from "./DoctorPanel";
import styles from "./DoctorPage.module.css";
import {
  alertBadge,
  assessmentKindLabel,
  ckdLabel,
  SEX_LABELS,
  TARGET_SOURCE_LABELS,
} from "./labels";
import { DOCTOR_MESSAGES, PANEL_TITLES } from "./messages";

const { noRecord } = DOCTOR_MESSAGES;

function weightText({ latest_weight: weight }: PatientDetail): string {
  return weight === null
    ? noRecord
    : `${formatDecimal(weight.weight_kg)} kg (${weight.measured_on} 측정)`;
}

function weightChangeText({ weight_change_30d: change }: PatientDetail): string {
  return change === null
    ? noRecord
    : `${formatDecimal(change.kg, true)} kg (${formatDecimal(change.pct, true)}%)`;
}

function targetText({ target }: PatientDetail): string {
  const source = TARGET_SOURCE_LABELS[target.source];
  return `열량 ${target.energy_kcal} kcal · 단백질 ${target.protein_g} g · ${source}`;
}

function Assessments({ detail }: { detail: PatientDetail }) {
  if (detail.assessments.length === 0) return <>{noRecord}</>;
  return (
    <ul className={styles.plainList}>
      {detail.assessments.map((a) => (
        <li key={a.kind}>
          {`${assessmentKindLabel(a.kind)}: ${a.note ?? a.result ?? noRecord} (${a.assessed_on})`}
        </li>
      ))}
    </ul>
  );
}

/** 경고 수준. `null`은 판정 없음, `undefined`는 판정을 아직 못 읽음(배지 없음) */
type SummaryAlertLevel = AlertLevel | null | undefined;

function SummaryHead({
  detail,
  alertLevel,
}: {
  detail: PatientDetail;
  alertLevel: SummaryAlertLevel;
}) {
  const badge = alertLevel === undefined ? null : alertBadge(alertLevel);
  return (
    <div className={styles.summaryHead}>
      <h3 className={styles.subTitle}>
        {detail.room === null ? detail.display_name : `${detail.display_name} · ${detail.room}`}
      </h3>
      {badge !== null && <Badge tone={badge.tone}>{badge.label}</Badge>}
    </div>
  );
}

function SummaryFields({
  detail,
  alertLevel,
}: {
  detail: PatientDetail;
  alertLevel: SummaryAlertLevel;
}) {
  return (
    <>
      <SummaryHead detail={detail} alertLevel={alertLevel} />
      <dl className={`${styles.fields} ${styles.summaryFields}`}>
        <Field label="성별">{SEX_LABELS[detail.sex]}</Field>
        <Field label="나이">{`${detail.age}세`}</Field>
        <Field label="키">{detail.height_cm === null ? noRecord : `${detail.height_cm} cm`}</Field>
        <Field label="최근 체중">{weightText(detail)}</Field>
        <Field label="30일 변화">{weightChangeText(detail)}</Field>
        <Field label="BMI">{detail.bmi === null ? noRecord : formatDecimal(detail.bmi)}</Field>
        <Field label="질환">
          {detail.conditions.length === 0 ? noRecord : detail.conditions.join(", ")}
        </Field>
        <Field label="식사 제한">{detail.diet_restrictions || noRecord}</Field>
        <Field label="투석 여부">{ckdLabel(detail.ckd_dialysis)}</Field>
        <Field label="현재 목표">{targetText(detail)}</Field>
        <Field label="최근 평가">
          <Assessments detail={detail} />
        </Field>
      </dl>
    </>
  );
}

export interface SummaryCardProps {
  resource: ResourcePanelState<PatientDetail>;
  /** 이름 옆 배지의 경고 수준. 없으면(`undefined`) 배지를 그리지 않는다 */
  alertLevel?: AlertLevel | null;
}

export function SummaryCard({ resource, alertLevel }: SummaryCardProps) {
  return (
    <DoctorPanel title={PANEL_TITLES.summary} resource={resource}>
      {(detail) => <SummaryFields detail={detail} alertLevel={alertLevel} />}
    </DoctorPanel>
  );
}
