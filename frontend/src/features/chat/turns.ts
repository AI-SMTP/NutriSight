/**
 * 대화 패널의 턴 목록 전환·수신 기준 수·질문 수신 판별(대화 스펙 3.4 '턴 목록의 전환 규칙' 표, 3.6
 * '실행 상태 확인'·'질문 수신 판별', D7). 순수 함수만 둔다.
 *
 * | 시점                                 | 함수                      | 서버 스냅샷   | 로컬 턴                | 수신 기준 수                          |
 * | ------------------------------------ | ------------------------- | ------------- | ---------------------- | ------------------------------------- |
 * | 스레드 열기·409 뒤 `running = false`·복구 완료 | `replaceWithServerRecord` | 응답으로 바꿈 | 비움        | 응답 `user` 수(`running`이면 `unknown`) |
 * | 첫 질문용 스레드 시작                | `startCreatedThread`      | 빈 기록       | 비움                   | `known 0`                             |
 * | 질문을 보냄                          | `sendQuestion`            | 그대로        | `sending` 턴 더함      | 그대로(= 기대 위치)                   |
 * | 진행 이벤트                          | `applyTurnEvents`         | 그대로        | 마지막 턴만 바뀜       | 그대로                                |
 * | 스트림 결과 `done`                   | `finishLastTurn`          | 그대로        | 마지막 턴 `done`       | +1(`unknown`이면 그대로)              |
 * | 스트림 결과 `error`                  | `finishLastTurn`          | 그대로        | 마지막 턴 `error`      | `unknown`                             |
 * | 스트림 결과 `dropped`·응답 전 네트워크 오류·5xx | `finishLastTurn` | 그대로     | 마지막 턴 `recovering` | 그대로                                |
 * | 422·404·503 / 409                    | `dropLastTurn`            | 그대로        | 마지막 턴 뺌           | 그대로 / `unknown`                    |
 * | 기준 수 모드 확인 응답               | `applyBaseConfirmation`   | 그대로        | 그대로                 | `running = false`면 응답 `user` 수    |
 *
 * - 기준 수는 `running = false` 응답, 첫 질문용 스레드 시작(0), `done`으로만 정해진다. `error` 턴의 질문은
 *   저장되지 않았을 수 있어 더하지 않는다.
 * - 마지막 턴이 이미 `done`·`error`면 `applyTurnEvents`·`finishLastTurn`은 상태를 그대로 돌려준다. 같은 턴의
 *   `done`이 기준 수를 두 번 올리지 않고, 복구가 오류 턴의 `phase`를 바꾸지 않는다(스펙 3.7 절차 1).
 * - 서버 기록과 로컬 턴을 짝짓지 않고 통째로 바꾼다(메시지에 ID가 없음, D7).
 * - 모든 함수는 새 객체를 돌려주되 바뀌지 않은 스냅샷·턴·기준 수 객체는 그대로 재사용한다.
 */
import type { ChatStreamResult } from "../../api/chatEvents";
import type { ThreadMessage } from "../../api/threads";
import {
  applyChatEvents,
  finishTurn,
  newTurn,
  type LocalTurn,
  type ProgressEvent,
} from "./chatReducer";

/** 그 스레드에서 서버에 기록된 `user` 질문 수. 모르면 `unknown`이고 보내기를 막는다 */
export type ReceiptBase =
  { readonly kind: "known"; readonly userCount: number } | { readonly kind: "unknown" };

/** 마지막으로 반영한 `GET .../messages` 응답의 기록과 실행 상태 */
export interface ServerSnapshot {
  readonly messages: readonly ThreadMessage[];
  readonly running: boolean;
}

export interface ChatTurnsState {
  readonly snapshot: ServerSnapshot;
  readonly localTurns: readonly LocalTurn[];
  readonly receiptBase: ReceiptBase;
}

export interface TurnEventsResult {
  readonly state: ChatTurnsState;
  /** 반영한 이벤트에 `card_updated`가 있음 */
  readonly notifyCardUpdated: boolean;
}

/** 스트림 전 실패의 종류. 422·404·503은 `rejected`, 409는 `thread_busy`(기준 수를 `unknown`으로) */
export type DropReason = "thread_busy" | "rejected";

const UNKNOWN_BASE: ReceiptBase = Object.freeze({ kind: "unknown" });

function countUsers(messages: readonly ThreadMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role === "user") count += 1;
  }
  return count;
}

function knownBase(userCount: number): ReceiptBase {
  return { kind: "known", userCount };
}

/** `running = true`면 `unknown`, 아니면 응답의 `user` 수 */
function baseFromResponse(response: ServerSnapshot): ReceiptBase {
  return response.running ? UNKNOWN_BASE : knownBase(countUsers(response.messages));
}

/** 진행 이벤트·턴 끝을 받을 수 있는 마지막 턴. 없거나 이미 끝났으면(`done`·`error`) `undefined` */
function openLastTurn(state: ChatTurnsState): LocalTurn | undefined {
  const last = state.localTurns.at(-1);
  if (last === undefined || last.phase === "done" || last.phase === "error") return undefined;
  return last;
}

/**
 * 서버 기록으로 통째로 바꾼다: 스레드 열기, 409 뒤 `running = false` 응답 반영, 복구 완료.
 * 응답이 `running = true`면 기준 수는 `unknown`이다(복구가 정한다).
 */
export function replaceWithServerRecord(response: ServerSnapshot): ChatTurnsState {
  return {
    snapshot: { messages: response.messages, running: response.running },
    localTurns: [],
    receiptBase: baseFromResponse(response),
  };
}

/** 빈 대화의 첫 질문 때 만든 스레드를 고름(열기가 아님, 스펙 해석 메모 4) */
export function startCreatedThread(): ChatTurnsState {
  return replaceWithServerRecord({ messages: [], running: false });
}

/** 질문을 보냄: `sending` 턴을 끝에 더한다. 기대 위치는 보내기 전의 `receiptBase`다 */
export function sendQuestion(state: ChatTurnsState, question: string): ChatTurnsState {
  return { ...state, localTurns: [...state.localTurns, newTurn(question)] };
}

/** 진행 이벤트를 마지막 턴에 반영한다. 받을 턴이 없거나 바뀐 것이 없으면 상태를 그대로 돌려준다 */
export function applyTurnEvents(
  state: ChatTurnsState,
  events: readonly ProgressEvent[],
): TurnEventsResult {
  const last = openLastTurn(state);
  if (last === undefined) return { state, notifyCardUpdated: false };
  const { turn, notifyCardUpdated } = applyChatEvents(last, events);
  if (turn === last) return { state, notifyCardUpdated };
  return { state: { ...state, localTurns: state.localTurns.with(-1, turn) }, notifyCardUpdated };
}

/**
 * 스트림 결과로 마지막 턴을 끝낸다. `done`은 기준 수 +1(`unknown`이면 그대로), `error`는 `unknown`,
 * `dropped`(응답 전 네트워크 오류·5xx 포함)는 그대로다.
 */
export function finishLastTurn(state: ChatTurnsState, result: ChatStreamResult): ChatTurnsState {
  const last = openLastTurn(state);
  if (last === undefined) return state;
  const base = state.receiptBase;
  let receiptBase = base;
  if (result.end === "error") receiptBase = UNKNOWN_BASE;
  if (result.end === "done" && base.kind === "known") receiptBase = knownBase(base.userCount + 1);
  return {
    ...state,
    localTurns: state.localTurns.with(-1, finishTurn(last, result)),
    receiptBase,
  };
}

/** 스트림 전 실패: 마지막 턴을 뺀다. 409 `thread_busy`면 기준 수 `unknown`(실행 상태 확인이 정한다) */
export function dropLastTurn(state: ChatTurnsState, reason: DropReason): ChatTurnsState {
  return {
    ...state,
    localTurns: state.localTurns.slice(0, -1),
    receiptBase: reason === "thread_busy" ? UNKNOWN_BASE : state.receiptBase,
  };
}

/**
 * 기준 수 모드(`error` 뒤) 확인 응답: `running = false`면 기준 수만 응답 `user` 수로 정하고 화면 기록과
 * 로컬 턴(오류 턴 포함)은 그대로 둔다. `running = true`면 상태를 그대로 돌려준다.
 */
export function applyBaseConfirmation(
  state: ChatTurnsState,
  response: ServerSnapshot,
): ChatTurnsState {
  if (response.running) return state;
  return { ...state, receiptBase: baseFromResponse(response) };
}

/** 기준 수를 알 때만 보낼 수 있다 */
export function canSendWithBase(base: ReceiptBase): boolean {
  return base.kind === "known";
}

/**
 * 질문 수신 판별: 기록의 `expectedIndex`번째(0부터) `user` 메시지의 `text`가 질문의 앞뒤 공백을 뗀 값과
 * 같으면 수신됨이다. 서버는 질문을 앞뒤 공백을 뗀 값으로 저장한다.
 */
export function isReceived(
  record: readonly ThreadMessage[],
  expectedIndex: number,
  question: string,
): boolean {
  // JS `trim()`과 Python `str.strip()`은 드문 제어 문자·BOM에서만 달라 파일럿에서는 받아들인다.
  const expected = question.trim();
  let userIndex = 0;
  for (const message of record) {
    if (message.role !== "user") continue;
    if (userIndex === expectedIndex) return message.text === expected;
    userIndex += 1;
  }
  return false;
}

export interface ComposerAfterReceipt {
  readonly composer: string;
  /** "질문이 전달되지 않았습니다. 다시 보내세요."를 보임 */
  readonly showNotReceived: boolean;
}

/**
 * 수신 판별 뒤 입력칸: 수신됨이고 입력칸이 되돌린 질문 그대로면 비운다. 사용자가 고쳤으면 그대로 둔다.
 * 미수신이면 입력칸을 그대로 두고 미수신 안내를 보인다.
 */
export function composerAfterReceipt(
  received: boolean,
  composer: string,
  sentQuestion: string,
): ComposerAfterReceipt {
  if (!received) return { composer, showNotReceived: true };
  return { composer: composer === sentQuestion ? "" : composer, showNotReceived: false };
}
