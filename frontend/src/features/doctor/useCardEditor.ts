/**
 * 추천 카드 편집 상태 기계(스펙 3.6 '수정 (PATCH)'·'오류'·'stale 뒤 다시 저장', 계획 T12.3).
 * `RecommendationPanel`(키 = 환자 ID)이 보유한다. 환자를 바꾸면 패널과 함께 사라진다.
 *
 * 편집 세션:
 * - "수정"으로 편집을 시작할 때마다 세션 번호(`editSessionId`)를 1 올린다 (제안). 편집 중이 아니면 세션은 `null`이다.
 * - 시작할 때 대상 카드 ID·`updated_at` 기준값·항목 초안 사본을 잡는다. SSE 재조회로 원본이 바뀌어도 그대로다.
 * - "내 수정 버리기"(저장 요청 중에도 가능)와 저장 성공은 세션을 끝낸다.
 *
 * 상태 원본: 편집 상태 전체(`EditorState`)를 `stateRef` 하나에 두고 `commit`이 ref와 화면 상태를 함께 바꾼다.
 * 저장 가능 판정·보낼 초안·결과의 세션 귀속은 모두 `stateRef`로 한다. 그래서 응답 처리나 입력 직후 다음 렌더 전에
 * 저장 단축 동작이 와도 이전 단계·기준값·초안으로 보내지 않는다.
 *
 * PATCH와 세션 귀속(공용 제출 훅은 쓰지 않는다. 패널이 마운트된 채 세션만 바뀌는 경우를 거르지 못한다):
 * - 저장할 때 그 시점의 세션 번호를 잡아 응답 처리까지 넘긴다. 중복 제출 방지는 세션별(`savingSessionId`)이다.
 * - 현재 세션의 응답: 성공 → 편집을 끝내고 카드 `refetch()`. 409 → 충돌 재조회. 그 밖 → 오류 표의 안내(404는 카드 재조회).
 * - 이전 세션의 응답: 성공 → 카드 `refetch()`만(원본 표시 갱신). 실패 → 아무것도 하지 않는다.
 * - 응답 본문으로 화면을 바꾸지 않는다(스펙 3.4 규칙 4).
 *
 * 충돌 재조회(카드 조회 함수를 따로 부르지 않는다):
 * - `reloading`으로 두고 고정 사본을 비운 뒤 카드 자원의 `refetch()`를 부르고, 돌려받은 `FetchResult`로만 판정한다.
 *   같은 자원의 번호 규칙을 따르므로 SSE 재조회와 겹쳐도 더 최신 결과로 판정한다.
 * - 조회를 보낼 때 세션 번호를 잡아 두고, 결과가 왔을 때 현재 세션과 다르면 편집기 판정에 쓰지 않는다.
 * - 같은 카드 ID·`active` → `pinned`(그 카드 사본을 고정, 기준값을 그 `updated_at`으로). 다른 카드·없음·`failed` →
 *   `closed`. 실패 → `reloadFailed`("다시 시도"로 같은 규칙 반복). `discarded` → 아무것도 하지 않는다.
 * - `reloading`·`closed`·`reloadFailed`에서는 저장 요청을 보내지 않는다(`canSave`).
 * - 편집 중 다시 만들기 안내("먼저 편집을 취소하세요")도 세션에 묶는다. 세션이 끝나면 함께 사라진다.
 */
import { useEffect, useRef, useState } from "react";

import { patchRecommendation, type Recommendation } from "../../api/patients";
import { toApiError, type ApiError } from "../../api/provisional";
import type { FetchResult } from "../shared/useResource";
import { draftFromItem, toItemInput, validateDraftItem, type DraftItem } from "./itemDraft";
import { EDIT_MESSAGES as E, writeErrorMessage } from "./messages";

export type EditorPhase = "editing" | "reloading" | "pinned" | "closed" | "reloadFailed";

export interface EditSession {
  /** 편집 세션 번호(`editSessionId`) */
  readonly id: number;
  /** 대상 카드 ID. 초안은 이 카드에만 제출한다 */
  readonly targetId: string;
  /** 저장에 보낼 `expected_updated_at`. 시작 때 카드 값, 고정 뒤에는 고정 사본 값 */
  readonly baseline: string;
  readonly items: readonly DraftItem[];
  /** 편집 시작 때 카드에 있던 항목 ID. 새 항목 ID는 지운 항목의 ID와도 겹치지 않게 한다 */
  readonly originalIds: readonly string[];
  readonly phase: EditorPhase;
  /** 충돌 재조회로 고정한 최신 카드 사본(`pinned`에서만) */
  readonly pinned: Recommendation | null;
  /** 저장 실패 안내 */
  readonly notice: string | null;
  /** 칸 오류를 보일지(저장을 한 번 시도한 뒤부터) */
  readonly showErrors: boolean;
  /** 편집 중 다시 만들기를 눌러 "먼저 편집을 취소하세요"를 보일지 */
  readonly cancelFirst: boolean;
}

export interface CardEditor {
  session: EditSession | null;
  /** 현재 세션의 저장 요청이 진행 중인지 */
  saving: boolean;
  start: (card: Recommendation) => void;
  discard: () => void;
  setItems: (items: readonly DraftItem[]) => void;
  save: () => void;
  retry: () => void;
  /** 편집 중 다시 만들기를 눌렀을 때 안내를 켠다 */
  noteCancelFirst: () => void;
}

type CardResult = FetchResult<Recommendation | null>;

interface EditorState {
  readonly session: EditSession | null;
  readonly savingSessionId: number | null;
}

/** 상태 원본 읽기·쓰기와 카드 재조회. 결과 처리 함수가 함께 쓴다 */
interface EditorStore {
  read: () => EditorState;
  commit: (next: EditorState) => void;
  refetch: () => Promise<CardResult>;
}

const IDLE: EditorState = { session: null, savingSessionId: null };

/** 저장할 수 있는 단계인지(`editing`·`pinned`). 편집기 화면의 저장 버튼도 같은 판정을 쓴다 */
export function canSave(phase: EditorPhase): boolean {
  return phase === "editing" || phase === "pinned";
}

function newSession(id: number, card: Recommendation): EditSession {
  return {
    id,
    targetId: card.recommendation_id,
    baseline: card.updated_at,
    items: card.items.map(draftFromItem),
    originalIds: card.items.map((item) => item.item_id),
    phase: "editing",
    pinned: null,
    notice: null,
    showErrors: false,
    cancelFirst: false,
  };
}

/** 충돌 재조회 결과(`discarded` 제외)를 세션에 반영한다. 같은 카드 ID·`active`면 그 카드를 고정한다 */
function applyReload(
  session: EditSession,
  result: Exclude<CardResult, { status: "discarded" }>,
): EditSession {
  if (result.status === "error") return { ...session, phase: "reloadFailed", pinned: null };
  const card = result.data;
  if (card !== null && card.recommendation_id === session.targetId && card.status === "active") {
    return { ...session, phase: "pinned", pinned: card, baseline: card.updated_at };
  }
  return { ...session, phase: "closed", pinned: null };
}

/** 저장 실패 안내(스펙 3.6 오류 표의 PATCH 행) */
function failureNotice(error: ApiError): string {
  if (error.kind !== "conflict") return writeErrorMessage(error.kind);
  return error.reason === "not_editable" ? E.notEditable : E.stale;
}

function hasErrors(items: readonly DraftItem[]): boolean {
  return items.some((item) => Object.keys(validateDraftItem(item)).length > 0);
}

/** 세션 `id`가 아직 지금 세션일 때만 바꾼다(세션 귀속) */
function updateSession(store: EditorStore, id: number, change: (s: EditSession) => EditSession) {
  const state = store.read();
  if (state.session?.id !== id) return;
  store.commit({ ...state, session: change(state.session) });
}

/** 충돌 재조회: `reloading`으로 두고 고정 사본을 비운 뒤 카드 `refetch()` 결과로만 판정한다 */
function reloadCard(store: EditorStore, id: number): void {
  updateSession(store, id, (s) => ({ ...s, phase: "reloading", pinned: null }));
  void store.refetch().then((result) => {
    if (result.status === "discarded") return;
    updateSession(store, id, (s) => applyReload(s, result));
  });
}

/** 세션 `id`의 PATCH 응답 처리. `error`가 `null`이면 성공 */
function settleSave(store: EditorStore, id: number, error: ApiError | null): void {
  const state = store.read();
  const current = state.session?.id === id;
  const savingSessionId = state.savingSessionId === id ? null : state.savingSessionId;
  if (error === null) {
    store.commit({ session: current ? null : state.session, savingSessionId });
    void store.refetch();
    return;
  }
  store.commit({ ...state, savingSessionId });
  if (!current) return;
  updateSession(store, id, (s) => ({ ...s, notice: failureNotice(error) }));
  if (error.kind === "conflict") reloadCard(store, id);
  else if (error.kind === "not_found") void store.refetch();
}

/** 지금 세션의 초안을 저장한다. 판정과 보낼 값은 모두 상태 원본에서 읽는다 */
function saveDraft(store: EditorStore): void {
  const { session, savingSessionId } = store.read();
  if (session === null || !canSave(session.phase) || savingSessionId === session.id) return;
  const { id } = session;
  if (hasErrors(session.items)) {
    updateSession(store, id, (s) => ({ ...s, showErrors: true }));
    return;
  }
  store.commit({ session: { ...session, notice: null, showErrors: true }, savingSessionId: id });
  patchRecommendation(session.targetId, session.items.map(toItemInput), session.baseline).then(
    () => settleSave(store, id, null),
    (error: unknown) => settleSave(store, id, toApiError(error)),
  );
}

export function useCardEditor(refetch: () => Promise<CardResult>): CardEditor {
  const [state, setState] = useState<EditorState>(IDLE);
  const stateRef = useRef<EditorState>(IDLE);
  const seqRef = useRef(0);
  const store: EditorStore = {
    read: () => stateRef.current,
    commit: (next) => {
      stateRef.current = next;
      setState(next);
    },
    refetch,
  };
  const withCurrent = (change: (s: EditSession) => EditSession) => {
    const current = stateRef.current.session;
    if (current !== null) updateSession(store, current.id, change);
  };

  // 언마운트 뒤 도착한 결과는 어느 세션에도 귀속되지 않는다
  useEffect(
    () => () => {
      stateRef.current = IDLE;
    },
    [],
  );

  const { session } = state;
  return {
    session,
    saving: session !== null && state.savingSessionId === session.id,
    start: (card) => {
      seqRef.current += 1;
      store.commit({ ...stateRef.current, session: newSession(seqRef.current, card) });
    },
    discard: () => store.commit({ ...stateRef.current, session: null }),
    setItems: (items) => withCurrent((s) => ({ ...s, items })),
    save: () => saveDraft(store),
    retry: () => {
      const current = stateRef.current.session;
      if (current?.phase === "reloadFailed") reloadCard(store, current.id);
    },
    noteCancelFirst: () => withCurrent((s) => ({ ...s, cancelFirst: true })),
  };
}
