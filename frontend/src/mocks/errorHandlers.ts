// 오류 시나리오 핸들러. 테스트가 `server.use(errorHandlers.postUpload("conflict"))`처럼 기본 핸들러 위에 얹는다.
// 화면은 상태 코드로만 안내를 고르므로(`docs/specs/frontend-shell-upload.md` '임시 API 계약') 본문은 FastAPI 기본 형태(`{detail}`)만 맞춘다.
import { http, HttpResponse, type HttpHandler } from "msw";

import type { ApiErrorKind, ConflictReason } from "../api/provisional";

/** `ApiErrorKind`별 응답 상태 코드와 `detail` 문구. `network`는 응답 없이 연결 오류로 끝낸다 */
const KIND_RESPONSES: Readonly<
  Record<Exclude<ApiErrorKind, "network">, { status: number; message: string }>
> = {
  not_found: { status: 404, message: "모의 오류: 대상을 찾을 수 없습니다" },
  conflict: { status: 409, message: "모의 오류: 지금 기록할 수 없습니다" },
  too_large: { status: 413, message: "모의 오류: 사진이 너무 큽니다" },
  invalid: { status: 422, message: "모의 오류: 요청 형식이 올바르지 않습니다" },
  server: { status: 500, message: "모의 오류: 서버 오류" },
};

/** 기본 핸들러의 오류 응답 문구 */
export const NOT_FOUND_DETAIL = "대상을 찾을 수 없습니다";
export const PLAN_NOT_FOUND_DETAIL = "배식 계획이 없습니다";
export const CONFLICT_DETAIL = "지금 기록할 수 없습니다";
export const INVALID_DETAIL = "요청 형식이 올바르지 않습니다";

/** FastAPI 기본 오류 본문(`{detail}`) 응답. `detail`은 문구나 검증 오류 목록이다. 기본 핸들러도 같은 형태로 쓴다 */
export function detailResponse(status: number, detail: unknown): Response {
  return HttpResponse.json({ detail }, { status });
}

/** `kind`에 맞는 오류 응답(`network`는 연결 오류). 테스트 도우미도 같은 응답을 쓴다 */
export function errorResponse(kind: ApiErrorKind): Response {
  if (kind === "network") return HttpResponse.error();
  const { status, message } = KIND_RESPONSES[kind];
  return detailResponse(status, message);
}

/**
 * 오류 핸들러 생성기. `reason`(추천 카드 PATCH·확정의 409 원인)을 주면 `kind`가 `conflict`일 때
 * 409 본문 `detail`을 그 값으로 한다. 안 주면 일반 문구다
 */
function errorHandler(method: "get" | "post" | "patch", path: string) {
  return (kind: ApiErrorKind, reason?: ConflictReason): HttpHandler =>
    http[method](path, () =>
      kind === "conflict" && reason ? detailResponse(409, reason) : errorResponse(kind),
    );
}

/** 엔드포인트별 오류 핸들러 생성기 */
export const errorHandlers = {
  meta: errorHandler("get", "/api/meta"),
  meal: errorHandler("get", "/api/meals/:date/:meal"),
  baselineUpload: errorHandler("post", "/api/meals/:date/:meal/baseline"),
  postUpload: errorHandler("post", "/api/photos"),
  staffZero: errorHandler("post", "/api/meal-orders/:id/staff-zero"),
  patients: errorHandler("get", "/api/patients"),
  patient: errorHandler("get", "/api/patients/:id"),
  intake: errorHandler("get", "/api/patients/:id/intake"),
  alert: errorHandler("get", "/api/patients/:id/alert"),
  recommendation: errorHandler("get", "/api/patients/:id/recommendation"),
  patchRecommendation: errorHandler("patch", "/api/recommendations/:id"),
  confirmRecommendation: errorHandler("post", "/api/recommendations/:id/confirm"),
  regenerate: errorHandler("post", "/api/patients/:id/recommendation/regenerate"),
  createPrescription: errorHandler("post", "/api/patients/:id/prescriptions"),
  prescriptions: errorHandler("get", "/api/patients/:id/prescriptions"),
  photos: errorHandler("get", "/api/photos"),
  retry: errorHandler("post", "/api/photos/:id/retry"),
} as const;
