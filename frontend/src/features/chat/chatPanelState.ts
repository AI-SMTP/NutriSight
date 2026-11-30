/**
 * 대화 패널의 화면 상태와 그 전환(대화 스펙 3.4, 3.6 '막기', 스펙 해석 메모 4·15·16). 순수 함수만 둔다.
 *
 * - 화면 상태(`PanelState`)는 고른 스레드, 선택 번호, 서버 스냅샷·로컬 턴·수신 기준 수(`turns`), 입력칸 값, 안내를
 *   담는다. 보내기 판정·서버 기록 렌더·질문 수신 판별은 이 상태만 읽고 메시지 자원의 `data`는 읽지 않는다(메모 15).
 *   메시지 자원의 응답은 열기 반영(`applyOpen`) 때 한 번 이 상태로 옮긴다.
 * - 선택 번호(`selectionSeq`)는 선택이 바뀔 때마다(자동 선택·목록에서 고름·새 대화·첫 질문용 생성·404 후속 선택)
 *   1 올린다. 404 뒤 목록 재조회 결과는 시작 때의 번호와 같을 때만 선택을 바꾼다(메모 16).
 * - 첫 질문용 선택(`firstQuestion`): 빈 대화의 첫 질문 때 만든 스레드다. 선택이 머무는 동안 메시지 자원의 결과를
 *   열기 반영·404 처리·자원 상태 표시에 쓰지 않는다(메모 4).
 */
import type { Thread, ThreadMessages } from "../../api/threads";
import type { Resource, ResourceView } from "../shared/useResource";
import {
  applyBaseConfirmation,
  canSendWithBase,
  composerAfterReceipt,
  isReceived,
  replaceWithServerRecord,
  startCreatedThread,
  type ChatTurnsState,
} from "./turns";
import { QUESTION_MAX_CHARS, type ChatNoticeKey } from "./messages";
import type { RecoveryReason, RecoveryStatus } from "./useChatRecovery";

/** 고른 스레드. `none`은 스레드 목록을 처음 읽기 전이다 */
export type Selection =
  | { readonly kind: "none" }
  | { readonly kind: "empty" }
  | { readonly kind: "thread"; readonly threadId: string; readonly firstQuestion: boolean };

export interface PanelState {
  readonly patientId: string;
  readonly selection: Selection;
  readonly selectionSeq: number;
  readonly turns: ChatTurnsState;
  /** 이번 선택에서 열기 반영한 메시지 자원의 `dataSeq` */
  readonly appliedDataSeq: number | null;
  /** 열기 반영한 응답이 `running = true`라 복구를 시작할 표시(그 응답의 `dataSeq`) */
  readonly recoverOnOpenSeq: number | null;
  /** 메시지 자원 404를 처리할 선택 번호 */
  readonly notFoundSeq: number | null;
  readonly composer: string;
  readonly notice: ChatNoticeKey | null;
  /** "새 대화" 생성 요청 중 */
  readonly creatingThread: boolean;
  /** 지금 복구·확인 회차의 까닭 */
  readonly recoveryReason: RecoveryReason | null;
  /** 실행 상태 확인에서 `running = true` 응답을 받음("이전 질문에 답하는 중입니다" 표시) */
  readonly runningSeen: boolean;
}

/** 화면 상태 저장소. `commit`은 마지막 상태로 바꾸고 바로 `read`에 반영한다(바뀐 것이 없으면 그대로 둔다) */
export interface PanelStore {
  read: () => PanelState;
  commit: (change: (state: PanelState) => PanelState) => void;
}

/** 서버 기록을 아직 모르는 선택의 턴 상태: 빈 기록, 기준 수 `unknown` */
const LOADING_TURNS: ChatTurnsState = Object.freeze({
  snapshot: Object.freeze({ messages: Object.freeze([]), running: false }),
  localTurns: Object.freeze([]),
  receiptBase: Object.freeze({ kind: "unknown" }),
});

export function initialPanelState(patientId: string): PanelState {
  return {
    patientId,
    selection: { kind: "none" },
    selectionSeq: 0,
    turns: LOADING_TURNS,
    appliedDataSeq: null,
    recoverOnOpenSeq: null,
    notFoundSeq: null,
    composer: "",
    notice: null,
    creatingThread: false,
    recoveryReason: null,
    runningSeen: false,
  };
}

export function selectedThreadId(selection: Selection): string | null {
  return selection.kind === "thread" ? selection.threadId : null;
}

/** 서버 기록을 열기 반영 없이 아는 선택: 빈 대화와 첫 질문용 선택(빈 기록·기준 수 0, 메모 4) */
function knownWithoutOpen(selection: Selection): boolean {
  return selection.kind === "empty" || (selection.kind === "thread" && selection.firstQuestion);
}

/** 이번 선택의 서버 기록을 패널 상태로 옮겼는가(빈 대화·첫 질문용 선택은 처음부터 참) */
export function isOpened(state: PanelState): boolean {
  return knownWithoutOpen(state.selection) || state.appliedDataSeq !== null;
}

/**
 * 선택을 바꾼다: 선택 번호를 올리고 이전 선택의 기록·턴·열기 표시를 지운다. 빈 대화와 첫 질문용 선택은 빈 기록·
 * 기준 수 0으로 곧바로 열린다. 입력칸·안내는 그대로 둔다(호출자가 정한다).
 */
export function changeSelection(state: PanelState, selection: Selection): PanelState {
  return {
    ...state,
    selection,
    selectionSeq: state.selectionSeq + 1,
    turns: knownWithoutOpen(selection) ? startCreatedThread() : LOADING_TURNS,
    appliedDataSeq: null,
    recoverOnOpenSeq: null,
    notFoundSeq: null,
    recoveryReason: null,
    runningSeen: false,
  };
}

/** 스레드 목록의 첫 항목(없으면 빈 대화)을 고른다. `exclude`(404가 난 스레드)는 건너뛴다 */
export function selectFirst(
  state: PanelState,
  threads: readonly Thread[],
  exclude: string | null = null,
): PanelState {
  const first = threads.find((thread) => thread.thread_id !== exclude);
  return changeSelection(
    state,
    first === undefined
      ? { kind: "empty" }
      : { kind: "thread", threadId: first.thread_id, firstQuestion: false },
  );
}

/** 스레드 목록을 처음 읽었을 때 고른 스레드가 없으면 첫 항목을 고른다 */
export function autoSelect(state: PanelState, threads: Resource<Thread[]>): PanelState {
  if (state.selection.kind !== "none" || threads.view !== "ready" || threads.data === null) {
    return state;
  }
  return selectFirst(state, threads.data);
}

type MessagesInput = Pick<Resource<ThreadMessages>, "view" | "dataSeq" | "data">;

/**
 * 열기 반영: 메시지 자원이 `ready`이고 그 `dataSeq`를 이번 선택에서 반영하지 않았으면 서버 기록으로 바꾼다.
 * 응답이 `running = true`이고 로컬 턴이 없으면 복구 시작 표시를 남긴다. 자원이 404면 404 처리 표시를 남긴다.
 * 첫 질문용 선택이면 아무것도 하지 않는다(메모 4).
 */
export function applyOpen(state: PanelState, messages: MessagesInput): PanelState {
  const { selection } = state;
  if (selection.kind !== "thread" || selection.firstQuestion) return state;
  if (messages.view === "not_found") {
    return state.notFoundSeq === state.selectionSeq
      ? state
      : { ...state, notFoundSeq: state.selectionSeq };
  }
  const { data, dataSeq } = messages;
  if (messages.view !== "ready" || data === null || dataSeq === state.appliedDataSeq) return state;
  const recover = data.running && state.turns.localTurns.length === 0;
  return {
    ...state,
    turns: replaceWithServerRecord(data),
    appliedDataSeq: dataSeq,
    recoverOnOpenSeq: recover ? dataSeq : null,
  };
}

/**
 * 고른 스레드 기록의 화면 상태. `hidden`은 기록 영역을 그리지 않는다: 고른 스레드가 없거나(목록 읽기 전) 메시지
 * 조회가 404일 때다(404 안내와 다시 고르기는 패널 안내가 맡는다). 빈 대화·첫 질문용 선택·열기 반영 뒤는 `ready`다.
 */
export type MessagesView = Exclude<ResourceView, "not_found"> | "hidden";

export function messagesViewOf(
  state: PanelState,
  messages: Pick<Resource<ThreadMessages>, "view">,
): MessagesView {
  if (state.selection.kind === "none") return "hidden";
  if (isOpened(state)) return "ready";
  return messages.view === "not_found" ? "hidden" : messages.view;
}

/** 앞뒤 공백을 뗀 길이가 1~2,000자인가 */
export function isValidQuestion(text: string): boolean {
  const length = text.trim().length;
  return length >= 1 && length <= QUESTION_MAX_CHARS;
}

/** 보내기를 막는 진행 상태(입력칸 값 제외)가 없는가(스펙 3.6 '막기' 표) */
export function isSendable(
  state: PanelState,
  threadsReady: boolean,
  recovery: RecoveryStatus,
): boolean {
  const { selection, turns } = state;
  if (selection.kind === "none" || !threadsReady || !isOpened(state) || state.creatingThread) {
    return false;
  }
  const phase = turns.localTurns.at(-1)?.phase;
  if (phase === "sending" || phase === "streaming" || phase === "recovering") return false;
  return !turns.snapshot.running && recovery === "idle" && canSendWithBase(turns.receiptBase);
}

/**
 * 막기 안내의 종류. `busy`는 "이전 질문에 답하는 중입니다"다. 복구 상한 뒤(`timed_out`)에는 막기 안내를 두지 않는다
 * (상한 안내와 "다시 확인"은 화면이 `recoveryStatus`로 보인다).
 */
export function blockKind(state: PanelState, recovery: RecoveryStatus): "busy" | null {
  if (recovery === "timed_out") return null;
  if (recovery === "polling" || recovery === "retrying") {
    const confirming =
      state.recoveryReason === "after_error" || state.recoveryReason === "after_conflict";
    // 실행 상태 확인의 첫 응답 전에는 보내기만 막는다(스펙 3.6 '막기')
    return confirming && !state.runningSeen ? null : "busy";
  }
  return state.turns.snapshot.running ? "busy" : null;
}

/** 상태 영역 문구의 종류(스펙 3.5 '접근성과 스크롤') */
export function liveKind(
  state: PanelState,
  recovery: RecoveryStatus,
): "answering" | "answered" | "failed" | "reconnecting" | null {
  // 상한 뒤에는 더 읽지 않으므로 "다시 읽는 중"을 알리지 않는다(막기 안내가 상한을 알린다)
  if (recovery === "timed_out") return null;
  const active = recovery === "polling" || recovery === "retrying";
  if (active && state.recoveryReason === "dropped") return "reconnecting";
  switch (state.turns.localTurns.at(-1)?.phase) {
    case "sending":
    case "streaming":
      return "answering";
    case "done":
      return "answered";
    case "error":
      return "failed";
    case "recovering":
      return "reconnecting";
    default:
      return null;
  }
}

/**
 * 404 처리의 목록 재조회도 실패했을 때: 그 스레드가 없어 더 확인할 수 없으므로, 보여 주던 서버 기록을 실행 중이 아닌
 * 기록으로 두고 로컬 턴을 비워 보내기를 풀어 둔다. 다시 보내면 404 처리를 다시 거친다.
 */
export function releaseAfterNotFound(state: PanelState): PanelState {
  const { messages } = state.turns.snapshot;
  return {
    ...state,
    turns: replaceWithServerRecord({ messages, running: false }),
    recoveryReason: null,
    runningSeen: false,
  };
}

/** 응답 전 네트워크 오류·5xx로 보낸 질문의 수신 판별 입력(스펙 3.6 '질문 수신 판별' 1) */
export interface PendingReceipt {
  readonly question: string;
  /** 보낼 때의 수신 기준 수 */
  readonly expectedIndex: number;
}

/**
 * 복구·확인 완료(`running = false` 응답)를 반영한다(스펙 3.6 '실행 상태 확인', 3.7 절차 2).
 * - `after_error`(기준 수 모드): 기준 수만 정하고 화면 기록·로컬 턴은 그대로 둔다.
 * - `after_conflict`·`dropped`·`running_on_open`: 서버 기록으로 통째로 바꾸고 로컬 턴을 비운다. `after_conflict`는
 *   409 안내를 지운다.
 * - `receipt`가 있으면(응답 전 네트워크 오류·5xx) 이어서 질문 수신 판별을 한다. 수신됨이면 연결 오류 안내를
 *   지우고, 미수신이면 미수신 안내를 보인다.
 */
export function applyRecoveryResult(
  state: PanelState,
  response: ThreadMessages,
  reason: RecoveryReason,
  receipt: PendingReceipt | null,
): PanelState {
  const base: PanelState = { ...state, recoveryReason: null, runningSeen: false };
  if (reason === "after_error") {
    return { ...base, turns: applyBaseConfirmation(state.turns, response) };
  }
  const turns = replaceWithServerRecord(response);
  if (reason === "after_conflict") {
    // 409 확인이 끝나 보내기가 다시 열리므로 409 안내를 지운다
    return { ...base, turns, notice: state.notice === "threadBusy" ? null : state.notice };
  }
  if (receipt === null) return { ...base, turns };
  const received = isReceived(response.messages, receipt.expectedIndex, receipt.question);
  const after = composerAfterReceipt(received, state.composer, receipt.question);
  const notice = after.showNotReceived
    ? "notReceived"
    : state.notice === "unreachable"
      ? null
      : state.notice;
  return { ...base, turns, composer: after.composer, notice };
}
