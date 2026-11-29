// 화면 ④ 시스템 처리 상태(`/status`). 라우트에서 React.lazy로 불러온다.
// 지금은 제목만 둔다. 본문(사진·작업 처리 상태)은 후속 작업에서 채운다.
import styles from "./StatusPage.module.css";

export function StatusPage() {
  return (
    <section aria-labelledby="status-page-title">
      <h2 id="status-page-title" className={styles.title}>
        시스템 처리 상태
      </h2>
    </section>
  );
}
