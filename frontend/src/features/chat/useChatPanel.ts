/**
 * 화면 ③ 대화 패널 상태 훅(대화 스펙 3.4·3.5·3.6·3.7, G2·G4·G5·G6, D3·D5–D8·D11).
 *
 * - 자원 2개를 `useResource`로 읽는다: 스레드 목록(키 = 환자 ID), 메시지(키 = 고른 스레드 ID). 고른 스레드는
 *   화면 상태에만 둔다(URL·저장소 아님, D5).
 * - 화면 상태(`PanelState`, `chatPanelState.ts`)는 서버 스냅샷·로컬 턴·수신 기준 수·고른 스레드·선택 번호·입력칸·
 *   안내를 담는다. 보내기 판정·서버 기록 렌더·질문 수신 판별은 이 상태만 읽고, 메시지 자원의 `data`는 열기 반영 때
 *   한 번 옮기는 입력일 뿐이다(스펙 해석 메모 15). 그래서 복구·확인 조회가 `running = false`를 받으면 자원의
 *   `data.running`이 `true`로 남아 있어도 보내기가 열린다.
 * - 렌더 중에 같은 렌더 안에서 상태를 맞춘다: 환자가 바뀌면 이전 환자의 상태를 지우고(G2), 목록을 처음 읽으면
 *   첫 항목을 고르고, 메시지 자원이 새 `dataSeq`로 `ready`가 되면 열기 반영을 한다. 복구 시작과 404 처리처럼
 *   요청을 보내는 일은 그 결과로 남긴 표시를 이펙트가 받아 한다.
 * - 비동기 흐름은 저장소(`PanelStore`)로 마지막 상태를 읽고 바꾼다. 전송·생성·복구 연결은 `useChatSend.ts`다.
 * - 환자 전환·언마운트 때 진행 중 생성·질문·복구를 멈춘다(구독 해제, D11). 자원 조회는 `useResource`가 취소한다.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  getThreadMessages,
  listThreads,
  type Thread,
  type ThreadMessage,
  type ThreadMessages,
} from "../../api/threads";
import { useResource, type Resource, type ResourceView } from "../shared/useResource";
import {
  applyOpen,
  autoSelect,
  blockKind,
  initialPanelState,
  isOpened,
  isSendable,
  isValidQuestion,
  liveKind,
  selectedThreadId,
  type PanelState,
  type PanelStore,
} from "./chatPanelState";
import type { LocalTurn } from "./chatReducer";
import { CHAT_BLOCK, CHAT_NOTICES, CHAT_STATUS } from "./messages";
import type { FrameScheduler } from "./sendSlots";
import type { ReceiptBase } from "./turns";
import { useChatSend } from "./useChatSend";
import type { RecoveryStatus } from "./useChatRecovery";

export type { FrameScheduler } from "./sendSlots";

/** 기본 프레임 스케줄러: 애니메이션 프레임 */
const animationFrames: FrameScheduler = (callback) => {
  const id = requestAnimationFrame(() => callback());
  return () => cancelAnimationFrame(id);
};

export interface ChatPanelOptions {
  patientId: string;
  /** `card_updated`를 받을 때와 복구·확인이 끝날 때 부른다(추천 카드 다시 읽기) */
  onCardUpdated: () => void;
  /** 토큰 반영 프레임 스케줄러. 기본은 `requestAnimationFrame` */
  scheduleFrame?: FrameScheduler;
}

export interface ChatPanel {
  /** 스레드 목록(응답 순서 그대로). `view`·`refetch`("다시 시도")를 화면이 쓴다 */
  threads: Resource<Thread[]>;
  /** 메시지 자원. 보내기 판정·기록 렌더에 쓰지 않는다("다시 시도"·진단용) */
  messageResource: Resource<ThreadMessages>;
  selectedThreadId: string | null;
  /** 빈 대화(스레드 없음, 첫 질문 때 만든다) */
  isEmptyThread: boolean;
  /** 고른 스레드 기록의 조회 상태. 빈 대화·첫 질문용 선택·열기 반영 뒤는 `ready` */
  messagesView: ResourceView;
  /** 서버 기록(마지막으로 반영한 응답) */
  messages: readonly ThreadMessage[];
  /** 서버 스냅샷의 실행 중 여부 */
  running: boolean;
  localTurns: readonly LocalTurn[];
  receiptBase: ReceiptBase;
  composer: string;
  /** 늘 같은 함수다 */
  setComposer: (value: string) => void;
  /** 진행 상태와 입력(1~2,000자)이 모두 보내기를 허용함 */
  canSend: boolean;
  /** 부를 때의 상태로 보내기를 판정한다. 늘 같은 함수다 */
  send: () => void;
  /** "새 대화" 요청 중(버튼을 막는다) */
  creatingThread: boolean;
  newThread: () => void;
  selectThread: (threadId: string) => void;
  /** 오류·수신 판별 안내(스펙 3.6) */
  notice: string | null;
  /** 보내기를 막는 이유("이전 질문에 답하는 중입니다"·복구 상한 안내) */
  blockNotice: string | null;
  /** 상태 영역(`role="status"`) 문구 */
  liveStatus: string | null;
  recoveryStatus: RecoveryStatus;
  /** "다시 확인"(복구 상한 뒤) */
  recheck: () => void;
}

/** 필드가 그대로면 같은 객체를 돌려준다(`useResource`는 렌더마다 새 객체를 만든다) */
function useStableResource<T>(resource: Resource<T>): Resource<T> {
  const { data, view, refreshError, dataSeq, lastSentSeq, refetch } = resource;
  return useMemo(
    () => ({ data, view, refreshError, dataSeq, lastSentSeq, refetch }),
    [data, view, refreshError, dataSeq, lastSentSeq, refetch],
  );
}

function messagesViewOf(state: PanelState, messages: Resource<ThreadMessages>): ResourceView {
  const { selection } = state;
  if (selection.kind === "none") return "loading";
  if (isOpened(state)) return "ready";
  return messages.view;
}

/**
 * 자원 2개와 렌더 중 맞춘 화면 상태: 환자가 바뀌면 이전 환자의 상태를 지우고, 목록을 처음 읽으면 첫 항목을 고르고,
 * 메시지 자원이 새 `dataSeq`로 `ready`가 되면 열기 반영을 한다. 비동기 흐름은 저장소로 마지막 상태를 읽고 바꾸며,
 * 커밋 직후 저장소가 이 상태를 읽게 맞춘다.
 */
function usePanelState(patientId: string) {
  const [stored, setStored] = useState(() => initialPanelState(patientId));
  const latestRef = useRef(stored);
  const store = useMemo<PanelStore>(
    () => ({
      read: () => latestRef.current,
      commit: (change) => {
        const next = change(latestRef.current);
        if (next === latestRef.current) return;
        latestRef.current = next;
        setStored(next);
      },
    }),
    [],
  );
  const keyed = stored.patientId === patientId ? stored : initialPanelState(patientId);
  const threads = useStableResource(
    useResource<Thread[]>({ key: patientId, load: (signal) => listThreads(patientId, { signal }) }),
  );
  const selected = autoSelect(keyed, threads);
  const threadKey = selectedThreadId(selected.selection);
  const messages = useStableResource(
    useResource<ThreadMessages>({
      key: threadKey,
      load: (signal) => getThreadMessages(threadKey ?? "", { signal }),
    }),
  );
  const state = applyOpen(selected, messages);
  if (state !== stored) setStored(state);
  useLayoutEffect(() => {
    latestRef.current = state;
  });
  return { state, store, threads, messages };
}

export function useChatPanel(options: ChatPanelOptions): ChatPanel {
  const { patientId, onCardUpdated, scheduleFrame = animationFrames } = options;
  const { state, store, threads, messages } = usePanelState(patientId);
  const threadsReady = threads.view === "ready";
  const chat = useChatSend({
    store,
    refetchThreads: threads.refetch,
    threadsReady,
    onCardUpdated,
    scheduleFrame,
  });
  const { leave, startRecovery, handleNotFound, send, newThread, selectThread, recheck } = chat;
  const recoveryStatus = chat.recovery.status;

  // 환자 전환·언마운트: 진행 중 생성·질문·복구를 멈춘다. 같은 틱에 도착한 응답이 이전 환자·언마운트된 패널에
  // 반영되지 않게, 커밋과 함께 도는 layout effect 정리에서 멈춘다
  useLayoutEffect(() => leave, [patientId, leave]);
  useEffect(() => {
    if (state.recoverOnOpenSeq !== null) startRecovery("running_on_open");
  }, [state.recoverOnOpenSeq, startRecovery]);
  useEffect(() => {
    if (state.notFoundSeq !== null) handleNotFound();
  }, [state.notFoundSeq, handleNotFound]);

  const setComposer = useCallback(
    (value: string) => store.commit((s) => (s.composer === value ? s : { ...s, composer: value })),
    [store],
  );
  const { snapshot, localTurns, receiptBase } = state.turns;
  const selected = selectedThreadId(state.selection);
  const isEmptyThread = state.selection.kind === "empty";
  const messagesView = messagesViewOf(state, messages);
  const { composer, creatingThread } = state;
  const canSend = isSendable(state, threadsReady, recoveryStatus) && isValidQuestion(composer);
  const block = blockKind(state, recoveryStatus);
  const live = liveKind(state, recoveryStatus);
  const notice =
    state.notice !== null
      ? CHAT_NOTICES[state.notice]
      : threads.view === "not_found"
        ? CHAT_NOTICES.patientNotFound
        : null;
  const blockNotice = block === null ? null : CHAT_BLOCK[block];
  const liveStatus = live === null ? null : CHAT_STATUS[live];

  return useMemo(
    () => ({
      threads,
      messageResource: messages,
      selectedThreadId: selected,
      isEmptyThread,
      messagesView,
      messages: snapshot.messages,
      running: snapshot.running,
      localTurns,
      receiptBase,
      composer,
      setComposer,
      canSend,
      send,
      creatingThread,
      newThread,
      selectThread,
      notice,
      blockNotice,
      liveStatus,
      recoveryStatus,
      recheck,
    }),
    [
      threads,
      messages,
      selected,
      isEmptyThread,
      messagesView,
      snapshot,
      localTurns,
      receiptBase,
      composer,
      setComposer,
      canSend,
      send,
      creatingThread,
      newThread,
      selectThread,
      notice,
      blockNotice,
      liveStatus,
      recoveryStatus,
      recheck,
    ],
  );
}
