/**
 * 화면 ③ 대화 패널(대화 스펙 3.4–3.7, G3). 상태·판정은 `useChatPanel`이 정하고 여기서는 그 값대로 그리기만 한다.
 *
 * 위에서 아래로: 스레드 고르기와 "새 대화" → 기록(`messagesView`대로: 숨김·불러오는 중·다시 시도·메시지 목록) →
 * 안내(오류·수신 판별) → 복구 상한 뒤(`recoveryStatus === "timed_out"`) "응답 상태를 확인하지 못했습니다 · 다시 확인"
 * → 입력칸. 보이지 않는 `role="status"` 영역은 상태 문구 4종(`liveStatus`)만 알린다.
 *
 * DoctorPage는 환자마다 다시 마운트한다: `<ChatPanel key={patientId} patientId={patientId} onCardUpdated={…} />`.
 * 바깥 영역(`aside`, 이름 "대화")은 DoctorPage가 두므로 패널 뿌리는 이름 없는 `div`다.
 */
import mealStyles from "../shared/MealScreen.module.css";
import { RetryMessage } from "../shared/MealScreenParts";
import { RESOURCE_MESSAGES } from "../shared/ResourcePanel";
import styles from "./ChatPanel.module.css";
import { Composer } from "./Composer";
import { CHAT_BLOCK } from "./messages";
import { MessageList } from "./MessageList";
import { ThreadPicker } from "./ThreadPicker";
import { useChatPanel, type ChatPanel as ChatPanelState } from "./useChatPanel";

export interface ChatPanelProps {
  readonly patientId: string;
  /** `card_updated`를 받을 때와 복구·확인이 끝날 때 부른다(추천 카드 다시 읽기) */
  readonly onCardUpdated: () => void;
}

/** 고른 스레드 기록. `hidden`(목록 읽기 전·메시지 404)은 그리지 않는다 */
function MessageArea({ panel }: { readonly panel: ChatPanelState }) {
  switch (panel.messagesView) {
    case "hidden":
      return null;
    case "loading":
      return <p className={mealStyles.messageText}>{RESOURCE_MESSAGES.loading}</p>;
    case "unreachable":
      return (
        <RetryMessage
          message={RESOURCE_MESSAGES.unreachable}
          onRetry={panel.messageResource.refetch}
        />
      );
    case "ready":
      return <MessageList messages={panel.messages} localTurns={panel.localTurns} />;
  }
}

export function ChatPanel({ patientId, onCardUpdated }: ChatPanelProps) {
  const panel = useChatPanel({ patientId, onCardUpdated });
  return (
    <div className={styles.panel}>
      <ThreadPicker
        threads={panel.threads}
        selectedThreadId={panel.selectedThreadId}
        creatingThread={panel.creatingThread}
        onSelect={panel.selectThread}
        onNewThread={panel.newThread}
      />
      <MessageArea panel={panel} />
      {panel.notice !== null && <p className={styles.notice}>{panel.notice}</p>}
      {panel.recoveryStatus === "timed_out" && (
        <RetryMessage
          message={CHAT_BLOCK.timedOut}
          actionLabel={CHAT_BLOCK.recheck}
          onRetry={panel.recheck}
        />
      )}
      <Composer
        value={panel.composer}
        onChange={panel.setComposer}
        onSend={panel.send}
        canSend={panel.canSend}
        blockNotice={panel.blockNotice}
      />
      <p role="status" className="visually-hidden">
        {panel.liveStatus}
      </p>
    </div>
  );
}
