/**
 * 화면 ①②(기준 식전 사진·식후 사진)의 API 호출.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` '임시 API 계약' 표와 그 아래 항목.
 *   필드 이름과 상태 값은 `docs/data-model.md`를 따른다. 이 파일과 참조 문서가 어긋나면 참조 문서를 기준으로 고친다.
 * - 화면·훅은 `fetch`를 직접 부르지 않고 이 파일의 함수만 부른다. 오류는 `ApiError.kind`(상태 코드
 *   기반 분류)로만 판단하고 서버 본문의 `detail`에 의존하지 않는다. 예외는 상태 코드별로 허용한 `detail`을
 *   `ApiError.reason`에 담는 호출이다(`rejectFailedResponseWithReasons`): 추천 카드 쓰기의 409
 *   (`stale`·`not_editable`, `rejectFailedResponseWithReason`)와 대화 질문의 409(`thread_busy`)·
 *   503(`shutting_down`)이다. 취소는 어느 단계에서든 `ApiError`로 바꾸지 않고 그대로 올린다(`send`).
 * - 공용 요청 도우미: `send`·`readBody`·`readNullableBody`·`readArrayBody`·`requireArrayFields`·`segment`·
 *   `patientParams`·`callOptions`·`CALL_OPTIONS`·`REASON_CALL_OPTIONS`·`rejectFailedResponseWithReason`·
 *   `rejectFailedResponseWithReasons`, 조회 옵션 타입 `ReadOptions`.
 * - 화면 ③④의 호출(`patients.ts`·`photos.ts`)과 대화 호출(`threads.ts`)도 이 도우미를 쓴다.
 * - 함수 본문은 `client.ts`의 `apiClient`(openapi-fetch)를 부르고, 요청·응답 타입은 백엔드 OpenAPI에서
 *   만든 생성 타입(`generated/schema.d.ts`)의 별칭이다. 백엔드 라우터가 바뀌면 `pnpm gen:api`로 다시 만든다.
 *   함수 이름·인자·반환 타입과 `ApiError` 분류는 화면 코드가 기대는 계약이라 그대로 둔다.
 * - SSE는 OpenAPI에 없으므로 `EVENTS_PATH`·`PHOTO_STATUS_CHANGED_EVENT`·`PhotoStatusChangedEvent`는 손으로 둔다.
 */
import type { Middleware } from "openapi-fetch";

import { isAbortError } from "./abort";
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

/** 추천 카드 쓰기 409의 원인 (`patient-recommendation-api.md` 오류 표의 `detail`) */
export type ConflictReason = "stale" | "not_editable";

/** 실패 본문 `detail`에서 읽는 원인. 추천 카드 쓰기 409와 대화 질문 409(`thread_busy`)·503(`shutting_down`) */
export type ApiErrorReason = ConflictReason | "thread_busy" | "shutting_down";

/** `ApiError` 생성 옵션. `reason`은 실패 본문에서 읽은 원인이다 */
export interface ApiErrorOptions extends ErrorOptions {
  reason?: ApiErrorReason;
}

/**
 * 호출 실패. `status`는 서버가 응답했을 때만 있다(`network`에는 없다).
 * `reason`은 `rejectFailedResponseWithReasons`로 만든 미들웨어를 쓰는 호출의, 원인을 허용한 상태 코드에만 있다.
 */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  readonly reason?: ApiErrorReason;

  constructor(kind: ApiErrorKind, status?: number, options?: ApiErrorOptions) {
    super(
      status === undefined ? `API 오류: ${kind}` : `API 오류: ${kind} (HTTP ${status})`,
      options,
    );
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.reason = options?.reason;
  }
}

/**
 * 쓰기 요청의 실패가 "서버가 커밋했는지 모르는" 실패인지(`docs/specs/frontend-doctor-status.md` '직접 처방'의 응답을 받지 못한 경우: 네트워크 오류·5xx).
 * - `network`, 상태 없는 `server`(`ApiError`가 아닌 실패), 5xx는 참이다.
 * - 2xx인데 본문을 읽지 못한 `server`도 참이다. 서버가 커밋한 뒤 본문만 어긋났을 가능성이 높기 때문이다 (제안).
 * - 그 밖의 4xx(404·409·413·422·400·429 등)는 서버가 거절한 것이라 거짓이다.
 */
export function isOutcomeUnknown(error: ApiError): boolean {
  if (error.kind === "network") return true;
  if (error.kind !== "server") return false;
  const { status } = error;
  return status === undefined || status >= 500 || (status >= 200 && status < 300);
}

/** 실패를 `ApiError`로 맞춘다. `ApiError`가 아닌 실패는 `server`다 */
export function toApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError("server", undefined, { cause: error });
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
export function segment<T extends string>(value: T): T {
  if (DOT_SEGMENTS.has(value)) throw new ApiError("invalid");
  return value;
}

/** 환자 경로 `/api/patients/{patient_id}...`의 경로 인자 */
export function patientParams(patientId: string): { path: { patient_id: string } } {
  return { path: { patient_id: segment(patientId) } };
}

/** 실패 응답의 본문을 버리고 상태 코드로 분류한 `ApiError`(원인이 있으면 `reason`)를 던진다 */
function rejectByStatus(response: Response, reason?: ApiErrorReason): never {
  response.body?.cancel().catch(() => undefined);
  throw new ApiError(STATUS_KINDS.get(response.status) ?? "server", response.status, { reason });
}

/** 상태 코드 → 그 상태 코드의 본문 `detail`로 허용하는 원인 목록 */
export type ReasonsByStatus = Readonly<Partial<Record<number, readonly ApiErrorReason[]>>>;

/**
 * 실패 본문 JSON의 `detail`이 허용 원인이면 돌려준다. 본문을 읽지 못하면(깨진 JSON·끊긴 본문) `undefined`다.
 * 읽는 중 취소(`name === "AbortError"`)는 삼키지 않고 그대로 던진다. 삼키면 원인 없는 `ApiError`가 되어
 * 호출자가 취소를 실패로 보게 된다. 사유가 `AbortError`가 아닌 취소는 `send`가 `signal`로 가려낸다.
 */
async function readReason(
  response: Response,
  allowed: readonly ApiErrorReason[],
): Promise<ApiErrorReason | undefined> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    if (isAbortError(err)) throw err;
    return undefined;
  }
  if (typeof body !== "object" || body === null || !("detail" in body)) return undefined;
  const { detail } = body;
  return allowed.find((reason) => reason === detail);
}

/**
 * 실패 응답 미들웨어를 만든다. 실패 응답은 openapi-fetch가 본문을 읽기 전에 상태 코드로 분류해 던진다
 * (openapi-fetch는 실패 본문을 `response.text()`로 읽는데, 그 단계에서 본문이 끊기면 상태 코드를 받고도
 * `network`로 분류되기 때문이다). `reasons`에 있는 상태 코드이면 본문 `detail`이 허용 원인일 때 `reason`에
 * 담고, 본문을 읽지 못하거나 다른 값이면 `reason` 없이 던진다. 그 밖의 실패는 본문을 읽지 않고 버린다.
 * `kind`는 어느 경우든 상태 코드 분류다.
 */
export function rejectFailedResponseWithReasons(reasons: ReasonsByStatus): Middleware {
  return {
    async onResponse({ response }) {
      if (response.ok) return undefined;
      const allowed = reasons[response.status];
      if (allowed === undefined) rejectByStatus(response);
      rejectByStatus(response, await readReason(response, allowed));
    },
  };
}

/** 추천 카드 쓰기 409의 허용 원인 */
const RECOMMENDATION_REASONS: ReasonsByStatus = { 409: ["stale", "not_editable"] };

/**
 * 추천 카드 쓰기의 실패 미들웨어. 409이면 본문 `detail`(`stale`·`not_editable`)을 `reason`에 담고,
 * 본문을 읽지 못하거나 다른 값이면 `reason` 없이 `conflict`로 던진다. 409가 아닌 실패는 같게 분류한다.
 */
export const rejectFailedResponseWithReason: Middleware =
  rejectFailedResponseWithReasons(RECOMMENDATION_REASONS);

/**
 * 호출 옵션을 만든다. 성공 본문은 읽지 않은 채(`parseAs: "stream"`) 받아 `readBody`가 읽고 검사하며,
 * 실패 응답은 `rejectFailedResponseWithReasons(reasons)`가 분류한다.
 */
export function callOptions(reasons: ReasonsByStatus = {}): {
  parseAs: "stream";
  middleware: Middleware[];
} {
  return { parseAs: "stream", middleware: [rejectFailedResponseWithReasons(reasons)] };
}

/** 모든 호출에 붙이는 옵션. 실패 응답은 상태 코드로만 분류한다 */
export const CALL_OPTIONS = callOptions();

/** 추천 카드 쓰기 호출 옵션. `CALL_OPTIONS`와 같되 409 본문의 `detail`을 `reason`으로 읽는다 */
export const REASON_CALL_OPTIONS = callOptions(RECOMMENDATION_REASONS);

/** 조회 함수 옵션. `signal`로 요청을 취소한다 */
export interface ReadOptions {
  signal?: AbortSignal;
}

/**
 * `apiClient` 호출을 실행하고 네트워크 오류를 `ApiError`로 바꾼다. 상태 코드 분류(`ApiError`)는 그대로
 * 다시 던진다. `signal`이 취소됐으면 어느 단계의 실패든(오류 본문 읽기 중 만들어진 `ApiError` 포함)
 * 취소 사유(`signal.reason`)를 던진다.
 */
export async function send(
  request: () => Promise<{ response: Response }>,
  signal?: AbortSignal | null,
): Promise<Response> {
  try {
    const { response } = await request();
    return response;
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    if (err instanceof ApiError) throw err;
    throw new ApiError("network", undefined, { cause: err });
  }
}

/** 성공 본문을 JSON으로 읽는다. JSON이 아니면 `server`, 취소면 그대로 다시 던진다 */
async function readJson(response: Response, signal?: AbortSignal | null): Promise<unknown> {
  try {
    return await response.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError("server", response.status, { cause: err });
  }
}

/**
 * 읽은 본문이 계약 필드를 모두 가진 객체이고 `arrayKeys` 필드가 모두 배열인지 확인한다.
 * 어긋나면 `server`다.
 */
function requireRecord<T extends object>(
  body: unknown,
  requiredKeys: readonly (keyof T & string)[],
  arrayKeys: readonly (keyof T & string)[],
  status: number,
): T {
  const record = requireArrayFields<T>(body, arrayKeys, status);
  if (!requiredKeys.every((key) => key in record)) {
    throw new ApiError("server", status);
  }
  return record;
}

/**
 * 성공 본문을 JSON으로 읽고 계약 필드가 모두 있는지 확인한다. `arrayKeys`를 주면 그 필드가 배열인지도
 * 확인한다(화면이 바로 `map`으로 그리는 필드). 어긋나면 `server`다.
 */
export async function readBody<T extends object>(
  response: Response,
  requiredKeys: readonly (keyof T & string)[],
  signal?: AbortSignal | null,
  arrayKeys: readonly (keyof T & string)[] = [],
): Promise<T> {
  const body = await readJson(response, signal);
  return requireRecord<T>(body, requiredKeys, arrayKeys, response.status);
}

/** `readBody`와 같되 200 본문 `null`을 `null`로 돌려준다(현재 판정·추천 카드가 없는 환자) */
export async function readNullableBody<T extends object>(
  response: Response,
  requiredKeys: readonly (keyof T & string)[],
  signal?: AbortSignal | null,
  arrayKeys: readonly (keyof T & string)[] = [],
): Promise<T | null> {
  const body = await readJson(response, signal);
  return body === null ? null : requireRecord<T>(body, requiredKeys, arrayKeys, response.status);
}

/** 성공 본문을 JSON 배열로 읽는다. 배열이 아니면 `server`다(화면이 바로 `map`으로 그린다) */
export async function readArrayBody<T>(
  response: Response,
  signal?: AbortSignal | null,
): Promise<T[]> {
  const body = await readJson(response, signal);
  if (!Array.isArray(body)) throw new ApiError("server", response.status);
  return body as T[];
}

/** 값이 객체이고 배열 필드가 모두 배열인지 확인한다. 객체가 아니거나 하나라도 아니면 `server`다 */
export function requireArrayFields<T extends object>(
  value: unknown,
  keys: readonly (keyof T & string)[],
  status: number,
): T {
  if (typeof value !== "object" || value === null) {
    throw new ApiError("server", status);
  }
  const record = value as Record<string, unknown>;
  if (!keys.every((key) => Array.isArray(record[key]))) {
    throw new ApiError("server", status);
  }
  return value as T;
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
  options: ReadOptions = {},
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
