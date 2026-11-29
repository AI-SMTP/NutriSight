// 취소 테스트 공용 도우미: 닫히지 않는 응답 본문, 취소될 때까지 붙잡는 핸들러 대기, 헤더 도착 뒤 취소.
import { failureOf } from "./apiError";

/** 첫 청크만 보내고 닫지 않는 본문: 응답 헤더는 도착하지만 본문 읽기가 끝나지 않는다 */
export function openBody(firstChunk: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode(firstChunk));
    },
  });
}

/**
 * 모의 핸들러가 받은 요청이 취소될 때까지 기다린다. `delay("infinite")`와 달리 취소되면 끝나므로
 * 테스트가 끝난 뒤 대기 중인 핸들러가 남지 않는다.
 */
export function untilAborted(request: Request): Promise<void> {
  const { signal } = request;
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * `call`을 시작하고 `fetch`가 `Response`로 끝난 뒤(= 헤더가 도착한 뒤) `controller`를 취소해, 그 호출의
 * 실패 오류를 돌려준다. 이 뒤의 취소는 본문 읽기에서만 드러난다. `call`은 `fetch`를 한 번만 불러야 한다.
 */
export async function abortAfterHeaders(
  call: () => Promise<unknown>,
  controller: AbortController,
  abortReason?: unknown,
): Promise<unknown> {
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  try {
    const pending = failureOf(call());
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1), { interval: 1 });
    const response = await fetchSpy.mock.results[0]!.value;
    expect(response).toBeInstanceOf(Response);
    controller.abort(abortReason);
    return await pending;
  } finally {
    fetchSpy.mockRestore();
  }
}
