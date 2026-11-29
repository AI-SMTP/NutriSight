/**
 * 추천 항목 확정 화면 조각(`docs/specs/frontend-doctor-status.md` '확정'). 상태는 `useConfirmItems`가 갖는다.
 *
 * - `ItemCheckbox`: 카드 항목마다 두는 체크 상자. 체크 표시는 정리된 선택(`ConfirmControls`)으로 계산한다.
 * - `SheetItemList`: 시트 항목 목록(직접 처방 확인 시트도 쓴다).
 * - `ConfirmItemsSheet`: 확인 시트. 열 때 고정한 확정 묶음의 항목 사본만 그린다. 현재 카드를 읽지 않는다.
 *   실패 안내(422·연결 실패처럼 시트를 유지하는 경우)는 시트 안에 보인다.
 */
import type { RefObject } from "react";

import type { RecommendationItem } from "../../api/patients";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { ErrorAlert } from "../shared/MealScreenParts";
import styles from "./DoctorPage.module.css";
import { PRESCRIPTION_TYPE_LABELS } from "./labels";
import { CONFIRM_MESSAGES as C } from "./messages";
import type { ConfirmControls, ConfirmItems } from "./useConfirmItems";

interface ItemCheckboxProps {
  item: RecommendationItem;
  controls: ConfirmControls;
  disabled: boolean;
}

export function ItemCheckbox({ item, controls, disabled }: ItemCheckboxProps) {
  return (
    <label className={styles.selectLabel}>
      <input
        type="checkbox"
        aria-label={`${C.selectPrefix} ${item.title}`}
        checked={controls.isSelected(item.item_id)}
        disabled={disabled}
        onChange={() => controls.onToggle(item.item_id)}
      />
    </label>
  );
}

/** 확인 시트의 항목 목록 "확정할 항목"(`유형 · 제목`, 항목마다 `data-item-id`). 추천 확정과 직접 처방 시트가 함께 쓴다 */
export function SheetItemList({
  items,
}: {
  items: readonly Pick<RecommendationItem, "item_id" | "type" | "title">[];
}) {
  return (
    <ul aria-label={C.sheetItems} className={styles.sheetItems}>
      {items.map((item) => (
        <li key={item.item_id} data-item-id={item.item_id}>
          {`${PRESCRIPTION_TYPE_LABELS[item.type]} · ${item.title}`}
        </li>
      ))}
    </ul>
  );
}

interface ConfirmItemsSheetProps {
  confirm: ConfirmItems;
  /** 닫힐 때 시트를 연 "확정"이 포커스를 받지 못하면(사라졌거나 막힘) 대신 받을 요소 */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

export function ConfirmItemsSheet({ confirm, fallbackFocusRef }: ConfirmItemsSheetProps) {
  const { bundle } = confirm;
  return (
    <ConfirmSheet
      open={bundle !== null}
      title={C.sheetTitle}
      message={C.sheetMessage}
      confirmLabel={C.confirm}
      onConfirm={confirm.submit}
      onCancel={confirm.cancel}
      busy={confirm.busy}
      fallbackFocusRef={fallbackFocusRef}
    >
      {bundle !== null && (
        <>
          <SheetItemList items={bundle.itemsSnapshot} />
          <ErrorAlert message={confirm.error} />
        </>
      )}
    </ConfirmSheet>
  );
}
