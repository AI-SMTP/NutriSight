import { Suspense } from "react";
import { Link, Outlet, useLocation } from "react-router";

import {
  SystemEventsProvider,
  useSystemEventsState,
  type ConnectSystemEvents,
} from "../api/events";
import { Badge } from "../components/Badge";
import { VIEW_MESSAGES } from "../features/shared/messages";
import styles from "./AppLayout.module.css";
import { PATHS, screenMeta } from "./screens";

/** 모든 화면 공통 레이아웃: 상단(서비스 이름·화면 제목·역할 배지)과 본문. */
export function AppLayout() {
  const { pathname } = useLocation();
  const { title, role, layout } = screenMeta(pathname);
  return (
    <div className={styles.shell} data-layout={layout}>
      <header className={styles.header}>
        <Link to={PATHS.home} className={styles.homeLink}>
          NutriSight
        </Link>
        <div className={styles.titleRow}>
          <h1 className={styles.title}>{title}</h1>
          {role !== null && <Badge tone="accent">{role}</Badge>}
        </div>
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
    </div>
  );
}

/** 화면 ①②·③④ SSE 레이아웃 라우트의 속성 */
export interface EventsLayoutProps {
  /** SSE 연결 함수. 기본은 `EventSource("/api/events")`, 테스트는 모의 연결을 넣는다 */
  connectEvents?: ConnectSystemEvents;
}

/**
 * 화면 ①② 공통 레이아웃 라우트. SSE 구독 Provider(api/events.tsx)를 두어 ①② 사이를 오가는 동안
 * 연결 하나를 유지한다. 역할 선택과 촬영 확인은 이 라우트 밖이라 구독하지 않는다(`docs/specs/frontend-shell-upload.md` 'SSE 구독').
 */
export function MealScreensLayout({ connectEvents }: EventsLayoutProps) {
  return (
    <SystemEventsProvider connect={connectEvents}>
      <Outlet />
    </SystemEventsProvider>
  );
}

/**
 * 화면 ③④ 공통 레이아웃 라우트. ①②처럼 SSE 구독 Provider 하나를 두어 ③④ 사이를 오가는 동안
 * 연결 하나를 유지하고, ③④ 밖(`/`, ①② 등)으로 나가면 닫는다. 본문은 PC 너비로 둔다.
 */
export function DeskScreensLayout({ connectEvents }: EventsLayoutProps) {
  return (
    <SystemEventsProvider connect={connectEvents}>
      <DeskScreen />
    </SystemEventsProvider>
  );
}

/**
 * 연결 상태(`connecting`·`open`)를 `data-events-state`로 드러내 화면·E2E가 연결 시점을 알 수 있게 한다.
 * ③④ 페이지는 lazy 청크라 받는 동안 "불러오는 중…"을 보인다.
 */
function DeskScreen() {
  const eventsState = useSystemEventsState();
  return (
    <div className={styles.desk} data-events-state={eventsState}>
      <Suspense fallback={<p role="status">{VIEW_MESSAGES.loading}</p>}>
        <Outlet />
      </Suspense>
    </div>
  );
}
