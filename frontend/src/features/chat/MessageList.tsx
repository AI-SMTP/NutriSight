/**
 * 메시지 목록(대화 스펙 3.4 '화면 메시지 모델', 3.5 표시 규칙·접근성과 스크롤).
 *
 * - 서버 기록(`messages`)을 말풍선으로 그린 뒤 로컬 턴 목록(`localTurns`)을 차례로 이어 그린다.
 * - 로컬 턴 하나는 질문 말풍선, 부분들(text 부분 = 말풍선, tool 부분 = 도구 줄), `error` 턴의 서버 고정 문장이다.
 * - 다시 그리기: 목록·턴·말풍선·도구 줄을 모두 `memo`로 두고 렌더마다 새로 만든 함수·객체 prop을 넘기지 않는다.
 *   바뀌지 않은 턴·부분은 참조가 그대로라(`chatReducer`·`turns`의 참조 불변식) 마지막 말풍선만 다시 그린다.
 *   질문 말풍선의 내용 객체는 질문 글자가 바뀔 때만 새로 만든다.
 * - 목록은 `role="log"`·`aria-live="off"`다. 상태 알림은 패널의 보이지 않는 `role="status"` 영역이 맡는다.
 *   맨 아래에 붙어 있으면 새 내용에 맞춰 내려간다(`useStickToBottom`).
 */
import { memo, useMemo } from "react";

import type { ThreadMessage } from "../../api/threads";
import type { LocalTurn } from "./chatReducer";
import styles from "./ChatPanel.module.css";
import { CHAT_LABELS } from "./labels";
import { MessageBubble } from "./MessageBubble";
import { ToolStatus } from "./ToolStatus";
import { useStickToBottom } from "./useStickToBottom";

export interface MessageListProps {
  /** 서버 기록(마지막으로 반영한 응답) */
  readonly messages: readonly ThreadMessage[];
  /** 이 화면에서 보낸 질문의 턴(보낸 순서) */
  readonly localTurns: readonly LocalTurn[];
}

/** 로컬 턴 하나. 질문은 앞뒤 공백을 떼고 보인다(표시만, 보낸 값은 그대로) */
const LocalTurnView = memo(function LocalTurnView({ turn }: { readonly turn: LocalTurn }) {
  const question = useMemo<ThreadMessage>(
    () => ({ role: "user", text: turn.question.trim() }),
    [turn.question],
  );
  return (
    <>
      <MessageBubble content={question} />
      {turn.parts.map((part, index) =>
        part.kind === "text" ? (
          // 부분은 끝에만 더해지므로 위치가 곧 정체다
          <MessageBubble key={index} content={part} />
        ) : (
          <ToolStatus key={`${index}:${part.call_id}`} part={part} />
        ),
      )}
      {turn.phase === "error" && turn.errorMessage !== undefined && (
        <p className={styles.turnError}>{turn.errorMessage}</p>
      )}
    </>
  );
});

export const MessageList = memo(function MessageList({ messages, localTurns }: MessageListProps) {
  const { ref, onScroll } = useStickToBottom();
  return (
    <div
      ref={ref}
      className={styles.log}
      role="log"
      aria-live="off"
      aria-label={CHAT_LABELS.log}
      onScroll={onScroll}
    >
      {/* 서버 기록은 통째로만 바뀌므로(D7) 위치가 곧 정체다 */}
      {messages.map((message, index) => (
        <MessageBubble key={`s${index}`} content={message} />
      ))}
      {localTurns.map((turn, index) => (
        <LocalTurnView key={`t${index}`} turn={turn} />
      ))}
    </div>
  );
});
