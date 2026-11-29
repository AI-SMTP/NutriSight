import { lazy } from "react";
import { Navigate, Route, Routes } from "react-router";

import type { ConnectSystemEvents } from "../api/events";
import { BaselinePage } from "../features/baseline/BaselinePage";
import { CameraCheck } from "../features/cameraCheck/CameraCheck";
import { PostMealPage } from "../features/postMeal/PostMealPage";
import { AppLayout, DeskScreensLayout, MealScreensLayout } from "./AppLayout";
import { RoleSelect } from "./RoleSelect";
import { PATHS } from "./screens";

// 화면 ③④는 PC 화면이라 ①②를 여는 휴대전화에서 내려받지 않도록 따로 청크로 나눈다
// (`pnpm check:bundle`의 `--lazy` 검사). 청크를 받는 동안의 Suspense 대체 표시는 `DeskScreensLayout`이 그린다.
const DoctorPage = lazy(() =>
  import("../features/doctor/DoctorPage").then((m) => ({ default: m.DoctorPage })),
);
const StatusPage = lazy(() =>
  import("../features/status/StatusPage").then((m) => ({ default: m.StatusPage })),
);

export interface AppRoutesProps {
  /** 화면 ①②·③④ 레이아웃의 SSE 연결 함수(테스트 주입용). 주지 않으면 `EventSource`를 쓴다 */
  connectEvents?: ConnectSystemEvents;
}

/**
 * 경로 7개. 화면 ①②와 ③④는 각자의 공통 레이아웃 라우트 아래에 두어, 같은 묶음 안에서 오가는 동안
 * SSE 연결 하나를 유지한다. `/doctor`와 `/doctor/:patientId`는 같은 화면이며, 둘 사이를 오가도
 * 페이지를 다시 마운트하지 않는다(`eventsRouting.test.tsx` '화면 ③ 환자 전환').
 */
export function AppRoutes({ connectEvents }: AppRoutesProps = {}) {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={<RoleSelect />} />
        <Route element={<MealScreensLayout connectEvents={connectEvents} />}>
          <Route path={PATHS.baseline} element={<BaselinePage />} />
          <Route path={PATHS.postMeal} element={<PostMealPage />} />
        </Route>
        <Route element={<DeskScreensLayout connectEvents={connectEvents} />}>
          <Route path={PATHS.doctor} element={<DoctorPage />} />
          <Route path={PATHS.doctorPatient} element={<DoctorPage />} />
          <Route path={PATHS.status} element={<StatusPage />} />
        </Route>
        <Route path={PATHS.cameraCheck} element={<CameraCheck />} />
        <Route path="*" element={<Navigate to={PATHS.home} replace />} />
      </Route>
    </Routes>
  );
}
