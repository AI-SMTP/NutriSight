/**
 * 대화 패널 전송 흐름(`useChatSend.ts`)의 부품: 진행 중 요청 칸(턴·생성)과 진행 이벤트의 프레임 묶음 버퍼(대화 스펙
 * 3.5 '토큰 반영은 애니메이션 프레임 단위로 묶어 렌더한다'). 훅이 마운트 때 한 번 만들어 계속 쓴다.
 *
 * - 요청 칸은 요청마다 번호와 `AbortController`를 둔다. 새로 시작하거나 취소하면 이전 요청의 결과는 `isLive`가 거짓이라
 *   버려진다.
 * - 프레임 버퍼는 받은 이벤트를 쌓았다가 프레임마다 `applyTurnEvents`로 한 번 반영한다. `flush`는 프레임을 기다리지
 *   않고 바로 반영한다(턴 끝).
 */
import type { PanelStore } from "./chatPanelState";
import type { ProgressEvent } from "./chatReducer";
import { applyTurnEvents } from "./turns";

/** 프레임 스케줄러. 콜백을 다음 프레임에 부르고 취소 함수를 돌려준다 */
export type FrameScheduler = (callback: () => void) => () => void;

/** 진행 중 요청 하나(턴·생성)의 번호와 취소 */
interface Active {
  readonly id: number;
  readonly controller: AbortController;
}

/** 요청 칸 하나(턴 또는 생성). 지금 요청만 살아 있고, 새로 시작하거나 취소하면 이전 결과를 버린다 */
export interface ActiveSlot {
  begin: () => Active;
  isLive: (active: Active) => boolean;
  busy: () => boolean;
  clear: () => void;
  abort: () => void;
}

export interface FrameBuffer {
  /** 남은 이벤트를 바로 반영한다 */
  flush: () => void;
  push: (event: ProgressEvent) => void;
  discard: () => void;
}

export function createActiveSlot(): ActiveSlot {
  let slot: Active | null = null;
  let seq = 0;
  return {
    begin: () => {
      seq += 1;
      slot = { id: seq, controller: new AbortController() };
      return slot;
    },
    isLive: (active) => slot?.id === active.id && !active.controller.signal.aborted,
    busy: () => slot !== null,
    clear: () => {
      slot = null;
    },
    abort: () => {
      slot?.controller.abort();
      slot = null;
    },
  };
}

/** 진행 이벤트 버퍼. 버퍼는 이 객체만 쓰는 내부 배열이라 제자리에 쌓고, 반영·버림 때 새 배열로 바꾼다 */
export function createFrameBuffer(store: PanelStore, scheduleFrame: FrameScheduler): FrameBuffer {
  let buffer: ProgressEvent[] = [];
  let cancel: (() => void) | null = null;
  const discard = () => {
    cancel?.();
    cancel = null;
    buffer = [];
  };
  const flush = () => {
    const events = buffer;
    discard();
    if (events.length === 0) return;
    store.commit((s) => {
      const turns = applyTurnEvents(s.turns, events).state;
      return turns === s.turns ? s : { ...s, turns };
    });
  };
  const push = (event: ProgressEvent) => {
    buffer.push(event);
    if (cancel !== null) return;
    cancel = scheduleFrame(() => {
      cancel = null;
      flush();
    });
  };
  return { flush, push, discard };
}
