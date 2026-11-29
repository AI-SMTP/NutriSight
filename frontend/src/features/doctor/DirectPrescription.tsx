/**
 * 직접 처방 영역(`docs/specs/frontend-doctor-status.md` '직접 처방'). 상태는 `useDirectPrescription`이 갖는다.
 *
 * - "직접 처방"은 카드와 관계없이 늘 열 수 있다. 편집기는 카드 수정과 같은 `ItemEditor`를 쓰고 1~100개일 때만 "확정"을 연다.
 * - 영역은 추천 카드 패널과 따로 둔다(제목이 이름인 영역 "직접 처방") (제안). 카드 패널의 잠금과 서로 묶지 않는다.
 * - 단계별 표시:
 *   - `editing`: 초안 편집 + "확정"·"취소"(취소는 이 단계에만) (제안)
 *   - `checking`: "저장되었는지 확인하는 중입니다". 초안은 읽기 전용, "확정" 막힘. 두 선택지는 보이지 않는다
 *   - `unconfirmed`: 결과 미확인 안내 + "다시 확인"(요청 중 막힘)·"새 처방으로 다시 작성". 초안은 읽기 전용, "확정" 막힘
 *   - `closed`·`saved`: 편집기 없이 "직접 처방" 버튼. `saved`는 "처방이 저장되어 있었습니다"를 함께 보인다
 * - 확정은 확인 시트(항목 목록)를 거친다. 다시 작성은 경고 시트를 거친다.
 * - 포커스: 영역 안에서 포커스를 받던 요소가 사라지면(편집기 닫힘 등) 영역 제목("직접 처방", `tabIndex={-1}`)으로
 *   옮긴다(`usePanelFocusFallback`). 시트가 닫힐 때 여는 버튼이 막혔거나 없으면 같은 제목으로 간다 (제안).
 */
import { useId, type RefObject } from "react";

import { Button } from "../../components/Button";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import mealStyles from "../shared/MealScreen.module.css";
import { ErrorAlert } from "../shared/MealScreenParts";
import { SheetItemList } from "./ConfirmItems";
import styles from "./DoctorPage.module.css";
import { ItemEditor } from "./ItemEditor";
import { CONFIRM_MESSAGES as C, DIRECT_MESSAGES as M } from "./messages";
import {
  useDirectPrescription,
  type DirectPrescription as Direct,
  type DirectPrescriptionOptions,
} from "./useDirectPrescription";
import { usePanelFocusFallback } from "./usePanelFocusFallback";

/** 확인 중·결과 미확인 안내 */
function PhaseStatus({ direct }: { direct: Direct }) {
  const { phase } = direct.state;
  if (phase === "checking") {
    return (
      <p role="status" className={mealStyles.messageText}>
        {M.checking}
      </p>
    );
  }
  if (phase !== "unconfirmed") return null;
  return <ErrorAlert message={M.unconfirmed} />;
}

/** 편집기 아래 버튼 줄. 표시·잠금은 `directView` 값만 쓴다 */
function EditorActions({ direct }: { direct: Direct }) {
  const { view } = direct;
  return (
    <div className={styles.actions}>
      <Button onClick={direct.requestConfirm} disabled={!view.canSubmit}>
        {C.confirm}
      </Button>
      {view.showCancel && (
        <Button variant="secondary" onClick={direct.cancel}>
          {M.cancel}
        </Button>
      )}
      {view.showChoices && (
        <>
          <Button variant="secondary" onClick={direct.recheck} disabled={!view.canRecheck}>
            {M.recheck}
          </Button>
          <Button variant="secondary" onClick={direct.requestRewrite}>
            {M.rewrite}
          </Button>
        </>
      )}
    </div>
  );
}

function DirectEditor({ direct }: { direct: Direct }) {
  const { state, view } = direct;
  return (
    <form
      aria-label={M.editor}
      className={styles.editor}
      onSubmit={(event) => event.preventDefault()}
      noValidate
    >
      <ErrorAlert message={state.notice} />
      <PhaseStatus direct={direct} />
      <ItemEditor
        items={state.items}
        onChange={direct.setItems}
        showErrors={state.showErrors}
        readOnly={view.readOnly}
        reservedIds={state.reservedIds}
      />
      {view.overLimit && <p className={styles.itemMeta}>{C.limit}</p>}
      <EditorActions direct={direct} />
    </form>
  );
}

/** 확정 시트(보낼 항목 목록)와 다시 작성 경고 시트 */
function DirectSheets({
  direct,
  fallback,
}: {
  direct: Direct;
  fallback: RefObject<HTMLElement | null>;
}) {
  const { sheet, items } = direct.state;
  return (
    <>
      <ConfirmSheet
        open={sheet === "confirm"}
        title={M.sheetTitle}
        message={M.sheetMessage}
        confirmLabel={C.confirm}
        onConfirm={direct.submit}
        onCancel={direct.closeSheet}
        busy={direct.view.submitting}
        fallbackFocusRef={fallback}
      >
        {/* 항목 목록은 시트가 열렸을 때만 만든다 */}
        {sheet === "confirm" && <SheetItemList items={items} />}
      </ConfirmSheet>
      <ConfirmSheet
        open={sheet === "rewrite"}
        title={M.rewriteTitle}
        message={M.rewriteWarning}
        confirmLabel={M.rewrite}
        onConfirm={direct.rewrite}
        onCancel={direct.closeSheet}
        fallbackFocusRef={fallback}
      />
    </>
  );
}

export function DirectPrescription(props: DirectPrescriptionOptions) {
  const direct = useDirectPrescription(props);
  // 영역 안에서 포커스를 받던 요소(편집기의 "확정"·"다시 확인" 등)가 201·저장 확인으로 사라지면 영역 제목으로 옮긴다.
  // 시트가 닫힐 때 여는 버튼이 막혔거나 없을 때(응답 유실 직후 막힌 "확정" 등)도 같은 제목으로 간다
  const titleRef = usePanelFocusFallback();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={`${mealStyles.panel} ${styles.panel}`}>
      <h2 ref={titleRef} id={titleId} className={mealStyles.panelTitle} tabIndex={-1}>
        {M.open}
      </h2>
      {direct.state.phase === "saved" && (
        <p role="status" className={mealStyles.messageText}>
          {M.saved}
        </p>
      )}
      {direct.view.editorOpen ? (
        <DirectEditor direct={direct} />
      ) : (
        <div className={styles.actions}>
          <Button onClick={direct.open}>{M.open}</Button>
        </div>
      )}
      <DirectSheets direct={direct} fallback={titleRef} />
    </section>
  );
}
