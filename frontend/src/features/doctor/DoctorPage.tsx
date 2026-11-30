// 화면 ③ 환자별 대시보드(`/doctor`, `/doctor/:patientId`). 라우트에서 React.lazy로 불러온다.
// 고른 환자는 URL에만 둔다(`docs/specs/frontend-doctor-status.md` '라우트와 레이아웃'). 레이아웃은 1024px 이상에서 왼쪽 환자 목록 / 가운데 패널 /
// 오른쪽 대화 영역의 3열이고, 그 미만은 위아래로 쌓는다(DOM 순서대로 본문 → 대화). 본문은 이름 있는 영역("환자 정보")이다.
// 대화 영역(`aside`, 이름 "대화")은 환자를 골랐을 때만 두고, 환자 확인 상태가 `available`일 때만 그 안에 대화 패널을
// 환자마다 다시 마운트해 그린다. `card_updated`와 복구 종료 때 추천 카드를 다시 읽는다(대화 스펙 G1·G4·D8).
import { useParams } from "react-router";

import type { AlertLevel } from "../../api/patients";
import { ChatPanel } from "../chat/ChatPanel";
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
      <section aria-label={PANEL_TITLES.main} className={styles.main}>
        <DoctorBody patientId={patientId} screen={screen} />
      </section>
      {patientId !== null && (
        <aside aria-label={PANEL_TITLES.chat} className={styles.chat}>
          {/* 목록 확인 전(pending)·목록에 없는 ID(unknown)에는 그리지 않는다. 스레드 404가 먼저 뜨지 않게 한다 */}
          {screen.patientStatus === "available" && (
            <ChatPanel
              key={patientId}
              patientId={patientId}
              onCardUpdated={() => void screen.recommendation.refetch()}
            />
          )}
        </aside>
      )}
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

/** 요약 카드 이름 옆 배지의 경고 수준: 판정 자원이 `ready`일 때만 값(`null`은 판정 없음), 아니면 배지 없음 */
function summaryAlertLevel(alert: DoctorScreen["alert"]): AlertLevel | null | undefined {
  return alert.view === "ready" ? (alert.data?.level ?? null) : undefined;
}

/** 보는 환자의 패널들 */
function PatientPanels({ patientId, screen }: { patientId: string; screen: DoctorScreen }) {
  return (
    <>
      <SummaryCard resource={screen.detail} alertLevel={summaryAlertLevel(screen.alert)} />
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
