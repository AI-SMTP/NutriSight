/**
 * 추천 카드 편집기 화면(`docs/specs/frontend-doctor-status.md` '수정 (PATCH)'·'stale 뒤 다시 저장'). 상태는 `useCardEditor`가 가진다.
 *
 * 단계별 표시:
 * - `editing`: 초안 편집 + "저장"
 * - `reloading`: "최신 카드를 다시 읽는 중입니다". 저장 버튼 없음(저장 단축 동작으로도 보내지 않는다)
 * - `pinned`: 초안 위에 "최신 카드"(고정 사본)와 안내 + "내 수정으로 다시 저장"
 * - `reloadFailed`: "최신 카드를 읽지 못했습니다" + 공용 "다시 시도"(`RetryMessage`). 저장 버튼 없음
 * - `closed`: 저장 닫힘 안내, 초안은 읽기 전용
 * - "내 수정 버리기"는 어느 단계에서든(저장 요청 중에도) 누를 수 있다.
 * - 저장 실패 안내는 `role="alert"`, 다시 읽는 중·저장 닫힘 안내는 `role="status"`로 보인다.
 * - 저장 단축 동작: form 제출과 Ctrl·Cmd+Enter (제안)는 저장 버튼과 같은 `save`를 부른다. 저장 가능 판정은
 *   `save`가 한다(버튼이 없는 단계에서도 요청을 보내지 않는다).
 *   - form 제출에는 입력 칸 Enter의 암시적 제출도 포함된다(브라우저 기본 동작을 그대로 둔다. 저장 버튼이 있는
 *     단계에서만 일어난다). 내용 칸(textarea)의 Enter는 줄바꿈이다.
 *   - 한글 등 IME 입력을 확정하는 Enter(`isComposing`, Safari는 `keyCode` 229)는 기본 동작을 막아 암시적 제출
 *     자체가 일어나지 않게 하고 단축 동작으로도 저장하지 않는다. 그래서 제출은 언제나 저장이다.
 * - 편집기가 나타나면 첫 입력 칸으로 포커스를 옮긴다. 사라질 때 포커스가 편집기 안(또는 어디에도 없음)이었는지를
 *   `onClose`로 알려, 패널이 "수정" 버튼으로 돌려줄지 정한다.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";

import { Button } from "../../components/Button";
import mealStyles from "../shared/MealScreen.module.css";
import { ErrorAlert, RetryMessage } from "../shared/MealScreenParts";
import styles from "./DoctorPage.module.css";
import { ItemEditor } from "./ItemEditor";
import { EDIT_MESSAGES as E } from "./messages";
import { ActiveCard } from "./RecommendationCard";
import { canSave, type CardEditor as CardEditorState, type EditSession } from "./useCardEditor";

interface PhaseProps {
  editor: CardEditorState;
  session: EditSession;
}

/** 단계 안내(고정 사본·다시 읽기 실패·저장 닫힘) */
function PhaseStatus({ editor, session }: PhaseProps) {
  switch (session.phase) {
    case "reloading":
      return (
        <p role="status" className={mealStyles.messageText}>
          {E.reloading}
        </p>
      );
    case "reloadFailed":
      return <RetryMessage message={E.reloadFailed} onRetry={editor.retry} />;
    case "closed":
      return (
        <p role="status" className={mealStyles.messageText}>
          {E.closed}
        </p>
      );
    case "pinned":
      return session.pinned === null ? null : (
        <section aria-label={E.pinnedTitle} className={styles.pinned}>
          <h3 className={styles.subTitle}>{E.pinnedTitle}</h3>
          <ActiveCard card={session.pinned} />
          <p className={styles.itemMeta}>{E.pinnedNotice}</p>
        </section>
      );
    default:
      return null;
  }
}

/** 저장 버튼: `editing`은 "저장", `pinned`는 "내 수정으로 다시 저장". 그 밖의 단계에는 없다 */
function SaveButton({ editor, session }: PhaseProps) {
  if (!canSave(session.phase)) return null;
  return (
    <Button type="submit" disabled={editor.saving}>
      {session.phase === "pinned" ? E.resave : E.save}
    </Button>
  );
}

/** IME 입력을 확정하는 Enter인지(Safari는 `isComposing` 없이 `keyCode` 229로 보낸다) */
function isComposingEnter(event: KeyboardEvent<HTMLFormElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

/** Ctrl·Cmd+Enter는 저장, IME 확정 Enter는 기본 동작(암시적 제출)을 막는다 */
function saveKeyDown(save: () => void) {
  return (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Enter") return;
    if (isComposingEnter(event)) {
      event.preventDefault();
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    save();
  };
}

const FIRST_FIELD = "input, textarea, select";

/** 나타날 때 첫 입력 칸으로 포커스를 옮기고, 사라지기 직전 포커스가 편집기 안이었는지 `onClose`로 알린다 */
function useEditorFocus(onClose: (hadFocus: boolean) => void) {
  const formRef = useRef<HTMLFormElement>(null);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>(FIRST_FIELD)?.focus();
  }, []);
  // 레이아웃 정리는 편집기 DOM이 지워지기 전에 돈다
  useLayoutEffect(() => {
    const form = formRef.current;
    return () => {
      const active = document.activeElement;
      onCloseRef.current(active === null || active === document.body || !!form?.contains(active));
    };
  }, []);
  return formRef;
}

interface CardEditorProps extends PhaseProps {
  /** 편집기가 사라질 때. 포커스가 편집기 안(또는 어디에도 없음)이었으면 `true` */
  onClose: (hadFocus: boolean) => void;
}

export function CardEditor({ editor, session, onClose }: CardEditorProps) {
  const formRef = useEditorFocus(onClose);
  return (
    <form
      ref={formRef}
      aria-label={E.editor}
      className={styles.editor}
      onSubmit={(event) => {
        event.preventDefault();
        editor.save();
      }}
      onKeyDown={saveKeyDown(editor.save)}
      noValidate
    >
      <h3 className={styles.subTitle}>{E.editor}</h3>
      <ErrorAlert message={session.notice} />
      <PhaseStatus editor={editor} session={session} />
      <ItemEditor
        items={session.items}
        onChange={editor.setItems}
        showErrors={session.showErrors}
        readOnly={session.phase === "closed"}
        reservedIds={session.originalIds}
      />
      <div className={styles.actions}>
        <SaveButton editor={editor} session={session} />
        <Button variant="secondary" onClick={editor.discard}>
          {E.discard}
        </Button>
      </div>
    </form>
  );
}
