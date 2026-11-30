/**
 * 화면 ③ 환자 목록(`docs/specs/frontend-doctor-status.md` '라우트와 레이아웃'·'조회 규칙'). 행은 이름·병실·경고 배지(`none` 정상 / `caution` 주의 / `warning` 경고 /
 * `null` 판정 없음)이고, 환자별 주소(`doctorPatientPath`)로 가는 링크다. 고른 환자는 `aria-current="page"`다.
 *
 * 영역 이름 "환자 목록"은 `/doctor`와 `/doctor/:patientId` 사이를 오가도 같은 노드로 남는다
 * (`eventsRouting.test.tsx` '화면 ③ 환자 전환'). 목록의 404는 환자 안내가 아니라 패널 기본 안내다.
 */
import { Link } from "react-router";

import type { PatientListItem } from "../../api/patients";
import { doctorPatientPath } from "../../app/screens";
import { Badge } from "../../components/Badge";
import mealStyles from "../shared/MealScreen.module.css";
import { RESOURCE_MESSAGES, type ResourcePanelState } from "../shared/ResourcePanel";
import { DoctorPanel } from "./DoctorPanel";
import styles from "./DoctorPage.module.css";
import { alertBadge } from "./labels";
import { DOCTOR_MESSAGES, PANEL_TITLES } from "./messages";

export interface PatientListProps {
  resource: ResourcePanelState<PatientListItem[]>;
  /** 보고 있는 환자. 없으면 `null` */
  selectedId: string | null;
}

function PatientRow({ patient, selected }: { patient: PatientListItem; selected: boolean }) {
  const badge = alertBadge(patient.alert_level);
  return (
    <li>
      <Link
        className={styles.patientLink}
        to={doctorPatientPath(patient.patient_id)}
        aria-current={selected ? "page" : undefined}
      >
        {/* 링크 이름이 "NS01 301호 판정 없음"처럼 띄어 읽히도록 칸 사이에 공백을 둔다 */}
        <span className={styles.patientName}>{patient.display_name}</span>{" "}
        {patient.room !== null && <span className={styles.patientRoom}>{patient.room}</span>}{" "}
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </Link>
    </li>
  );
}

export function PatientList({ resource, selectedId }: PatientListProps) {
  return (
    <DoctorPanel
      title={PANEL_TITLES.patients}
      resource={resource}
      notFoundMessage={RESOURCE_MESSAGES.notFound}
    >
      {(patients) =>
        patients.length === 0 ? (
          <p className={mealStyles.messageText}>{DOCTOR_MESSAGES.noPatients}</p>
        ) : (
          <ul className={styles.patientList}>
            {patients.map((p) => (
              <PatientRow key={p.patient_id} patient={p} selected={p.patient_id === selectedId} />
            ))}
          </ul>
        )
      }
    </DoctorPanel>
  );
}
