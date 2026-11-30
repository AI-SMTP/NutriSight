/**
 * 직접 처방 편집기 상태 기계(`docs/specs/frontend-doctor-status.md` '직접 처방'). 순수 함수만 둔다. 훅은 `useDirectPrescription.ts`.
 *
 * 단계(`phase`):
 * - `closed`: 편집기가 닫힘(처음, 201 뒤). `saved`: 응답 유실 뒤 저장 확인으로 닫힘("처방이 저장되어 있었습니다")
 * - `editing` → `submitting`(확인 시트에서 확정) → 201이면 `closed`, 그 밖의 4xx면 `editing`, 응답 유실이면 `checking`
 * - `checking`: 응답 유실 직후 첫 자동 확인 중. `unconfirmed`: 불일치 또는 조회 실패를 확인한 뒤(결과 미확인)
 * - `checking`·`unconfirmed`에서만 확인 묶음(`active`)이 있다. `active.submissionId`가 계획의 `activeSubmissionId`다.
 *
 * 전이 함수는 모두 지금 상태를 받아 다음 상태를 돌려준다. 그 단계에서 할 수 없는 조작이면 `null`이다(가드를 전이 안에 둔다).
 * 화면이 쓰는 표시·잠금 값은 `directView` 한 곳에서 도출한다.
 *
 * - 제출 묶음 번호(`submissionId`)는 편집기 안에서 제출마다 1씩 올린다 (제안).
 * - 새 초안은 빈 항목 하나로 시작한다 (제안). 새 항목 ID는 이 편집기에서 이미 보낸 항목 ID도 피한다 (제안).
 */
import type { ItemInput, Prescription } from "../../api/patients";
import type { FetchResult } from "../shared/useResource";
import { CONFIRM_LIMIT } from "./confirmSelection";
import { hasDraftErrors, newDraftItem, newItemId, toItemInput, type DraftItem } from "./itemDraft";
import { matchesSubmission, type SubmissionKey } from "./prescriptionReconcile";

export type DirectPhase =
  "closed" | "editing" | "submitting" | "checking" | "unconfirmed" | "saved";

/** 보낼 때 잡은 제출 묶음 */
export interface DirectBundle {
  readonly submissionId: number;
  readonly patientId: string;
  readonly items: readonly ItemInput[];
}

/** 응답 유실 뒤 확인 중인 묶음. `baseSeq`는 실패를 받은 시점의 처방 자원 `lastSentSeq()`다 */
export interface ActiveCheck extends SubmissionKey {
  readonly submissionId: number;
  readonly baseSeq: number;
}

export interface DirectState {
  readonly phase: DirectPhase;
  readonly items: readonly DraftItem[];
  /** 칸 오류를 보일지(확정을 한 번 누른 뒤부터) */
  readonly showErrors: boolean;
  /** 404·422 등 실패 안내 */
  readonly notice: string | null;
  /** 열린 확인 시트: 확정(`confirm`) 또는 새 처방으로 다시 작성 경고(`rewrite`) */
  readonly sheet: "confirm" | "rewrite" | null;
  readonly lastSubmissionId: number;
  readonly active: ActiveCheck | null;
  /** "다시 확인" 요청 중 */
  readonly rechecking: boolean;
  /** 이 편집기에서 이미 보낸 항목 ID. 새 항목 ID가 피한다 */
  readonly reservedIds: readonly string[];
}

/** 확인 조회 결과 중 판정에 쓰는 것(`discarded` 제외) */
export type CheckResult = Exclude<FetchResult<Prescription[]>, { status: "discarded" }>;

export const INITIAL_DIRECT: DirectState = {
  phase: "closed",
  items: [],
  showErrors: false,
  notice: null,
  sheet: null,
  lastSubmissionId: 0,
  active: null,
  rechecking: false,
  reservedIds: [],
};

/** 화면 표시·잠금(단계에서 한 번 도출한다) */
export interface DirectView {
  /** 편집기를 보일지(`closed`·`saved`가 아님) */
  editorOpen: boolean;
  /** 초안 읽기 전용(편집 중이 아님) */
  readOnly: boolean;
  /** "취소"는 편집 중에만 (제안) */
  showCancel: boolean;
  /** "다시 확인"·"새 처방으로 다시 작성"은 결과 미확인에서만 */
  showChoices: boolean;
  /** "다시 확인" 요청 중이 아님 */
  canRecheck: boolean;
  /** "확정": 편집 중이고 항목이 1~100개 */
  canSubmit: boolean;
  /** 항목이 100개를 넘어 상한 안내를 보일지 */
  overLimit: boolean;
  /** 확정 요청 중(확정 시트의 버튼을 막는다) */
  submitting: boolean;
}

export function directView(state: DirectState): DirectView {
  const { phase, items } = state;
  const editing = phase === "editing";
  return {
    editorOpen: phase !== "closed" && phase !== "saved",
    readOnly: !editing,
    showCancel: editing,
    showChoices: phase === "unconfirmed",
    canRecheck: !state.rechecking,
    canSubmit: editing && items.length >= 1 && items.length <= CONFIRM_LIMIT,
    overLimit: items.length > CONFIRM_LIMIT,
    submitting: phase === "submitting",
  };
}

/** 새 편집을 시작한다("직접 처방"·"새 처방으로 다시 작성"이 함께 쓴다). 확인 묶음은 끝난다 */
function startEditing(
  state: DirectState,
  items: readonly DraftItem[],
  reservedIds: readonly string[],
): DirectState {
  return {
    ...state,
    phase: "editing",
    items,
    showErrors: false,
    notice: null,
    sheet: null,
    active: null,
    rechecking: false,
    reservedIds,
  };
}

/** 편집기를 닫는다(201·취소는 `closed`, 저장 확인은 `saved`). 확인 묶음도 끝난다 */
export function closeEditor(state: DirectState, phase: "closed" | "saved"): DirectState {
  return { ...state, phase, items: [], sheet: null, active: null, rechecking: false };
}

/** "직접 처방": 닫혀 있을 때만 새 초안을 연다 */
export function openEditor(state: DirectState): DirectState | null {
  if (state.phase !== "closed" && state.phase !== "saved") return null;
  return startEditing(state, [newDraftItem("other", state.reservedIds)], state.reservedIds);
}

/** "취소": 편집 중에만 */
export function cancelEditing(state: DirectState): DirectState | null {
  return state.phase === "editing" ? closeEditor(state, "closed") : null;
}

/** 초안 변경: 편집 중에만. 지난 실패 안내를 지운다 (제안) */
export function setDraftItems(state: DirectState, items: readonly DraftItem[]): DirectState | null {
  return state.phase === "editing" ? { ...state, items, notice: null } : null;
}

/** "확정": 칸 오류를 보이게 하고, 칸 오류가 없으면 확정 시트를 연다 */
export function requestSheet(state: DirectState): DirectState | null {
  if (!directView(state).canSubmit) return null;
  return { ...state, showErrors: true, sheet: hasDraftErrors(state.items) ? null : "confirm" };
}

/** 시트 닫기(취소). 확정 요청 중에는 닫지 않는다 */
export function closeSheet(state: DirectState): DirectState | null {
  return state.sheet === null || state.phase === "submitting" ? null : { ...state, sheet: null };
}

/** "새 처방으로 다시 작성" 경고 시트: 결과 미확인에서만 */
export function requestRewrite(state: DirectState): DirectState | null {
  return state.phase === "unconfirmed" ? { ...state, sheet: "rewrite" } : null;
}

/** 확정 시트에서 보낼 묶음을 잡고 `submitting`으로 둔다 */
export function beginSubmit(
  state: DirectState,
  patientId: string,
): { state: DirectState; bundle: DirectBundle } | null {
  if (state.sheet !== "confirm" || !directView(state).canSubmit) return null;
  const submissionId = state.lastSubmissionId + 1;
  const items = state.items.map(toItemInput);
  return {
    state: {
      ...state,
      phase: "submitting",
      notice: null,
      lastSubmissionId: submissionId,
      reservedIds: [...state.reservedIds, ...items.map((item) => item.item_id)],
    },
    bundle: { submissionId, patientId, items },
  };
}

/** 201: 편집기를 닫는다 */
export function submitSucceeded(state: DirectState): DirectState | null {
  return state.phase === "submitting" ? closeEditor(state, "closed") : null;
}

/** 응답 유실이 아닌 실패: 안내를 보이고 입력을 유지한 채 편집으로 돌아간다 */
export function submitRejected(state: DirectState, notice: string): DirectState | null {
  return state.phase === "submitting" ? { ...state, phase: "editing", sheet: null, notice } : null;
}

/** 응답 유실: 확인 묶음을 잡고 `checking`으로 둔다 */
export function beginCheck(
  state: DirectState,
  { submissionId, patientId, items }: DirectBundle,
  baseSeq: number,
): DirectState | null {
  if (state.phase !== "submitting") return null;
  const itemIds = items.map((item) => item.item_id);
  return {
    ...state,
    phase: "checking",
    sheet: null,
    active: { submissionId, patientId, itemIds, baseSeq },
    rechecking: false,
  };
}

/** "다시 확인" 시작: 결과 미확인이고 요청 중이 아닐 때만 */
export function startRecheck(state: DirectState): DirectState | null {
  if (state.phase !== "unconfirmed" || state.active === null || state.rechecking) return null;
  return { ...state, rechecking: true };
}

/**
 * 확인 조회 결과로 판정한다(묶음 귀속은 호출자가 비교한다). 일치하면 저장 확인, 불일치·실패면 결과 미확인.
 * 결과 미확인에서 열려 있던 다시 작성 경고 시트는 그대로 둔다. 확인 묶음이 없으면 `null`.
 */
export function applyCheck(state: DirectState, result: CheckResult): DirectState | null {
  if (state.active === null) return null;
  if (result.status === "ok" && matchesSubmission(result.data, state.active)) {
    return closeEditor(state, "saved");
  }
  return { ...state, phase: "unconfirmed", rechecking: false };
}

/**
 * 결과 미확인 중 처방 자원 데이터로 하는 늦은 대조. 저장 확인이면 다음 상태, 아니면 `null`.
 * - `current`는 지금 상태(`read()`), `seen`은 그 데이터를 그린 렌더 때 본 확인 묶음이다. 렌더와 이펙트 사이에
 *   "새 처방으로 다시 작성"을 확정했거나 묶음이 바뀌었으면 판정하지 않는다(새 초안을 닫지 않는다).
 * - 기준 번호(`seen.baseSeq`) 이하의 데이터, 곧 화면에 이미 있던 이력으로는 판정하지 않는다.
 */
export function lateMatch(
  current: DirectState,
  seen: ActiveCheck | null,
  data: readonly Prescription[] | null,
  dataSeq: number | null,
): DirectState | null {
  if (seen === null || current.phase !== "unconfirmed") return null;
  if (current.active?.submissionId !== seen.submissionId) return null;
  if (data === null || dataSeq === null || dataSeq <= seen.baseSeq) return null;
  return matchesSubmission(data, seen) ? closeEditor(current, "saved") : null;
}

/**
 * "새 처방으로 다시 작성"(결과 미확인에서만): 이전 묶음의 확인을 끝내고 초안 내용을 새 항목 ID로 복사해 편집으로
 * 돌아간다. 새 ID는 이미 보낸 ID(`reservedIds`, 지금 초안의 ID 포함)와 앞에서 뽑은 새 ID를 피한다.
 */
export function rewriteDraft(
  state: DirectState,
  random: () => number = Math.random,
): DirectState | null {
  if (state.phase !== "unconfirmed") return null;
  const taken = new Set(state.reservedIds);
  const items = state.items.map((item) => {
    const itemId = newItemId([...taken], random);
    taken.add(itemId);
    return { ...item, item_id: itemId };
  });
  return startEditing(state, items, state.reservedIds);
}
