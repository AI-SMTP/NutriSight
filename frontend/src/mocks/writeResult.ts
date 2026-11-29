// 성공한 모의 쓰기 결과의 저장·발행 경로. 핸들러의 `commit`, 처리 단계 런타임, 개발 전역이 함께 써서
// "상태를 먼저 저장하고 이벤트를 차례로 발행한다"는 순서를 한 곳에 둔다(구독자가 이벤트를 받을 때
// 다시 읽으면 이미 새 상태다).
import type { SystemEvent } from "../api/systemEvents";
import { eventBus } from "./eventBus";
import { mockState } from "./state";
import type { MockState } from "./types";

/** 성공한 쓰기 결과. `Extra`는 호출자가 더 싣는 필드(예: 전량 기록의 환자 ID) */
export type WriteSuccess<T, Extra extends object = object> = {
  readonly ok: true;
  readonly state: MockState;
  readonly value: T;
  readonly events: readonly SystemEvent[];
} & Extra;

/** 실패한 쓰기 결과. 응답 상태 코드와 선택 `detail`(없으면 상태 코드별 기본 문구) */
export interface WriteFailure {
  readonly ok: false;
  readonly status: 404 | 409 | 422;
  readonly detail?: unknown;
}

/** 이벤트를 함께 돌려주는 쓰기 결과. 핸들러 `commit`이 저장 뒤 `events`를 차례로 발행한다 */
export type WriteOutcome<T, Extra extends object = object> = WriteSuccess<T, Extra> | WriteFailure;

/** `next`를 저장한 뒤 `events`를 차례로 발행하고 저장한 상태를 돌려준다 */
export function saveAndPublish(next: MockState, events: readonly SystemEvent[]): MockState {
  const saved = mockState.update(() => next);
  for (const event of events) eventBus.publishSystem(event);
  return saved;
}
