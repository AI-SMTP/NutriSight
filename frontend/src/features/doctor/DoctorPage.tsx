// 화면 ③ 환자별 대시보드(`/doctor`, `/doctor/:patientId`). 라우트에서 React.lazy로 불러온다.
// 지금은 골격만 둔다. 환자 목록과 환자별 본문은 후속 작업에서 채운다.
import styles from "./DoctorPage.module.css";

export function DoctorPage() {
  return (
    <div className={styles.screen}>
      <section aria-label="환자 목록" />
      <p className={styles.placeholder}>환자를 고르세요</p>
    </div>
  );
}
