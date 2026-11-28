/**
 * 화면 ①②(기준 식전 사진·식후 사진)의 API 호출.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` '임시 API 계약' 표와 그 아래 항목.
 *   필드 이름과 상태 값은 `docs/data-model.md`를 따른다. 이 파일과 참조 문서가 어긋나면 참조 문서를 기준으로 고친다.
 * - 화면·훅은 `fetch`를 직접 부르지 않고 이 파일의 함수만 부른다. 오류는 `ApiError.kind`(상태 코드
 *   기반 분류)로만 판단하고 서버 본문의 `detail`에 의존하지 않는다.
 * - 함수 본문은 `client.ts`의 `apiClient`(openapi-fetch)를 부르고, 요청·응답 타입은 백엔드 OpenAPI에서
 *   만든 생성 타입(`generated/schema.d.ts`)의 별칭이다. 백엔드 라우터가 바뀌면 `pnpm gen:api`로 다시 만든다.
 *   함수 이름·인자·반환 타입과 `ApiError` 분류는 화면 코드가 기대는 계약이라 그대로 둔다.
 * - SSE는 OpenAPI에 없으므로 `EVENTS_PATH`·`PHOTO_STATUS_CHANGED_EVENT`·`PhotoStatusChangedEvent`는 손으로 둔다.
 */
import type { Middleware } from "openapi-fetch";

import { apiClient } from "./client";
import type { components } from "./generated/schema";

type Schemas = components["schemas"];

// ── 값 집합 (data-model.md, 생성 타입 별칭) ──────────────────────────────

/** 끼니 (`meal_plans.meal`) */
export type Meal = Schemas["MealType"];
/** 칸 음식 종류 (`meal_plan_slots.dish_type`) */
export type DishType = Schemas["SlotOut"]["dish_type"];
/** 발주 상태 (`meal_orders.order_status`) */
export type OrderStatus = Schemas["OrderStatus"];
/** 기록 상태 (`meal_orders.record_status`) */
export type RecordStatus = Schemas["RecordStatus"];
/** 전량 기록 사유 (`meal_orders.staff_zero_reason`) */
export type StaffZeroReason = Schemas["StaffZeroRequest"]["reason"];
/** 사진 종류 (`photos.kind`). SSE 이벤트에만 쓰여 OpenAPI에 없으므로 손으로 둔다 */
export type PhotoKind = "baseline" | "post";
/** 사진 처리 상태 (`photos.status`) */
export type PhotoStatus = Schemas["PostPhotoOut"]["status"];
/** 식후 사진 처리 단계 (`photos.stage`) */
export type PhotoStage = NonNullable<Schemas["PostPhotoOut"]["stage"]>;
/** 식후 사진 처리 결과 (`photos.outcome`). `done`일 때만 남는다 */
export type PhotoOutcome = NonNullable<Schemas["PhotoStatusView"]["outcome"]>;

// ── 요청·응답 타입 (참조 문서 '임시 API 계약' 표, 생성 타입 별칭) ─────────

/** 배식 계획 한 칸 (`meal_plan_slots`). 미배식 칸이면 `menu_name = null`, `served_g = 0` */
export type Slot = Schemas["SlotOut"];

/** 끼니의 기준 식전 사진. `POST .../baseline` 201 응답 본문과 같다 */
export type BaselinePhoto = Schemas["BaselineAccepted"];

/** 화면 ② 환자 목록·업로드 현황용 발주 요약. `post_photo`는 발주에 현재 연결된 식후 사진 */
export type MealOrderSummary = Schemas["MealOrderSummaryOut"];

/** `GET /api/meals/{date}/{meal}` 200 */
export type MealDetail = Schemas["MealDetailOut"];

/** `GET /api/meta` 200. `demo_date`는 `YYYY-MM-DD` */
export type MetaResponse = Schemas["MetaOut"];

/** `POST /api/photos` 202 */
export type PostPhotoAccepted = Schemas["PostPhotoAccepted"];

/** `POST /api/meal-orders/{id}/staff-zero` 200 */
export type StaffZeroResult = Schemas["StaffZeroResult"];

/** SSE 스트림 경로와 이벤트 이름(시스템 구조 8-1절). 모의 SSE 핸들러도 이 값을 쓴다 */
export const EVENTS_PATH = "/api/events";
export const PHOTO_STATUS_CHANGED_EVENT = "photo.status_changed";

/**
 * SSE `photo.status_changed` 이벤트 데이터 (시스템 구조 8-1절).
 * `kind`와 기준 사진 이벤트(환자·발주 `null`)는 제안 확장이라 화면은 `kind`에 의존하지 않는다.
 */
export interface PhotoStatusChangedEvent {
  photo_id: string;
  kind?: PhotoKind;
  patient_id: string | null;
  meal_plan_id: string;
  meal_order_id: string | null;
  status: PhotoStatus;
  stage: PhotoStage | null;
  /** 처리 결과. 완료(`done`) 이벤트에만 온다(시스템 구조 3-2절). 기준 사진은 쓰지 않는다 */
  outcome?: PhotoOutcome | null;
  at: string;
}

// ── 오류 ────────────────────────────────────────────────────────────────

export type ApiErrorKind =
  "not_found" | "conflict" | "too_large" | "invalid" | "network" | "server";

/** 호출 실패. `status`는 서버가 응답했을 때만 있다(`network`에는 없다) */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(kind: ApiErrorKind, status?: number, options?: ErrorOptions) {
    super(
      status === undefined ? `API 오류: ${kind}` : `API 오류: ${kind} (HTTP ${status})`,
      options,
    );
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}

/** 표에 있는 상태 코드. 그 밖의 실패 응답은 모두 `server`다 */
const STATUS_KINDS: ReadonlyMap<number, ApiErrorKind> = new Map([
  [404, "not_found"],
  [409, "conflict"],
  [413, "too_large"],
  [422, "invalid"],
]);

// ── 공용 요청 도우미 ─────────────────────────────────────────────────────

/** 업로드 파일 이름. 사용자 기기의 원래 파일 이름은 보내지 않는다 */
const JPEG_UPLOAD_NAME = "photo.jpg";
const OTHER_UPLOAD_NAME = "photo";

/** 배식 계획 ID (data-model.md 3절 ID 규칙. 파일럿은 일반식 하나) */
export function mealPlanId(date: string, meal: Meal): string {
  return `${date}_${meal}_general`;
}

/** URL 정규화로 경로를 위로 올리는 조각. 인코딩해도 그대로 남으므로 요청 전에 막는다 */
const DOT_SEGMENTS: ReadonlySet<string> = new Set([".", ".."]);

/**
 * 경로 조각 하나를 검사한다. `.`·`..`이면 요청을 보내지 않고 `invalid`로 던진다.
 * 인코딩(`encodeURIComponent`)은 `apiClient`의 기본 경로 직렬화가 맡는다.
 */
function segment<T extends string>(value: T): T {
  if (DOT_SEGMENTS.has(value)) throw new ApiError("invalid");
  return value;
}

/**
 * 실패 응답을 본문을 읽기 전에 상태 코드로 분류해 던진다. openapi-fetch는 실패 본문을 `response.text()`로
 * 읽는데, 그 단계에서 본문이 끊기면 상태 코드를 받고도 `network`로 분류되기 때문이다. 본문은 쓰지 않으므로 버린다.
 */
const rejectFailedResponse: Middleware = {
  onResponse({ response }) {
    if (response.ok) return undefined;
    response.body?.cancel().catch(() => undefined);
    throw new ApiError(STATUS_KINDS.get(response.status) ?? "server", response.status);
  },
};

/**
 * 모든 호출에 붙이는 옵션. 성공 본문은 읽지 않은 채(`parseAs: "stream"`) 받아 `readBody`가 읽고 검사하며,
 * 실패 응답은 `rejectFailedResponse`가 분류한다.
 */
const CALL_OPTIONS: { parseAs: "stream"; middleware: Middleware[] } = {
  parseAs: "stream",
  middleware: [rejectFailedResponse],
};

/**
 * `apiClient` 호출을 실행하고 네트워크 오류를 `ApiError`로 바꾼다. 상태 코드 분류(`ApiError`)와
 * 취소(abort)는 그대로 다시 던진다.
 */
async function send(
  request: () => Promise<{ response: Response }>,
  signal?: AbortSignal | null,
): Promise<Response> {
  try {
    const { response } = await request();
    return response;
  } catch (err) {
    if (err instanceof ApiError || signal?.aborted) throw err;
    throw new ApiError("network", undefined, { cause: err });
  }
}

/** 성공 본문을 JSON으로 읽고 계약 필드가 모두 있는지 확인한다. 어긋나면 `server`다 */
async function readBody<T extends object>(
  response: Response,
  requiredKeys: readonly (keyof T & string)[],
  signal?: AbortSignal | null,
): Promise<T> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError("server", response.status, { cause: err });
  }
  if (typeof body !== "object" || body === null) {
    throw new ApiError("server", response.status);
  }
  const record: object = body;
  if (!requiredKeys.every((key) => key in record)) {
    throw new ApiError("server", response.status);
  }
  return record as T;
}

/** 끼니 경로 `/api/meals/{date}/{meal}`의 경로 인자 */
function mealParams(date: string, meal: Meal): { path: { date: string; meal: Meal } } {
  return { path: { date: segment(date), meal: segment(meal) } };
}

function photoForm(blob: Blob): FormData {
  const form = new FormData();
  form.append("file", blob, blob.type === "image/jpeg" ? JPEG_UPLOAD_NAME : OTHER_UPLOAD_NAME);
  return form;
}

/**
 * multipart 본문을 생성 스키마의 본문 타입으로 넘긴다. 생성 스키마는 파일 필드를 `string`으로 적어
 * `Blob`을 담은 `FormData`와 타입이 맞지 않는다. `apiClient`의 기본 본문 직렬화는 `FormData`를 그대로 보낸다.
 */
function multipartBody<T extends { file: string }>(form: FormData): T {
  return form as unknown as T;
}

type BaselineUploadBody = Schemas["Body_upload_baseline_api_meals__date___meal__baseline_post"];
type PostPhotoUploadBody = Schemas["Body_upload_post_photo_api_photos_post"];

// ── 호출 함수 (참조 문서 '임시 API 계약' 표) ──────────────────────────────

/** `GET /api/meta` — 시연일 */
export async function getMeta(): Promise<MetaResponse> {
  const response = await send(() => apiClient.GET("/api/meta", { ...CALL_OPTIONS }));
  return readBody<MetaResponse>(response, ["demo_date"]);
}

/** `GET /api/meals/{date}/{meal}` — 배식 계획 6칸, 기준 사진, 발주 요약. 404는 배식 계획 없음 */
export async function getMeal(
  date: string,
  meal: Meal,
  options: { signal?: AbortSignal } = {},
): Promise<MealDetail> {
  const { signal } = options;
  const params = mealParams(date, meal);
  const response = await send(
    () => apiClient.GET("/api/meals/{date}/{meal}", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  const detail = await readBody<MealDetail>(
    response,
    ["meal_plan_id", "date", "meal", "slots", "baseline_photo", "orders"],
    signal,
  );
  // 화면이 두 필드를 바로 `map`으로 그린다. 배열이 아니면 렌더 중 오류로 화면 전체가 내려가므로
  // 여기서 `server`로 분류해 조회 오류 안내를 띄운다.
  if (!Array.isArray(detail.slots) || !Array.isArray(detail.orders)) {
    throw new ApiError("server", response.status);
  }
  return detail;
}

/** `POST /api/meals/{date}/{meal}/baseline` — 기준 식전 사진 등록(201) */
export async function uploadBaseline(date: string, meal: Meal, blob: Blob): Promise<BaselinePhoto> {
  const params = mealParams(date, meal);
  const response = await send(() =>
    apiClient.POST("/api/meals/{date}/{meal}/baseline", {
      params,
      body: multipartBody<BaselineUploadBody>(photoForm(blob)),
      ...CALL_OPTIONS,
    }),
  );
  return readBody<BaselinePhoto>(response, ["photo_id", "uploaded_at"]);
}

/** `POST /api/photos` — 식후 사진 업로드(202) */
export async function uploadPostPhoto(args: {
  patientId: string;
  date: string;
  meal: Meal;
  blob: Blob;
}): Promise<PostPhotoAccepted> {
  const form = photoForm(args.blob);
  form.append("patient_id", args.patientId);
  form.append("date", args.date);
  form.append("meal", args.meal);
  const response = await send(() =>
    apiClient.POST("/api/photos", {
      body: multipartBody<PostPhotoUploadBody>(form),
      ...CALL_OPTIONS,
    }),
  );
  return readBody<PostPhotoAccepted>(response, ["photo_id", "meal_order_id", "status"]);
}

/** `POST /api/meal-orders/{id}/staff-zero` — 사진 없이 전량 거부·미섭취 기록(200) */
export async function recordStaffZero(
  mealOrderId: string,
  reason: StaffZeroReason,
): Promise<StaffZeroResult> {
  const params = { path: { meal_order_id: segment(mealOrderId) } };
  // JSON 본문의 `Content-Type: application/json`은 `apiClient`가 붙인다
  const response = await send(() =>
    apiClient.POST("/api/meal-orders/{meal_order_id}/staff-zero", {
      params,
      body: { reason },
      ...CALL_OPTIONS,
    }),
  );
  return readBody<StaffZeroResult>(response, [
    "meal_order_id",
    "record_status",
    "staff_zero_reason",
  ]);
}
