/**
 * 도구 줄 하나(대화 스펙 3.5). 말풍선 사이의 한 줄 상태 표시다.
 *
 * - 한국어 도구 이름(모르는 이름은 그대로), 실행 상태(실행 중·성공·실패), `summary`를 보인다.
 * - `cardUpdated`이면 "추천 카드를 고쳤습니다"를 함께 보인다.
 * - `memo`로 감싼다. 바뀌지 않은 부분 객체는 다시 그리지 않는다.
 */
import { memo } from "react";

import type { ToolPart } from "./chatReducer";
import styles from "./ChatPanel.module.css";
import { CHAT_LABELS, TOOL_STATUS_LABELS, toolLabel } from "./labels";

export interface ToolStatusProps {
  readonly part: ToolPart;
}

export const ToolStatus = memo(function ToolStatus({ part }: ToolStatusProps) {
  return (
    <p className={styles.tool} data-tool-status={part.status}>
      <span className={styles.toolEmphasis}>{toolLabel(part.tool)}</span>{" "}
      <span>{TOOL_STATUS_LABELS[part.status]}</span>
      {part.summary !== undefined && <span> · {part.summary}</span>}
      {part.cardUpdated && (
        <span className={styles.toolEmphasis}> · {CHAT_LABELS.cardUpdated}</span>
      )}
    </p>
  );
});
