// 화면 ④ 시스템 처리 상태(`/status`). 라우트에서 React.lazy로 불러온다.
// 날짜·끼니를 고르면 그 끼니의 현재 식후 사진을 환자 순으로 보이고, 실패 사진은 재시도할 수 있다(`docs/specs/frontend-doctor-status.md` '처리 상태 화면').
import type { PhotoStatusView } from "../../api/photos";
import { SegmentedControl } from "../../components/SegmentedControl";
import mealStyles from "../shared/MealScreen.module.css";
import { ErrorAlert, RetryMessage } from "../shared/MealScreenParts";
import { mealOptions } from "../shared/meals";
import { VIEW_MESSAGES } from "../shared/messages";
import { ResourcePanel } from "../shared/ResourcePanel";
import { STATUS_MESSAGES } from "./messages";
import { PhotoStatusTable } from "./PhotoStatusTable";
import styles from "./StatusPage.module.css";
import { useStatusScreen, type StatusScreen } from "./useStatusScreen";

const MEAL_OPTIONS = mealOptions();

export function StatusPage() {
  const screen = useStatusScreen();
  return (
    <section aria-labelledby="status-page-title" className={mealStyles.screen}>
      <h2 id="status-page-title" className={styles.title}>
        시스템 처리 상태
      </h2>
      <StatusBody screen={screen} />
    </section>
  );
}

/** 시연일 상태에 따라 안내 또는 선택·목록을 보인다 */
function StatusBody({ screen }: { screen: StatusScreen }) {
  if (screen.demo.status === "error") {
    return <RetryMessage message={VIEW_MESSAGES.demoDateFailed} onRetry={screen.demo.retry} />;
  }
  if (screen.date === null)
    return <p className={mealStyles.messageText}>{VIEW_MESSAGES.loading}</p>;
  return (
    <>
      <div className={styles.controls}>
        {/* 빈 값(지우기·브라우저가 미완성 입력을 ""로 알리는 경우)이면 훅이 이전 날짜를 유지한다. 그래서
            입력 중 일부 브라우저에서는 값이 이전 날짜로 되돌아갈 수 있다(파일럿에서 받아들인다, 제안) */}
        <label className={styles.dateLabel}>
          날짜
          <input
            className={styles.dateInput}
            type="date"
            value={screen.date}
            onChange={(event) => screen.selectDate(event.target.value)}
          />
        </label>
        <SegmentedControl
          legend="끼니"
          name="status-meal"
          options={MEAL_OPTIONS}
          value={screen.meal}
          onChange={screen.selectMeal}
        />
      </div>
      <ErrorAlert message={screen.notice} />
      <ResourcePanel resource={screen.photos} notFoundMessage={VIEW_MESSAGES.noPlan}>
        {(rows: PhotoStatusView[]) =>
          rows.length === 0 ? (
            <p className={mealStyles.messageText}>{STATUS_MESSAGES.noPhotos}</p>
          ) : (
            <PhotoStatusTable
              rows={rows}
              onRetried={screen.onRetried}
              onRetryFailed={screen.onRetryFailed}
            />
          )
        }
      </ResourcePanel>
    </>
  );
}
