/**
 * 항목 편집기(`docs/specs/frontend-doctor-status.md` '수정 (PATCH)'). 카드 수정과 직접 처방이 함께 쓴다.
 *
 * - 기존 항목은 `title`·`detail`·`duration_days`·`review_date`만 고친다. `type`은 읽기 전용 글자로 보인다.
 * - 새 항목은 "항목 추가"로 끝에 붙고 `type`을 7종 선택 상자로 고른다. 항목마다 삭제할 수 있고 순서 바꾸기는 없다.
 * - 칸 오류(`validateDraftItem`)는 `showErrors`일 때 `aria-invalid`와 칸 아래 문구(`aria-describedby`)로 보인다.
 * - `readOnly`는 저장이 닫힌 초안 표시용이다. 입력 칸은 읽기 전용, 추가·삭제·유형 선택은 숨긴다.
 * - 새 항목 ID는 지금 초안의 ID와 `reservedIds`(지운 원래 항목 ID 포함)를 모두 피한다.
 * - 항목마다 이름이 "항목 N"인 묶음(fieldset)이다. 바뀐 항목 목록은 새 배열로 `onChange`에 넘긴다.
 */
import { useId, type ChangeEvent, type ReactNode } from "react";

import type { PrescriptionType } from "../../api/patients";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import styles from "./DoctorPage.module.css";
import {
  newDraftItem,
  PRESCRIPTION_TYPES,
  validateDraftItem,
  type DraftErrors,
  type DraftItem,
} from "./itemDraft";
import { PRESCRIPTION_TYPE_LABELS } from "./labels";
import { DRAFT_MESSAGES as D, EDIT_MESSAGES as E } from "./messages";

interface ItemEditorProps {
  items: readonly DraftItem[];
  onChange: (items: readonly DraftItem[]) => void;
  /** 칸 오류를 보일지 */
  showErrors: boolean;
  /** 저장이 닫힌 초안 표시(읽기 전용) */
  readOnly?: boolean;
  /** 새 항목 ID가 피할 ID(편집 시작 때 카드에 있던 항목 등). 지금 초안의 ID는 따로 피한다 */
  reservedIds?: readonly string[];
}

/** 텍스트로 고치는 칸 */
type TextKey = "title" | "detail" | "duration_days" | "review_date";

interface ShellProps {
  label: string;
  error: string | undefined;
  /** 입력 칸 요소에 붙일 id·`aria-invalid`·`aria-describedby`를 받아 칸을 그린다 */
  children: (control: ControlAria) => ReactNode;
}

interface ControlAria {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

/** 칸 껍데기: 이름(label)·입력 칸·칸 오류 문구. 오류가 있으면 칸에 `aria-invalid`와 문구 연결을 붙인다 */
function FieldShell({ label, error, children }: ShellProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const invalid = error !== undefined;
  return (
    <div className={styles.editorField}>
      <label htmlFor={id} className={styles.editorFieldName}>
        {label}
      </label>
      {children({
        id,
        "aria-invalid": invalid ? true : undefined,
        "aria-describedby": invalid ? errorId : undefined,
      })}
      {invalid && (
        <p id={errorId} className={styles.fieldError}>
          {error}
        </p>
      )}
    </div>
  );
}

interface FieldProps {
  label: string;
  value: string;
  error: string | undefined;
  readOnly: boolean;
  multiline?: boolean;
  inputMode?: "numeric";
  placeholder?: string;
  onChange: (value: string) => void;
}

/** 글자 입력 칸(한 줄 또는 여러 줄) */
function Field({ label, value, error, readOnly, multiline, onChange, ...rest }: FieldProps) {
  const change = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    onChange(event.target.value);
  return (
    <FieldShell label={label} error={error}>
      {(aria) => {
        const props = { ...aria, value, readOnly, className: styles.editorInput, onChange: change };
        return multiline ? (
          <textarea rows={2} {...props} />
        ) : (
          <input type="text" {...props} {...rest} />
        );
      }}
    </FieldShell>
  );
}

interface TypeFieldProps {
  item: DraftItem;
  error: string | undefined;
  readOnly: boolean;
  onChange: (type: PrescriptionType) => void;
}

/** 유형: 새 항목은 7종 선택 상자, 기존 항목(또는 읽기 전용)은 글자 */
function TypeField({ item, error, readOnly, onChange }: TypeFieldProps) {
  if (!item.isNew || readOnly) {
    return (
      <p className={styles.entryHead}>
        <span>{D.typeField}</span>
        <span>{PRESCRIPTION_TYPE_LABELS[item.type] ?? item.type}</span>
      </p>
    );
  }
  return (
    <FieldShell label={D.typeField} error={error}>
      {(aria) => (
        <select
          {...aria}
          value={item.type}
          className={styles.editorInput}
          onChange={(event) => onChange(event.target.value as PrescriptionType)}
        >
          {PRESCRIPTION_TYPES.map((type) => (
            <option key={type} value={type}>
              {PRESCRIPTION_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
      )}
    </FieldShell>
  );
}

interface ItemFieldsProps {
  index: number;
  item: DraftItem;
  errors: DraftErrors;
  readOnly: boolean;
  onChange: (item: DraftItem) => void;
  onRemove: () => void;
}

function ItemFields({ index, item, errors, readOnly, onChange, onRemove }: ItemFieldsProps) {
  const text = (key: TextKey) => ({
    value: item[key],
    error: errors[key],
    readOnly,
    onChange: (value: string) => onChange({ ...item, [key]: value }),
  });
  return (
    <fieldset className={styles.editorItem}>
      <legend className={styles.editorLegend}>{`${E.itemGroup} ${index + 1}`}</legend>
      {item.isNew && <Badge tone="primary">{E.newItem}</Badge>}
      <TypeField
        item={item}
        error={errors.type}
        readOnly={readOnly}
        onChange={(type) => onChange({ ...item, type })}
      />
      <Field label={D.titleField} {...text("title")} />
      <Field label={D.detailField} multiline {...text("detail")} />
      <Field label={D.durationField} inputMode="numeric" {...text("duration_days")} />
      <Field label={D.reviewDateField} placeholder="YYYY-MM-DD" {...text("review_date")} />
      {!readOnly && (
        <div className={styles.actions}>
          <Button variant="secondary" onClick={onRemove}>
            {E.removeItem}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

const NEW_ITEM_TYPE: PrescriptionType = "other";

export function ItemEditor({
  items,
  onChange,
  showErrors,
  readOnly = false,
  reservedIds = [],
}: ItemEditorProps) {
  const replaceAt = (index: number, next: DraftItem) =>
    onChange(items.map((item, i) => (i === index ? next : item)));
  const removeAt = (index: number) => onChange(items.filter((_, i) => i !== index));
  const append = () =>
    onChange([
      ...items,
      newDraftItem(NEW_ITEM_TYPE, [...reservedIds, ...items.map((item) => item.item_id)]),
    ]);
  return (
    <div className={styles.editorItems}>
      {items.map((item, index) => (
        <ItemFields
          key={item.item_id}
          index={index}
          item={item}
          errors={showErrors ? validateDraftItem(item) : {}}
          readOnly={readOnly}
          onChange={(next) => replaceAt(index, next)}
          onRemove={() => removeAt(index)}
        />
      ))}
      {!readOnly && (
        <div className={styles.actions}>
          <Button variant="secondary" onClick={append}>
            {E.addItem}
          </Button>
        </div>
      )}
    </div>
  );
}
