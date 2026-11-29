/**
 * 화면 ④(시스템 처리 상태)의 사진 목록·재시도 API 호출.
 *
 * - 정본: `docs/specs/photo-pipeline.md` 'HTTP API' 표의 `GET /photos`·`POST /photos/{id}/retry`.
 * - `provisional.ts`와 같은 규칙(공용 요청 도우미, `ApiError.kind` 분류)을 따른다.
 */
import { apiClient } from "./client";
import type { components } from "./generated/schema";
import {
  CALL_OPTIONS,
  readArrayBody,
  readBody,
  segment,
  send,
  type Meal,
  type ReadOptions,
} from "./provisional";

type Schemas = components["schemas"];

/** `GET /api/photos` 원소: 끼니의 현재 식후 사진 하나의 처리 상태 */
export type PhotoStatusView = Schemas["PhotoStatusView"];
/** `POST /api/photos/{id}/retry` 202 */
export type RetryAccepted = Schemas["RetryAccepted"];

/** `GET /api/photos?date=&meal=` — 끼니의 식후 사진 처리 상태 목록. 404는 배식 계획 없음 */
export async function listPhotos(
  date: string,
  meal: Meal,
  options: ReadOptions = {},
): Promise<PhotoStatusView[]> {
  const { signal } = options;
  const params = { query: { date, meal } };
  const response = await send(
    () => apiClient.GET("/api/photos", { params, signal, ...CALL_OPTIONS }),
    signal,
  );
  return readArrayBody<PhotoStatusView>(response, signal);
}

/** `POST /api/photos/{id}/retry` — 실패한 식후 사진 다시 처리(202) */
export async function retryPhoto(photoId: string): Promise<RetryAccepted> {
  const params = { path: { photo_id: segment(photoId) } };
  const response = await send(() =>
    apiClient.POST("/api/photos/{photo_id}/retry", { params, ...CALL_OPTIONS }),
  );
  return readBody<RetryAccepted>(response, ["photo_id", "status"]);
}
