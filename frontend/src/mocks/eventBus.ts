// 모의 이벤트 버스. 처리 단계 런타임이 시스템 이벤트(6종)를 발행하고,
// 브라우저에서는 SSE 모의 핸들러가, Vitest에서는 테스트 발행기가 구독한다.
// 브라우저 API(`window`, `msw/browser`)를 쓰지 않아 node에서도 그대로 동작한다.
//
// 호환 레이어: 기존 `publish`·`subscribe`는 `photo.status_changed` 데이터만 다룬다.
// `publish(data)`는 `publishSystem({ name: "photo.status_changed", data })`와 같고,
// `subscribe`는 사진 이벤트의 데이터만 받는다. 6종 전체는 `publishSystem`·`subscribeSystem`으로 나른다.
import { PHOTO_STATUS_CHANGED_EVENT, type PhotoStatusChangedEvent } from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";

export type MockEventListener = (event: PhotoStatusChangedEvent) => void;
export type MockSystemEventListener = (event: SystemEvent) => void;

export interface EventBus {
  /** 지금 구독 중인 모두에게 사진 이벤트를 전달한다 */
  publish(event: PhotoStatusChangedEvent): void;
  /** 사진 이벤트(데이터만)를 구독하고 해제 함수를 돌려준다 */
  subscribe(listener: MockEventListener): () => void;
  /** 지금 구독 중인 모두에게 시스템 이벤트를 전달한다 */
  publishSystem(event: SystemEvent): void;
  /** 시스템 이벤트 6종을 이름과 함께 구독하고 해제 함수를 돌려준다 */
  subscribeSystem(listener: MockSystemEventListener): () => void;
}

export function createEventBus(): EventBus {
  let listeners: ReadonlySet<MockSystemEventListener> = new Set();

  function subscribeSystem(listener: MockSystemEventListener): () => void {
    listeners = new Set([...listeners, listener]);
    return () => {
      listeners = new Set([...listeners].filter((l) => l !== listener));
    };
  }

  function publishSystem(event: SystemEvent): void {
    // 전달 중 구독·해제가 일어나도 이번 발행 대상은 바뀌지 않는다(집합을 새로 만들어 바꾸므로).
    for (const listener of listeners) listener(event);
  }

  return {
    publish(event) {
      publishSystem({ name: PHOTO_STATUS_CHANGED_EVENT, data: event });
    },
    subscribe(listener) {
      return subscribeSystem((event) => {
        if (event.name === PHOTO_STATUS_CHANGED_EVENT) listener(event.data);
      });
    },
    publishSystem,
    subscribeSystem,
  };
}

/** 모의 API 전체가 공유하는 버스 */
export const eventBus: EventBus = createEventBus();
