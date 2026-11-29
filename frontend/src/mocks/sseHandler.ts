/**
 * `GET /api/events` SSE 모의 핸들러. 모의 이벤트 버스의 시스템 이벤트(6종)를
 * 연결된 `EventSource`에 `event: <이벤트 이름>` 메시지(데이터는 JSON)로 내보낸다.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` 'SSE 구독', 'MSW 처리 단계'(MSW 모의와 이벤트 경로).
 *   이벤트 이름·데이터는 `api/systemEvents.ts`(정본 이벤트 표)를 따른다.
 * - 브라우저 워커(`browser.ts`)만 쓴다. Vitest는 SSE 대신 `api/events.tsx`의 주입식 구독을 쓴다.
 * - msw `sse()`는 만들 때 `EventSource`가 있어야 하므로 모듈을 불러올 때가 아니라 호출할 때 만든다.
 */
import { sse, type ServerSentEventMessage } from "msw/sse";

import { EVENTS_PATH } from "../api/provisional";
import type { SystemEventDataMap } from "../api/systemEvents";
import { eventBus as sharedBus, type EventBus } from "./eventBus";

/**
 * 연결 직후 보내는 재연결 간격(ms). 첫 프레임을 곧바로 보내야 응답이 열린다
 * (msw node 인터셉터는 첫 덩어리가 올 때까지 fetch 응답을 넘기지 않는다).
 */
export const SSE_RETRY_MS = 2000;

export function createEventsHandler(bus: Pick<EventBus, "subscribeSystem"> = sharedBus) {
  return sse<SystemEventDataMap>(EVENTS_PATH, ({ client, request }) => {
    client.send({ retry: SSE_RETRY_MS });
    const unsubscribe = bus.subscribeSystem((event) => {
      // 이름·데이터 짝은 버스의 `SystemEvent` 유니온이 보장한다. 두 필드를 따로 꺼내면 TypeScript가
      // 짝을 잃으므로(상관 유니온) msw 메시지 타입으로 단언한다.
      client.send({
        event: event.name,
        data: event.data,
      } as ServerSentEventMessage<SystemEventDataMap>);
    });
    // 탭을 닫거나 EventSource를 닫아 요청이 중단되면 버스 구독도 끊는다.
    request.signal.addEventListener("abort", unsubscribe, { once: true });
  });
}
