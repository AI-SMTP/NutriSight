/**
 * 처방 이력(`docs/specs/frontend-doctor-status.md` '조회 규칙'의 처방 이력): 서버 순서(확정 시각 내림차순)를 그대로 보인다. 화면에서 다시 정렬하지 않는다.
 * 처방마다 확정 시각·출처(`recommendation_id`가 있으면 "추천에서 확정", 없으면 "직접 작성")·항목 목록을 보인다.
 */
import type { Prescription } from "../../api/patients";
import mealStyles from "../shared/MealScreen.module.css";
import type { ResourcePanelState } from "../shared/ResourcePanel";
import { formatStamp } from "../../lib/format";
import { DoctorPanel } from "./DoctorPanel";
import styles from "./DoctorPage.module.css";
import { PRESCRIPTION_TYPE_LABELS } from "./labels";
import { DOCTOR_MESSAGES, PANEL_TITLES } from "./messages";

function PrescriptionEntry({ prescription }: { prescription: Prescription }) {
  const source =
    prescription.recommendation_id === null
      ? DOCTOR_MESSAGES.directPrescription
      : DOCTOR_MESSAGES.fromRecommendation;
  return (
    <article className={styles.entry}>
      <p className={styles.entryHead}>
        <time dateTime={prescription.confirmed_at}>{formatStamp(prescription.confirmed_at)}</time>
        <span>{source}</span>
      </p>
      <ul className={styles.plainList}>
        {prescription.items.map((item) => (
          <li key={item.item_id}>{`${PRESCRIPTION_TYPE_LABELS[item.type]} · ${item.title}`}</li>
        ))}
      </ul>
    </article>
  );
}

export function PrescriptionHistory({
  resource,
}: {
  resource: ResourcePanelState<Prescription[]>;
}) {
  return (
    <DoctorPanel title={PANEL_TITLES.prescriptions} resource={resource}>
      {(list) =>
        list.length === 0 ? (
          <p className={mealStyles.messageText}>{DOCTOR_MESSAGES.noPrescriptions}</p>
        ) : (
          list.map((p) => <PrescriptionEntry key={p.prescription_id} prescription={p} />)
        )
      }
    </DoctorPanel>
  );
}
