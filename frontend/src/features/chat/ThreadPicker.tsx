/**
 * 스레드 고르기와 "새 대화"(대화 스펙 3.4 '고른 스레드', 3.6 '스레드 목록 조회 실패').
 *
 * - 목록은 응답 순서(`created_at` 내림차순) 그대로 보인다. 이름은 `title`, `null`이면 "새 대화"이고 보조로
 *   `created_at`의 날짜·시각을 붙인다(서버 문자열 그대로, 시간대 변환 없음).
 * - 고른 스레드가 목록에 없으면(첫 질문 때 만든 스레드가 목록을 다시 읽기 전, 목록이 있는데 빈 대화) 맨 앞에
 *   "새 대화" 항목을 둔다. 목록이 비면 고르기 없이 "새 대화" 버튼만 보인다.
 * - 조회 상태는 공용 `ResourcePanel`이 그린다(불러오는 중, "불러오지 못했습니다 · 다시 시도", 재조회 실패).
 *   404는 패널 안내("환자를 찾을 수 없습니다")가 맡으므로 여기서는 그리지 않는다.
 * - `memo`로 감싼다. 자원·콜백 참조는 `useChatPanel`이 그대로 둔다.
 */
import { memo, useId, type ChangeEvent } from "react";

import type { Thread } from "../../api/threads";
import { Button } from "../../components/Button";
import { formatStamp } from "../../lib/format";
import { ResourcePanel } from "../shared/ResourcePanel";
import type { Resource } from "../shared/useResource";
import styles from "./ChatPanel.module.css";
import { CHAT_LABELS } from "./labels";
import { CHAT_INPUT } from "./messages";

export interface ThreadPickerProps {
  readonly threads: Resource<Thread[]>;
  readonly selectedThreadId: string | null;
  readonly creatingThread: boolean;
  readonly onSelect: (threadId: string) => void;
  readonly onNewThread: () => void;
}

/** 스레드 이름: `title`(없으면 "새 대화") · `created_at` 날짜·시각 */
function threadLabel(thread: Thread): string {
  return `${thread.title ?? CHAT_INPUT.untitled} · ${formatStamp(thread.created_at)}`;
}

interface ThreadSelectProps {
  readonly threads: readonly Thread[];
  readonly selectedThreadId: string | null;
  readonly onSelect: (threadId: string) => void;
}

function ThreadSelect({ threads, selectedThreadId, onSelect }: ThreadSelectProps) {
  const selectId = useId();
  const listed = threads.some((thread) => thread.thread_id === selectedThreadId);
  const value = selectedThreadId ?? "";
  const change = (event: ChangeEvent<HTMLSelectElement>) => {
    if (event.target.value !== "") onSelect(event.target.value);
  };
  return (
    <>
      <label htmlFor={selectId} className="visually-hidden">
        {CHAT_LABELS.threadPicker}
      </label>
      <select id={selectId} className={styles.threadSelect} value={value} onChange={change}>
        {!listed && <option value={value}>{CHAT_INPUT.untitled}</option>}
        {threads.map((thread) => (
          <option key={thread.thread_id} value={thread.thread_id}>
            {threadLabel(thread)}
          </option>
        ))}
      </select>
    </>
  );
}

export const ThreadPicker = memo(function ThreadPicker(props: ThreadPickerProps) {
  const { threads, selectedThreadId, creatingThread, onSelect, onNewThread } = props;
  return (
    <div className={styles.threads}>
      <ResourcePanel resource={threads} hideNotFound>
        {(list) => (
          <div className={styles.threadRow}>
            {list.length > 0 && (
              <ThreadSelect
                threads={list}
                selectedThreadId={selectedThreadId}
                onSelect={onSelect}
              />
            )}
            <Button variant="secondary" onClick={onNewThread} disabled={creatingThread}>
              {CHAT_INPUT.untitled}
            </Button>
          </div>
        )}
      </ResourcePanel>
    </div>
  );
});
