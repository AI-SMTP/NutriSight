/**
 * 대화 패널의 전송 흐름: 질문 전송과 프레임 묶음 반영, 스레드 생성(첫 질문·새 대화), 복구·실행 상태 확인 연결,
 * 메시지 404 처리(대화 스펙 3.4·3.5·3.6·3.7, D3·D11, 스펙 해석 메모 2·4·12·16). `useChatPanel`이 화면 상태
 * 저장소(`PanelStore`)를 넘겨 부른다.
 *
 * - 턴마다 `AbortController`와 턴 번호를 둔다. 결과·이벤트는 지금 턴이고 취소되지 않았을 때만 반영한다. 자동
 *   재전송·재연결은 하지 않는다(D3).
 * - 진행 이벤트는 버퍼에 쌓아 프레임마다 `applyTurnEvents`로 한 번 반영한다. `card_updated`의 `onCardUpdated`는
 *   이벤트를 받을 때 바로 부른다. 턴이 끝나면 남은 버퍼를 바로 반영한 뒤 `finishLastTurn`을 적용한다.
 * - 실패 분류: `reason === "shutting_down"`을 먼저 보고, 그 밖의 실패는 `isOutcomeUnknown`(네트워크·5xx)이면 복구와
 *   질문 수신 판별, 409는 실행 상태 확인(409 모드), 404는 메시지 404 처리, 그 밖은 안내와 입력 유지다.
 * - 스레드 생성은 생성마다 `AbortController`와 생성 번호를 둔다. 환자 전환·언마운트·다른 스레드 선택(`leave`)이
 *   취소하고, 늦은 결과는 생성 번호와 취소 여부로 버린다.
 * - 404 처리는 시작 때의 선택 번호를 잡아 두고, 목록 재조회 결과가 `ok`이고 번호가 그대로일 때만 404가 난 스레드를
 *   뺀 첫 항목(없으면 빈 대화)을 고른다.
 */
import { useRef, useState, type RefObject } from "react";

import type { ChatStreamResult } from "../../api/chatEvents";
import { isOutcomeUnknown, toApiError, type ApiError } from "../../api/provisional";
import {
  createThread,
  getThreadMessages,
  postMessage,
  type Thread,
  type ThreadMessages,
} from "../../api/threads";
import type { FetchResult } from "../shared/useResource";
import { useLatestCallback } from "../shared/useLatestCallback";
import {
  applyRecoveryResult,
  changeSelection,
  isSendable,
  isValidQuestion,
  releaseAfterNotFound,
  selectedThreadId,
  selectFirst,
  type PanelState,
  type PanelStore,
  type PendingReceipt,
} from "./chatPanelState";
import type { ChatNoticeKey } from "./messages";
import {
  createActiveSlot,
  createFrameBuffer,
  type ActiveSlot,
  type FrameBuffer,
  type FrameScheduler,
} from "./sendSlots";
import { dropLastTurn, finishLastTurn, sendQuestion, type DropReason } from "./turns";
import { useChatRecovery, type ChatRecovery, type RecoveryReason } from "./useChatRecovery";

export interface ChatSendOptions {
  store: PanelStore;
  refetchThreads: () => Promise<FetchResult<Thread[]>>;
  /** 스레드 목록을 읽었는가(보내기 판정 입력) */
  threadsReady: boolean;
  onCardUpdated: () => void;
  scheduleFrame: FrameScheduler;
}

export interface ChatSend {
  recovery: ChatRecovery;
  /** 보내기 판정(부를 때의 상태)을 통과하면 입력칸의 질문을 보낸다 */
  send: () => void;
  newThread: () => void;
  /** 다른 스레드를 고른다(지금 선택이면 아무것도 하지 않는다) */
  selectThread: (threadId: string) => void;
  /** "다시 확인": 확인 첫 응답 표시를 지우고 마지막 까닭으로 처음부터 다시 읽는다 */
  recheck: () => void;
  /** 진행 중 생성·턴·복구를 모두 멈춘다(환자 전환·언마운트) */
  leave: () => void;
  startRecovery: (reason: RecoveryReason) => void;
  handleNotFound: () => void;
}

/** 흐름 함수들이 함께 쓰는 저장소·요청 칸·ref. 훅이 렌더마다 새로 묶는다 */
interface SendContext {
  readonly store: PanelStore;
  readonly refetchThreads: () => Promise<FetchResult<Thread[]>>;
  readonly threadsReady: boolean;
  readonly onCardUpdated: () => void;
  readonly turn: ActiveSlot;
  readonly creation: ActiveSlot;
  readonly frames: FrameBuffer;
  readonly recovery: ChatRecovery;
  /** 복구·확인이 읽는 스레드. 회차를 시작할 때 정한다 */
  readonly recoveryTarget: RefObject<string | null>;
  readonly pendingReceipt: RefObject<PendingReceipt | null>;
  /** 첫 질문의 턴이 복구로 끝나면 목록을 다시 읽어 제목을 반영한다 */
  readonly titleAfterRecovery: RefObject<boolean>;
}

/** 질문을 입력칸에 되돌린다. 사용자가 그사이 입력칸에 쓴 값이 있으면 그대로 둔다 */
function restoreComposer(state: PanelState, question: string): string {
  return state.composer === "" ? question : state.composer;
}

/** 스트림 전 실패: 마지막 턴을 빼고 질문을 되돌리고 안내를 보인다 */
function rejectTurn(
  state: PanelState,
  question: string,
  reason: DropReason,
  notice: ChatNoticeKey | null,
): PanelState {
  return {
    ...state,
    turns: dropLastTurn(state.turns, reason),
    composer: restoreComposer(state, question),
    notice: notice ?? state.notice,
  };
}

function creationNotice(error: unknown): ChatNoticeKey {
  return toApiError(error).kind === "not_found" ? "patientNotFound" : "unreachable";
}

// ── 복구·404 ──────────────────────────────────────────────────────────────

/** 진행 중 질문·프레임·복구를 멈춘다(생성은 그대로) */
function stopActive(ctx: SendContext): void {
  ctx.turn.abort();
  ctx.frames.discard();
  ctx.pendingReceipt.current = null;
  ctx.titleAfterRecovery.current = false;
  ctx.recovery.stop();
}

function leave(ctx: SendContext): void {
  ctx.creation.abort();
  // `recovery.stop()`은 `useChatRecovery`의 이어 시작(이펙트 재실행 때 끊긴 회차를 다시 시작)도 지운다.
  // 패널은 `<Activity>`로 숨기지 않으므로 이어 시작이 필요한 경우가 없어 받아들인다.
  stopActive(ctx);
}

function startRecovery(ctx: SendContext, reason: RecoveryReason): void {
  const threadId = selectedThreadId(ctx.store.read().selection);
  if (threadId === null) return;
  ctx.recoveryTarget.current = threadId;
  ctx.store.commit((s) =>
    s.recoveryReason === reason && !s.runningSeen
      ? s
      : { ...s, recoveryReason: reason, runningSeen: false },
  );
  ctx.recovery.start(reason);
}

/** 복구·확인 완료: 반영 뒤 모든 까닭에서 `onCardUpdated()`를 한 번 부른다(스펙 3.7) */
function completeRecovery(
  ctx: SendContext,
  response: ThreadMessages,
  reason: RecoveryReason,
): void {
  const receipt = ctx.pendingReceipt.current;
  const refreshTitle = ctx.titleAfterRecovery.current;
  ctx.pendingReceipt.current = null;
  ctx.titleAfterRecovery.current = false;
  ctx.store.commit((s) => applyRecoveryResult(s, response, reason, receipt));
  ctx.onCardUpdated();
  if (refreshTitle) void ctx.refetchThreads();
}

/**
 * 메시지 404: 안내를 보이고 목록을 다시 읽는다. 선택 번호가 그대로일 때만 결과를 쓴다(메모 16). `ok`면 404가 난
 * 스레드를 뺀 첫 항목(없으면 빈 대화)을 고르고, 재조회도 실패하면 잠긴 채 두지 않고 보내기를 풀어 둔다.
 */
function handleNotFound(ctx: SendContext): void {
  const { selectionSeq, selection } = ctx.store.read();
  const failed = selectedThreadId(selection);
  ctx.store.commit((s) => (s.notice === "threadNotFound" ? s : { ...s, notice: "threadNotFound" }));
  void ctx.refetchThreads().then((result) => {
    // 그사이 선택이 바뀌었으면(다른 스레드·새 대화·첫 질문용 생성) 선택·기록·안내를 건드리지 않는다
    if (result.status === "discarded" || ctx.store.read().selectionSeq !== selectionSeq) return;
    stopActive(ctx);
    ctx.store.commit((s) =>
      result.status === "ok" ? selectFirst(s, result.data, failed) : releaseAfterNotFound(s),
    );
  });
}

// ── 질문 턴 ───────────────────────────────────────────────────────────────

function finishStream(ctx: SendContext, result: ChatStreamResult, first: boolean): void {
  ctx.frames.flush();
  ctx.store.commit((s) => ({ ...s, turns: finishLastTurn(s.turns, result) }));
  if (result.end === "error") startRecovery(ctx, "after_error");
  if (result.end === "dropped") {
    ctx.titleAfterRecovery.current = first;
    startRecovery(ctx, "dropped");
  } else if (first) {
    void ctx.refetchThreads();
  }
}

/** 응답 전 네트워크 오류·5xx: 입력을 되돌리고 복구 뒤 질문 수신 판별을 한다 */
function recoverUnknownOutcome(ctx: SendContext, question: string, expectedIndex: number): void {
  ctx.store.commit((s) => ({
    ...s,
    turns: finishLastTurn(s.turns, { end: "dropped" }),
    composer: restoreComposer(s, question),
    notice: "unreachable",
  }));
  ctx.pendingReceipt.current = { question, expectedIndex };
  ctx.titleAfterRecovery.current = expectedIndex === 0;
  startRecovery(ctx, "dropped");
}

/** 스트림 전 실패 분류: `shutting_down` → 결과 모름(네트워크·5xx) → 409 → 404 → 그 밖 */
function failSend(
  ctx: SendContext,
  error: ApiError,
  question: string,
  expectedIndex: number,
): void {
  ctx.frames.discard();
  if (error.reason === "shutting_down") {
    ctx.store.commit((s) => rejectTurn(s, question, "rejected", "shuttingDown"));
  } else if (isOutcomeUnknown(error)) {
    recoverUnknownOutcome(ctx, question, expectedIndex);
  } else if (error.kind === "conflict") {
    ctx.store.commit((s) => rejectTurn(s, question, "thread_busy", "threadBusy"));
    startRecovery(ctx, "after_conflict");
  } else if (error.kind === "not_found") {
    ctx.store.commit((s) => rejectTurn(s, question, "rejected", null));
    handleNotFound(ctx);
  } else {
    const notice = error.kind === "invalid" ? "invalid" : "unreachable";
    ctx.store.commit((s) => rejectTurn(s, question, "rejected", notice));
  }
}

/**
 * 질문 POST를 보내고 스트림을 읽는다. 결과·이벤트는 지금 턴이고 우리 신호로 취소되지 않았을 때만 반영한다. 그때는
 * 실패가 무엇이든(우리 신호가 아닌 `AbortError` 포함) 턴 칸을 비우고 실패로 분류한다.
 */
function startTurn(ctx: SendContext, threadId: string, question: string, expectedIndex: number) {
  const { turn, frames } = ctx;
  const active = turn.begin();
  const live = () => turn.isLive(active);
  postMessage(threadId, question, {
    signal: active.controller.signal,
    onEvent: (event) => {
      if (!live() || event.name === "done" || event.name === "error") return;
      // 카드 갱신 알림은 프레임을 기다리지 않는다
      if (event.name === "card_updated") ctx.onCardUpdated();
      frames.push(event);
    },
  }).then(
    (result) => {
      if (!live()) return;
      turn.clear();
      finishStream(ctx, result, expectedIndex === 0);
    },
    (error: unknown) => {
      if (!live()) return;
      turn.clear();
      failSend(ctx, toApiError(error), question, expectedIndex);
    },
  );
}

// ── 스레드 생성 ───────────────────────────────────────────────────────────

/** 스레드를 만든다. 결과는 지금 생성이고 우리 신호로 취소되지 않았을 때만, 생성 칸을 비운 뒤 넘긴다 */
function runCreation(
  ctx: SendContext,
  onCreated: (thread: Thread, live: () => boolean) => void | Promise<void>,
  onFailed: (error: unknown) => void,
): void {
  const { creation, store } = ctx;
  const active = creation.begin();
  const live = () => creation.isLive(active);
  createThread(store.read().patientId, { signal: active.controller.signal }).then(
    (thread) => {
      if (live()) void onCreated(thread, live);
    },
    (error: unknown) => {
      if (!live()) return;
      creation.clear();
      onFailed(error);
    },
  );
}

/** 빈 대화의 첫 질문: 스레드를 만들고 그 스레드를 첫 질문용 선택으로 고른 뒤 보낸다 */
function createForFirst(ctx: SendContext, question: string): void {
  runCreation(
    ctx,
    (thread) => {
      ctx.creation.clear();
      const selection = {
        kind: "thread",
        threadId: thread.thread_id,
        firstQuestion: true,
      } as const;
      ctx.store.commit((s) => {
        const next = changeSelection(s, selection);
        return { ...next, turns: sendQuestion(next.turns, question) };
      });
      startTurn(ctx, thread.thread_id, question, 0);
    },
    (error) => ctx.store.commit((s) => rejectTurn(s, question, "rejected", creationNotice(error))),
  );
}

/** 보내기 판정: 부를 때의 상태로 본다(같은 렌더 안의 두 번째 호출도 막는다) */
function canSendNow(ctx: SendContext): boolean {
  const state = ctx.store.read();
  return (
    !ctx.turn.busy() &&
    !ctx.creation.busy() &&
    isSendable(state, ctx.threadsReady, ctx.recovery.status) &&
    isValidQuestion(state.composer)
  );
}

/** 입력칸의 질문을 보낸다. 보낼 때의 수신 기준 수가 그 질문의 기대 위치다 */
function send(ctx: SendContext): void {
  if (!canSendNow(ctx)) return;
  const state = ctx.store.read();
  const { receiptBase } = state.turns;
  // 판정을 통과했으면 기준 수는 `known`이다
  const expectedIndex = receiptBase.kind === "known" ? receiptBase.userCount : 0;
  const question = state.composer;
  ctx.store.commit((s) => ({
    ...s,
    composer: "",
    notice: null,
    turns: sendQuestion(s.turns, question),
  }));
  if (state.selection.kind === "empty") createForFirst(ctx, question);
  else if (state.selection.kind === "thread") {
    startTurn(ctx, state.selection.threadId, question, expectedIndex);
  }
}

/** 고른 스레드로 바꾼다(열기). 진행 중 질문·복구는 이미 멈춘 상태여야 한다 */
function openThread(ctx: SendContext, threadId: string): void {
  const selection = { kind: "thread", threadId, firstQuestion: false } as const;
  ctx.store.commit((s) => ({
    ...changeSelection(s, selection),
    creatingThread: false,
    notice: null,
  }));
}

/** "새 대화": 생성 성공 뒤 목록을 다시 읽고 새 스레드를 연다 */
function newThread(ctx: SendContext): void {
  if (ctx.creation.busy()) return;
  ctx.store.commit((s) => ({ ...s, creatingThread: true }));
  runCreation(
    ctx,
    async (thread, live) => {
      const listed = await ctx.refetchThreads();
      if (!live() || listed.status === "discarded") return;
      ctx.creation.clear();
      stopActive(ctx);
      openThread(ctx, thread.thread_id);
    },
    (error) =>
      ctx.store.commit((s) => ({ ...s, creatingThread: false, notice: creationNotice(error) })),
  );
}

function selectThread(ctx: SendContext, threadId: string): void {
  if (selectedThreadId(ctx.store.read().selection) === threadId) return;
  leave(ctx);
  openThread(ctx, threadId);
}

function recheck(ctx: SendContext): void {
  ctx.store.commit((s) => (s.runningSeen ? { ...s, runningSeen: false } : s));
  ctx.recovery.retry();
}

// ── 훅 ───────────────────────────────────────────────────────────────────

export function useChatSend(options: ChatSendOptions): ChatSend {
  const { store, refetchThreads, threadsReady } = options;
  const scheduleFrame = useLatestCallback(options.scheduleFrame);
  // 진행 중 턴·복구가 잡아 둔 ctx도 늘 마지막 렌더의 콜백을 부르게 한다
  const onCardUpdated = useLatestCallback(options.onCardUpdated);
  // 요청 칸·프레임 버퍼는 마운트 때 한 번 만든다
  const [turn] = useState(createActiveSlot);
  const [creation] = useState(createActiveSlot);
  const [frames] = useState(() => createFrameBuffer(store, scheduleFrame));
  const recoveryTarget = useRef<string | null>(null);
  const pendingReceipt = useRef<PendingReceipt | null>(null);
  const titleAfterRecovery = useRef(false);

  const recovery = useChatRecovery<ThreadMessages>({
    load: (signal) => getThreadMessages(recoveryTarget.current ?? "", { signal }),
    onComplete: (response, reason) => completeRecovery(ctx, response, reason),
    onRunning: () => store.commit((s) => (s.runningSeen ? s : { ...s, runningSeen: true })),
    onNotFound: () => handleNotFound(ctx),
  });
  const ctx: SendContext = {
    store,
    refetchThreads,
    threadsReady,
    onCardUpdated,
    turn,
    creation,
    frames,
    recovery,
    recoveryTarget,
    pendingReceipt,
    titleAfterRecovery,
  };

  return {
    recovery,
    send: useLatestCallback(() => send(ctx)),
    newThread: useLatestCallback(() => newThread(ctx)),
    selectThread: useLatestCallback((threadId: string) => selectThread(ctx, threadId)),
    recheck: useLatestCallback(() => recheck(ctx)),
    leave: useLatestCallback(() => leave(ctx)),
    startRecovery: useLatestCallback((reason: RecoveryReason) => startRecovery(ctx, reason)),
    handleNotFound: useLatestCallback(() => handleNotFound(ctx)),
  };
}
