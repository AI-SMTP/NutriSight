/**
 * 추천 항목 확정 상태(`docs/specs/frontend-doctor-status.md` '확정'·'오류'). `RecommendationPanel`(키 = 환자 ID)이 보유한다.
 *
 * 선택:
 * - 저장한 선택(`Selection`, 카드 ID 포함)은 그대로 쓰지 않는다. 카드를 그릴 때마다 `effectiveSelection(선택, 그 카드)`로
 *   정리해 체크 표시·"확정" 활성·확정 묶음에 쓴다. 그래서 시트를 열기 전 카드가 바뀌거나 교체되어도 선택이 현재 카드
 *   기준이 된다. 정리된 값은 화면에서만 계산하고, 저장은 체크 상자를 누를 때만 한다.
 *
 * 확인 시트(`bundle`):
 * - 카드 표시 분기와 따로 보관한다. `null`이 아니면 시트가 열려 있다.
 * - 열 때 보이는 같은 카드에서 확정 묶음을 만든다(`bundleFrom`). 시트는 묶음의 사본만 그리고 제출도 묶음 값만 쓴다.
 *   열린 동안 카드가 바뀌거나 교체되거나 없어져도 묶음은 그대로이고, 카드가 사라지는 것만으로 시트를 닫지 않는다.
 * - 언제 열 수 있는지(편집 중·요청 중·다른 시트)는 패널의 잠금 표(`panelLocks.ts`)가 정한다. 막힌 조작은 누를 수 없다.
 *
 * 제출(`useSubmission`: 중복 제출 방지, 환자를 바꾸면 응답을 버린다):
 * - 201: 시트를 닫고 묶음을 버린 뒤 SSE를 기다리지 않고 카드·처방 이력·섭취 추이를 직접 다시 읽는다.
 * - 409(`stale`·`not_editable`): 시트를 닫고 카드를 다시 읽고 선택을 버린다(새 카드 기준 기본값이 된다).
 * - 404: 시트를 닫고 카드를 다시 읽는다 (제안: 시트를 닫는 것). 422·연결 실패: 시트와 선택을 유지한다.
 * - 409·404 뒤 카드 재조회가 끝날 때까지 `reloading`이다(패널 잠금 표가 확정·체크 상자를 막는다).
 * - 안내는 시트가 열려 있으면 시트 안에, 닫혀 있으면 카드 패널 끝에 보인다(`RecommendationPanel`).
 * - 응답 본문으로 화면을 바꾸지 않는다(참조 문서 '조회 규칙' 규칙 5).
 */
import { useState, type Dispatch, type SetStateAction } from "react";

import { confirmRecommendation, type Recommendation } from "../../api/patients";
import { toApiError } from "../../api/provisional";
import { useSubmission } from "../shared/useSubmission";
import {
  bundleFrom,
  canConfirm,
  effectiveSelection,
  isOverLimit,
  toggle,
  type ConfirmBundle,
  type Selection,
} from "./confirmSelection";
import { confirmErrorMessage } from "./messages";

/** 카드 하나에 대한 선택 조작(그 카드 기준으로 정리된 선택) */
export interface ConfirmControls {
  isSelected: (itemId: string) => boolean;
  onToggle: (itemId: string) => void;
  /** 항목이 100개를 넘어 상한 안내를 보일지 */
  overLimit: boolean;
  /** 정리된 선택 개수("n개 선택" 표시) */
  selectedCount: number;
  /** 정리된 선택이 1~100개인지 */
  canOpen: boolean;
  /** 확인 시트를 연다(이 카드에서 확정 묶음을 만든다) */
  onOpen: () => void;
}

export interface ConfirmItems {
  controlsFor: (card: Recommendation) => ConfirmControls;
  /** 열린 시트의 확정 묶음. 닫혀 있으면 `null` */
  bundle: ConfirmBundle | null;
  busy: boolean;
  /** 409·404 뒤 카드 재조회 중 */
  reloading: boolean;
  /** 마지막 확정 실패 안내 */
  error: string | null;
  /** 확정 실패 안내를 지운다(다시 만들기 시트 열기·편집 시작 때) */
  clearError: () => void;
  cancel: () => void;
  submit: () => void;
}

interface ConfirmItemsOptions {
  refetchCard: () => Promise<unknown>;
  /** 201 뒤 처방 이력·섭취 추이를 다시 읽는다 */
  refetchAfterConfirm: () => void;
}

/** 응답 처리에 쓰는 상태 바꾸기와 재조회 */
interface Settle extends ConfirmItemsOptions {
  setBundle: (bundle: ConfirmBundle | null) => void;
  setSelection: (selection: Selection | null) => void;
  setReloading: (reloading: boolean) => void;
}

/** 201: 시트를 닫고 묶음을 버린 뒤 SSE를 기다리지 않고 세 자원을 직접 다시 읽는다 */
function settleSuccess(settle: Settle): void {
  settle.setBundle(null);
  // SSE가 붙어 있으면 `prescription.confirmed` 재조회와 GET이 겹친다. 참조 문서 '확정'(SSE와 무관하게 직접 재조회)대로 둔 중복이다
  void settle.refetchCard();
  settle.refetchAfterConfirm();
}

/** 실패: 409는 시트를 닫고 선택을 버리고, 404는 시트를 닫는다. 둘 다 재조회가 끝날 때까지 `reloading`이다 */
function settleFailure(settle: Settle, error: unknown): void {
  const { kind } = toApiError(error);
  if (kind !== "conflict" && kind !== "not_found") return;
  settle.setBundle(null);
  if (kind === "conflict") settle.setSelection(null);
  settle.setReloading(true);
  const done = () => settle.setReloading(false);
  settle.refetchCard().then(done, done);
}

/** 카드 `card` 기준으로 정리한 선택과 조작. 체크 상자 변경은 그때의 저장값을 다시 정리한 뒤 뒤집는다 */
function controlsOf(
  card: Recommendation,
  selection: Selection | null,
  setSelection: Dispatch<SetStateAction<Selection | null>>,
  openSheet: (bundle: ConfirmBundle) => void,
): ConfirmControls {
  const current = effectiveSelection(selection, card);
  const chosen = new Set(current.itemIds);
  return {
    isSelected: (itemId) => chosen.has(itemId),
    onToggle: (itemId) => setSelection((prev) => toggle(effectiveSelection(prev, card), itemId)),
    overLimit: isOverLimit(card),
    selectedCount: current.itemIds.length,
    canOpen: canConfirm(current),
    onOpen: () => openSheet(bundleFrom(current, card)),
  };
}

export function useConfirmItems(options: ConfirmItemsOptions): ConfirmItems {
  const submission = useSubmission();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [bundle, setBundle] = useState<ConfirmBundle | null>(null);
  const [reloading, setReloading] = useState(false);
  const settle: Settle = { ...options, setBundle, setSelection, setReloading };

  const submit = () => {
    if (bundle === null) return;
    submission.submit(
      bundle,
      (b) =>
        confirmRecommendation(
          b.recommendationId,
          b.itemsSnapshot.map((i) => i.item_id),
          b.updatedAt,
        ),
      { onSuccess: () => settleSuccess(settle), onError: (error) => settleFailure(settle, error) },
    );
  };
  // 새 시도를 시작하므로 지난 실패 안내를 지운다
  const openSheet = (next: ConfirmBundle) => {
    submission.clearError();
    setBundle(next);
  };

  return {
    controlsFor: (card) => controlsOf(card, selection, setSelection, openSheet),
    bundle,
    busy: submission.busy,
    reloading,
    error: submission.error === null ? null : confirmErrorMessage(submission.error),
    clearError: submission.clearError,
    cancel: () => {
      submission.clearError();
      setBundle(null);
    },
    submit,
  };
}
