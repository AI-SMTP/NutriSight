// 임시 계약 호출 테스트 공용 도우미: 작은 JPEG 본문, 실패 오류 꺼내기, ApiError·AbortError 단언.
import { ApiError, type ApiErrorKind } from "../api/provisional";

/** JPEG 시그니처만 담은 작은 본문 */
export function jpegBlob(): Blob {
  return new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
}

/** 실패해야 하는 호출의 오류를 돌려준다. 성공하면 테스트를 실패시킨다 */
export function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("예외가 나야 한다");
    },
    (err: unknown) => err,
  );
}

/** 실패해야 하는 호출의 ApiError(kind·status)를 확인하고 그 오류를 돌려준다 */
export async function expectApiError(
  promise: Promise<unknown>,
  kind: ApiErrorKind,
  status?: number,
): Promise<ApiError> {
  const error = await failureOf(promise);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ kind, status });
  return error as ApiError;
}

/** 오류가 ApiError로 바뀌지 않은 취소 오류(`name === "AbortError"`)인지 확인한다 */
export function expectAbortError(error: unknown): void {
  expect(error).not.toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ name: "AbortError" });
}
