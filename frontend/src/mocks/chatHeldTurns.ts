/**
 * 기록을 보류한 끊김 턴의 마무리 함수 보관소(대화 모의 개발용 전역 `chat.dropNextStream({ hold: true })`).
 *
 * - 질문 핸들러(`chatHandlers.ts`)는 보류 표시가 있는 끊김 턴의 마무리(기록·실행 중 해제)를 타이머 대신 여기에 맡긴다.
 *   개발용 전역 `chat.releaseDroppedTurn()`(`devGlobal.ts`)이 맡긴 마무리를 부른다. E2E가 복구 중 상태를 기록
 *   타이머와 경쟁하지 않고 보게 하는 계약이다(`finishAll()`과 같은 취지).
 * - msw를 불러오지 않아 개발 전역이 핸들러 모듈 없이 쓴다. `mockState.reset()`이 보류된 마무리를 버린다.
 */
import { mockState } from "./state";

let held: ReadonlySet<() => void> = new Set();

mockState.onReset(() => {
  held = new Set();
});

/** 마무리를 맡긴다. 돌려준 함수는 맡긴 마무리를 부르지 않고 뺀다(턴 취소용) */
export function holdTurnFinish(finish: () => void): () => void {
  held = new Set([...held, finish]);
  return () => {
    held = new Set([...held].filter((f) => f !== finish));
  };
}

/** 맡긴 마무리를 모두 부른다. 없으면 던진다(해제 시점이 어긋난 E2E를 드러낸다) */
export function releaseHeldTurns(): void {
  const finishes = [...held];
  if (finishes.length === 0) throw new Error("보류된 끊김 턴이 없습니다");
  held = new Set();
  for (const finish of finishes) finish();
}
