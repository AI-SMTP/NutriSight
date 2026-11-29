// 화면 ③ 환자별 대시보드(`/doctor`, `/doctor/:patientId`). 라우트에서 React.lazy로 불러온다.
// 고른 환자는 URL에만 둔다(`docs/specs/frontend-doctor-status.md` '라우트와 레이아웃'). 레이아웃은 1024px 이상에서 왼쪽 환자 목록 / 가운데 패널 /
// 오른쪽 "대화 (준비 중)" 빈 칸의 3열이고, 그 미만은 위아래로 쌓는다.
import { useParams } from "react-router";

import mealStyles from "../shared/MealScreen.module.css";
import { RESOURCE_MESSAGES } from "../shared/ResourcePanel";
import { AlertPanel } from "./AlertPanel";
import { DirectPrescription } from "./DirectPrescription";
import styles from "./DoctorPage.module.css";
import { IntakeTrend } from "./IntakeTrend";
import { DOCTOR_MESSAGES, PANEL_TITLES } from "./messages";
import { PatientList } from "./PatientList";
import { PrescriptionHistory } from "./PrescriptionHistory";
import { RecommendationPanel } from "./RecommendationPanel";
import { SummaryCard } from "./SummaryCard";
import { useDoctorScreen, type DoctorScreen } from "./useDoctorScreen";

export function DoctorPage() {
  const { patientId = null } = useParams();
  const screen = useDoctorScreen(patientId);
  return <DoctorView patientId={patientId} screen={screen} />;
}

export interface DoctorViewProps {
  /** 보고 있는 환자. `/doctor`이면 `null` */
  patientId: string | null;
  screen: DoctorScreen;
}

/** 3열 배치. 환자 목록 노드는 환자를 바꿔도 그대로 남는다 */
export function DoctorView({ patientId, screen }: DoctorViewProps) {
  return (
    <div className={styles.layout}>
      <PatientList resource={screen.patients} selectedId={patientId} />
      <div className={styles.main}>
        <DoctorBody patientId={patientId} screen={screen} />
      </div>
      <aside aria-label={PANEL_TITLES.chat} className={styles.chat}>
        <p className={styles.placeholder}>{DOCTOR_MESSAGES.chatPlaceholder}</p>
      </aside>
    </div>
  );
}

function DoctorBody({ patientId, screen }: DoctorViewProps) {
  switch (screen.patientStatus) {
    case "none":
      return <p className={mealStyles.messageText}>{DOCTOR_MESSAGES.pickPatient}</p>;
    // 목록 조회가 끝나기 전에는 환자 패널을 그리지 않는다. 목록에 없는 ID의 404가 패널마다 먼저 뜨지 않게 한다
    case "pending":
      return <p className={mealStyles.messageText}>{RESOURCE_MESSAGES.loading}</p>;
    case "unknown":
      return <p className={mealStyles.messageText}>{DOCTOR_MESSAGES.patientNotFound}</p>;
    case "available":
      // 환자별 본문은 환자마다 다시 마운트한다. 이후 패널(추천 카드 편집 등)이 환자별 상태를 두기 때문이다
      // `available`은 보는 환자가 있을 때만 온다(`patientStatusOf`)
      if (patientId === null) return null;
      return <PatientPanels key={patientId} patientId={patientId} screen={screen} />;
  }
}

/** 보는 환자의 패널들 */
function PatientPanels({ patientId, screen }: { patientId: string; screen: DoctorScreen }) {
  return (
    <>
      <SummaryCard resource={screen.detail} />
      <IntakeTrend resource={screen.trend} />
      <AlertPanel resource={screen.alert} />
      <RecommendationPanel
        patientId={patientId}
        resource={screen.recommendation}
        refetchAfterConfirm={() => {
          void screen.prescriptions.refetch();
          void screen.trend.refetch();
        }}
      />
      <DirectPrescription
        patientId={patientId}
        prescriptions={screen.prescriptions}
        refetchTrend={() => void screen.trend.refetch()}
      />
      <PrescriptionHistory resource={screen.prescriptions} />
    </>
  );
}
