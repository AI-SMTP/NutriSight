/**
 * 질문 입력칸(대화 스펙 3.6 '입력'·'막기').
 *
 * - 여러 줄 입력칸. Enter는 보내기, Shift+Enter는 줄바꿈이다. 한글 조합 중(`isComposing`, Safari는 keyCode 229)의
 *   Enter는 보내지도 막지도 않는다(조합 확정).
 * - 보내기 판정(`canSend`)은 패널이 정한다(진행 상태 + 앞뒤 공백을 뗀 1~2,000자). 막혀 있으면 Enter·버튼 모두
 *   보내지 않는다. 입력칸은 막힌 동안에도 쓸 수 있다.
 * - 앞뒤 공백을 뗀 길이가 2,000자를 넘으면 글자 수와 "2,000자까지 보낼 수 있습니다"를 보인다.
 * - 막힘 이유(`blockNotice`)가 있으면 입력칸 아래에 보인다.
 * - `memo`로 감싼다. `onChange`·`onSend`는 `useChatPanel`이 늘 같은 함수로 준다.
 */
import { memo, useId, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";

import { Button } from "../../components/Button";
import styles from "./ChatPanel.module.css";
import { CHAT_LABELS } from "./labels";
import { CHAT_INPUT, QUESTION_MAX_CHARS } from "./messages";

export interface ComposerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSend: () => void;
  readonly canSend: boolean;
  /** 보내기를 막는 이유. 없으면 `null` */
  readonly blockNotice: string | null;
}

const COUNT_FORMAT = new Intl.NumberFormat("ko-KR");

/** IME 입력을 확정하는 Enter인지(Safari는 `isComposing` 없이 keyCode 229로 보낸다) */
function isComposingEnter(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export const Composer = memo(function Composer(props: ComposerProps) {
  const { value, onChange, onSend, canSend, blockNotice } = props;
  const inputId = useId();
  const hintId = useId();
  // UTF-16 코드 단위 수다. `isValidQuestion`과 같은 셈이며, 이모지 등은 더 길게 세어 엄격한 쪽으로 틀린다
  const length = value.trim().length;
  const tooLong = length > QUESTION_MAX_CHARS;

  /** 제출·Enter 공용: 기본 동작(제출·줄바꿈)을 막고 열려 있으면 보낸다 */
  const trySend = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault();
    if (canSend) onSend();
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !isComposingEnter(event)) trySend(event);
  };
  const change = (event: ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value);

  return (
    <form className={styles.composer} onSubmit={trySend}>
      <label htmlFor={inputId} className="visually-hidden">
        {CHAT_LABELS.input}
      </label>
      <textarea
        id={inputId}
        className={styles.input}
        value={value}
        onChange={change}
        onKeyDown={keyDown}
        rows={3}
        aria-describedby={hintId}
        aria-invalid={tooLong || undefined}
      />
      <div id={hintId} className={styles.composerHints}>
        {tooLong && (
          <>
            <p className={styles.hintError}>
              {COUNT_FORMAT.format(length)} / {COUNT_FORMAT.format(QUESTION_MAX_CHARS)}자
            </p>
            <p className={styles.hintError}>{CHAT_INPUT.tooLong}</p>
          </>
        )}
        {blockNotice !== null && <p className={styles.hint}>{blockNotice}</p>}
      </div>
      <Button type="submit" disabled={!canSend} className={styles.sendButton}>
        {CHAT_LABELS.send}
      </Button>
    </form>
  );
});
