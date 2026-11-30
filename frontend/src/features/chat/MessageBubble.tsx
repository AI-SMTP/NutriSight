/**
 * 말풍선 하나(대화 스펙 3.5, D4). 서버 기록의 메시지 하나 또는 로컬 턴의 text 부분 하나를 받는다.
 *
 * - `memo`로 감싼다. 바뀌지 않은 메시지·부분 객체는 참조가 그대로라(`chatReducer`의 참조 불변식) 앞 말풍선을
 *   다시 그리지 않는다.
 * - 본문은 텍스트 노드로만 그린다. HTML·마크다운으로 해석하지 않고 줄바꿈은 `white-space: pre-wrap`으로 유지한다.
 */
import { memo } from "react";

import type { ThreadMessage } from "../../api/threads";
import type { TextPart } from "./chatReducer";
import styles from "./ChatPanel.module.css";

export interface MessageBubbleProps {
  /** 서버 기록의 메시지(질문·답변) 또는 로컬 턴의 답변 text 부분 */
  readonly content: ThreadMessage | TextPart;
}

export const MessageBubble = memo(function MessageBubble({ content }: MessageBubbleProps) {
  // text 부분은 답변이다
  const role = "role" in content ? content.role : "assistant";
  return (
    <div
      className={`${styles.bubble} ${role === "user" ? styles.question : styles.answer}`}
      data-role={role}
    >
      <p className={styles.bubbleText}>{content.text}</p>
    </div>
  );
});
