// 경로별 상단 표시(화면 제목·역할 배지). 역할은 화면 구분일 뿐 권한이 아니다(`docs/specs/frontend-shell-upload.md` '라우트').
import { matchPath } from "react-router";

export type ScreenMeta = {
  title: string;
  /** 역할 배지 문구. 역할이 없는 화면(역할 선택·촬영 확인)은 null */
  role: string | null;
  /** 본문 너비. ①②·역할 선택·촬영 확인은 휴대전화 너비(`mobile`), ③④는 PC 너비(`desk`) */
  /** `desk`는 `routes.tsx`에서 `DeskScreensLayout` 아래에 둔 경로와 짝을 맞춘다(PC 너비·③④ SSE 묶음) */
  layout: "mobile" | "desk";
};

export const PATHS = {
  home: "/",
  baseline: "/baseline",
  postMeal: "/post-meal",
  cameraCheck: "/camera-check",
  doctor: "/doctor",
  doctorPatient: "/doctor/:patientId",
  status: "/status",
} as const;

const HOME: ScreenMeta = { title: "역할 선택", role: null, layout: "mobile" };
const DOCTOR: ScreenMeta = { title: "환자별 대시보드", role: "의사", layout: "desk" };

const SCREENS: ReadonlyMap<string, ScreenMeta> = new Map([
  [PATHS.home, HOME],
  [PATHS.baseline, { title: "기준 식전 사진", role: "영양사", layout: "mobile" }],
  [PATHS.postMeal, { title: "식후 사진", role: "요양보호사", layout: "mobile" }],
  [PATHS.cameraCheck, { title: "촬영 확인", role: null, layout: "mobile" }],
  [PATHS.doctor, DOCTOR],
  [PATHS.doctorPatient, DOCTOR],
  [PATHS.status, { title: "처리 상태", role: null, layout: "desk" }],
]);

/** 화면 ③의 환자별 주소. 환자 ID는 경로 한 칸으로 들어가도록 인코딩한다 */
export function doctorPatientPath(patientId: string): string {
  return `${PATHS.doctor}/${encodeURIComponent(patientId)}`;
}

/**
 * 경로에 맞는 상단 표시. 라우터와 같은 matchPath 규칙(끝 `/`·대소문자 무시)으로 찾는다.
 * 모르는 경로(역할 선택으로 보내기 직전)는 역할 선택으로 본다.
 */
export function screenMeta(pathname: string): ScreenMeta {
  for (const [path, meta] of SCREENS) {
    if (matchPath({ path, end: true, caseSensitive: false }, pathname)) return meta;
  }
  return HOME;
}
