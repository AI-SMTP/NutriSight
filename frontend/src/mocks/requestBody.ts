// 모의 핸들러가 함께 쓰는 요청 본문 읽기. `handlers.ts`와 `chatHandlers.ts`가 서로 불러오지 않도록 따로 둔다.

/** JSON 본문. 읽을 수 없으면 `undefined`(검사기가 객체 아님으로 422 처리) */
export async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => undefined);
}
