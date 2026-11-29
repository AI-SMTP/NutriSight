/**
 * 환자별 추천 카드 패널(`docs/specs/frontend-doctor-status.md` '추천 카드 조작'). `PatientPanels`(키 = 환자 ID) 안에 있어 환자를 바꾸면 다시 마운트된다.
 * 편집 상태(`useCardEditor`)와 확정 상태(`useConfirmItems`)를 이 패널이 보유한다.
 *
 * 편집:
 * - 편집기는 카드 표시 분기(`null`·`failed`·`active`)·조회 상태와 따로 패널 끝에 그린다. 그래서 카드가 다시
 *   만들어지거나 확정되어 없어져도 초안은 환자를 바꾸거나 "내 수정 버리기"를 누를 때까지 남는다.
 * - 편집 중 "다시 만들기"·"추천 만들기"는 시트를 열지 않고 "먼저 편집을 취소하세요"(`role="status"`)를 안내한다.
 *   안내는 편집 세션에 묶여 세션이 끝나면 사라진다.
 * - 편집기가 사라지면 "수정" 버튼으로 포커스를 돌려준다(포커스가 편집기 안이었을 때만).
 *
 * 다시 만들기·추천 만들기:
 * - 확인 시트를 거친다. 요청 중에는 시트를 연 채 버튼을 막고, 카드 조작도 막는다(`useSubmission`이 중복 제출을 막는다).
 * - 201(새 카드가 `active`든 `failed`든)이면 카드 자원을 `refetch()`한다. 응답 카드로 화면을 바로 바꾸지 않는다
 *   (참조 문서 '조회 규칙' 규칙 5). 재조회는 응답을 받은 뒤 보내므로 늦은 응답이 SSE로 이미 읽은 최신 카드를 되돌리지 않는다.
 * - 실패하면 오류 표의 안내(`writeErrorMessage`)를 보이고 카드를 다시 읽는다. 자동 재전송은 없다. 응답을 못 받았어도 서버가 커밋했을 수
 *   있으므로 다시 읽은 카드가 결과를 보인다.
 * - 요청 중 환자를 바꾸거나 화면을 떠나면 `useSubmission`이 응답을 버린다.
 *
 * 확정:
 * - 확인 시트(확정 묶음)는 카드 표시 분기와 따로 그린다. 카드가 바뀌거나 사라져도 시트는 열 때 묶음을 그대로 보인다.
 * - 201이면 카드와 함께 처방 이력·섭취 추이(`refetchAfterConfirm`)를 SSE와 관계없이 직접 다시 읽는다.
 * - 카드 조작 잠금은 패널 모드 하나(`panelMode`)와 잠금 표(`cardLocks`, `panelLocks.ts`) 한 곳에서 정한다.
 *   시트 열림·요청 중 전체 잠금, 편집 중 수정·확정·체크 상자 잠금, 재조회 중 확정·체크 상자 잠금이다.
 * - 확정 실패 안내는 시트가 열려 있으면 시트 안에, 닫혀 있으면 패널 끝에 보인다. 다시 만들기 시트를 열거나
 *   편집을 시작하면 지운다.
 * - 카드가 사라져 포커스가 있던 패널 안 요소가 빠지면 패널 제목으로 포커스를 옮긴다(`usePanelFocusFallback`, 제안).
 *   확정 201·409·404 뒤 재조회나 SSE 재조회로 카드가 없어지거나 바뀌어 "확정"·"수정"·체크 상자가 DOM에서 빠지는 경우다.
 *   확정 시트가 닫힐 때 "확정"이 포커스를 받지 못해도 같은 제목으로 간다. 편집기가 사라질 때의 "수정" 복귀
 *   (`useReturnFocus`)가 먼저 돌면 포커스가 body가 아니므로 건드리지 않는다.
 */
import { useEffect, useRef, useState } from "react";

import { regenerateRecommendation, type Recommendation } from "../../api/patients";
import type { ApiErrorKind } from "../../api/provisional";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { ErrorAlert } from "../shared/MealScreenParts";
import { useSubmission } from "../shared/useSubmission";
import type { Resource } from "../shared/useResource";
import { DoctorPanel } from "./DoctorPanel";
import styles from "./DoctorPage.module.css";
import { CardEditor } from "./CardEditor";
import { ConfirmItemsSheet } from "./ConfirmItems";
import {
  EDIT_MESSAGES as E,
  PANEL_TITLES,
  RECOMMENDATION_MESSAGES as M,
  writeErrorMessage,
} from "./messages";
import { cardLocks, panelMode } from "./panelLocks";
import { RecommendationCard, type RegenerateKind } from "./RecommendationCard";
import { usePanelFocusFallback } from "./usePanelFocusFallback";
import { useCardEditor, type CardEditor as CardEditorState } from "./useCardEditor";
import { useConfirmItems } from "./useConfirmItems";

export interface RecommendationPanelProps {
  patientId: string;
  resource: Resource<Recommendation | null>;
  /** 확정 201 뒤 처방 이력·섭취 추이를 다시 읽는다 */
  refetchAfterConfirm: () => void;
}

const SHEETS: Readonly<Record<RegenerateKind, { title: string; message: string; label: string }>> =
  {
    regenerate: {
      title: M.regenerateSheetTitle,
      message: M.regenerateSheetMessage,
      label: M.regenerate,
    },
    create: { title: M.createSheetTitle, message: M.createSheetMessage, label: M.create },
  };

/**
 * 편집기가 사라지면(저장 성공·"내 수정 버리기") "수정" 버튼으로 포커스를 돌려준다. 사라지기 직전 포커스가 편집기
 * 안(또는 어디에도 없음)이었을 때만 돌려주고, 사용자가 다른 곳으로 옮겼으면 빼앗지 않는다. 버튼이 없으면 두지 않는다
 */
function useReturnFocus(editing: boolean) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef(false);
  useEffect(() => {
    if (editing || !restoreRef.current) return;
    restoreRef.current = false;
    buttonRef.current?.focus();
  }, [editing]);
  const onClose = (hadFocus: boolean) => {
    restoreRef.current = hadFocus;
  };
  return { buttonRef, onClose };
}

interface PanelFooterProps {
  regenerateError: ApiErrorKind | null;
  /** 시트가 닫혀 있을 때 보일 확정 실패 안내 */
  confirmError: string | null;
  editor: CardEditorState;
  onEditorClose: (hadFocus: boolean) => void;
}

/** 패널 끝: 다시 만들기 오류, 편집 중 다시 만들기 안내, 편집기(카드 표시 분기와 따로 그린다) */
function PanelFooter({ regenerateError, confirmError, editor, onEditorClose }: PanelFooterProps) {
  const { session } = editor;
  return (
    <>
      <ErrorAlert message={regenerateError === null ? null : writeErrorMessage(regenerateError)} />
      <ErrorAlert message={confirmError} />
      {session?.cancelFirst && (
        <p role="status" className={styles.itemMeta}>
          {E.cancelEditFirst}
        </p>
      )}
      {session !== null && <CardEditor editor={editor} session={session} onClose={onEditorClose} />}
    </>
  );
}

/** 다시 만들기·추천 만들기 확인 시트와 요청 */
function useRegenerateSheet(patientId: string, refetch: () => Promise<unknown>) {
  const submission = useSubmission();
  // 시트 종류는 열 때 잡는다. 시트가 열린 동안 SSE로 카드가 바뀌어도 문구가 바뀌지 않는다
  const [sheet, setSheet] = useState<RegenerateKind | null>(null);
  // 성공·실패 모두 시트를 닫고 카드를 다시 읽는다. 화면 데이터는 이 재조회 응답에서만 온다
  const settle = () => {
    setSheet(null);
    void refetch();
  };
  const confirm = () => {
    submission.submit({ patientId }, (request) => regenerateRecommendation(request.patientId), {
      onSuccess: settle,
      onError: settle,
    });
  };
  const open = (kind: RegenerateKind) => {
    // 새 시도를 시작하므로 지난 요청의 오류 안내를 지운다
    submission.clearError();
    setSheet(kind);
  };
  return { submission, sheet, open, close: () => setSheet(null), confirm };
}

/** 패널의 상태 훅 묶음, 잠금(모드 한 번 도출), 조작 연결 */
function usePanelState({ patientId, resource, refetchAfterConfirm }: RecommendationPanelProps) {
  const regen = useRegenerateSheet(patientId, resource.refetch);
  const editor = useCardEditor(resource.refetch);
  const confirm = useConfirmItems({ refetchCard: resource.refetch, refetchAfterConfirm });
  const editing = editor.session !== null;
  const mode = panelMode({
    busy: regen.submission.busy || confirm.busy,
    sheetOpen: regen.sheet !== null || confirm.bundle !== null,
    editing,
    reloading: confirm.reloading,
  });
  const onRegenerate = (kind: RegenerateKind) => {
    if (editing) return editor.noteCancelFirst();
    confirm.clearError();
    regen.open(kind);
  };
  const onEdit = (card: Recommendation) => {
    confirm.clearError();
    editor.start(card);
  };
  return {
    regen,
    editor,
    confirm,
    locks: cardLocks(mode),
    focus: useReturnFocus(editing),
    titleRef: usePanelFocusFallback(),
    onRegenerate,
    onEdit,
  };
}

export function RecommendationPanel(props: RecommendationPanelProps) {
  const { regen, editor, confirm, locks, focus, titleRef, onRegenerate, onEdit } =
    usePanelState(props);
  // 닫혀 있을 때 문구는 쓰이지 않는다
  const copy = SHEETS[regen.sheet ?? "create"];
  const footer = (
    <PanelFooter
      regenerateError={regen.submission.error}
      confirmError={confirm.bundle === null ? confirm.error : null}
      editor={editor}
      onEditorClose={focus.onClose}
    />
  );

  return (
    <>
      <DoctorPanel
        title={PANEL_TITLES.recommendation}
        resource={props.resource}
        footer={footer}
        titleRef={titleRef}
      >
        {(card) => (
          <RecommendationCard
            card={card}
            locks={locks}
            editButtonRef={focus.buttonRef}
            confirm={confirm.controlsFor}
            onEdit={onEdit}
            onRegenerate={onRegenerate}
          />
        )}
      </DoctorPanel>
      <ConfirmSheet
        open={regen.sheet !== null}
        title={copy.title}
        message={copy.message}
        confirmLabel={copy.label}
        onConfirm={regen.confirm}
        onCancel={regen.close}
        busy={regen.submission.busy}
      />
      <ConfirmItemsSheet confirm={confirm} fallbackFocusRef={titleRef} />
    </>
  );
}
