/**
 * 대화 스트림 → 로컬 턴의 화면 부분 변환(대화 스펙 3.5 표, 3.4 '화면 메시지 모델'). 순수 함수만 둔다.
 *
 * - 진행 이벤트(`token`·`tool_start`·`tool_end`·`card_updated`)는 `applyChatEvents`가, 턴 끝(`readChatStream`의
 *   결과 `done`·`error`·`dropped`)은 `finishTurn`이 반영한다. 종료 이벤트는 `onEvent`로 오지 않는다.
 * - text 부분 하나가 말풍선 하나, tool 부분은 말풍선 사이의 한 줄 상태 표시다.
 * - "열린 text 부분"은 마지막 부분이 text인 경우다. `tool_start`가 tool 부분을 끝에 더하면 text 부분이 닫히고,
 *   그 뒤 `token`은 새 text 부분을 연다.
 * - 바뀌지 않은 부분·턴 객체는 그대로 재사용한다. 화면은 이 참조로 이전 말풍선을 다시 그리지 않는다.
 * - `card_updated`는 화면 밖 알림(`onCardUpdated`)이 필요하므로 결과에 `notifyCardUpdated`로 알린다.
 */
import type {
  ChatEvent,
  ChatStreamResult,
  ToolEndEvent,
  ToolStartEvent,
} from "../../api/chatEvents";

/** 스트림 중 `onEvent`로 오는 진행 이벤트(종료 이벤트 제외) */
export type ProgressEvent = Exclude<ChatEvent, { name: "done" | "error" }>;

export interface TextPart {
  readonly kind: "text";
  readonly text: string;
}

export interface ToolPart {
  readonly kind: "tool";
  readonly call_id: string;
  readonly tool: string;
  readonly status: "running" | "ok" | "failed";
  readonly summary?: string;
  /** 이 도구 실행으로 추천 카드를 고쳤음("추천 카드를 고쳤습니다" 표시) */
  readonly cardUpdated: boolean;
}

export type TurnPart = TextPart | ToolPart;

export type TurnPhase = "sending" | "streaming" | "done" | "error" | "recovering";

export interface LocalTurn {
  readonly question: string;
  readonly parts: readonly TurnPart[];
  readonly phase: TurnPhase;
  /** `error` 결과의 `message`(서버의 코드별 고정 문장). `phase = "error"`일 때만 있다 */
  readonly errorMessage?: string;
}

export interface ChatReduceResult {
  readonly turn: LocalTurn;
  /** 반영한 이벤트에 `card_updated`가 있어 화면 밖으로 `onCardUpdated()`를 불러야 함 */
  readonly notifyCardUpdated: boolean;
}

/** 질문을 보낼 때의 새 턴 */
export function newTurn(question: string): LocalTurn {
  return { question, parts: [], phase: "sending" };
}

/**
 * 한 묶음 반영 동안만 쓰는 부분 초안. `parts`는 입력 배열의 복사본이고 원래 부분 객체를 그대로 담는다.
 * 이어지는 토큰은 `pendingText`에 모았다가 다른 이벤트 전이나 묶음 끝에 새 text 부분 하나로 넣는다.
 */
interface PartsDraft {
  readonly parts: TurnPart[];
  changed: boolean;
  pendingText: { index: number; text: string } | null;
}

function flushText(draft: PartsDraft): void {
  if (draft.pendingText === null) return;
  const { index, text } = draft.pendingText;
  draft.parts[index] = { kind: "text", text };
  draft.pendingText = null;
}

function appendToken(draft: PartsDraft, text: string): void {
  draft.changed = true;
  if (draft.pendingText !== null) {
    draft.pendingText.text += text;
    return;
  }
  const lastIndex = draft.parts.length - 1;
  const last = draft.parts[lastIndex];
  if (last?.kind === "text") {
    draft.pendingText = { index: lastIndex, text: last.text + text };
    return;
  }
  // 자리를 먼저 잡고 내용은 flushText가 채운다.
  draft.parts.push({ kind: "text", text: "" });
  draft.pendingText = { index: draft.parts.length - 1, text };
}

function startTool(draft: PartsDraft, data: ToolStartEvent): void {
  flushText(draft);
  draft.parts.push({
    kind: "tool",
    call_id: data.call_id,
    tool: data.tool,
    status: "running",
    cardUpdated: false,
  });
  draft.changed = true;
}

function endTool(draft: PartsDraft, data: ToolEndEvent): void {
  flushText(draft);
  const index = draft.parts.findLastIndex(
    (part) => part.kind === "tool" && part.call_id === data.call_id,
  );
  const part = draft.parts[index];
  // 짝이 없으면 무시한다(스펙 3.5)
  if (part?.kind !== "tool") return;
  draft.parts[index] = { ...part, status: data.ok ? "ok" : "failed", summary: data.summary };
  draft.changed = true;
}

function markCardUpdated(draft: PartsDraft): void {
  flushText(draft);
  const index = draft.parts.findLastIndex((part) => part.kind === "tool");
  const part = draft.parts[index];
  // tool 부분이 없으면 표시 없이 알림만 한다(스펙 3.5). 이미 표시돼 있으면 부분을 그대로 둔다.
  if (part?.kind !== "tool" || part.cardUpdated) return;
  draft.parts[index] = { ...part, cardUpdated: true };
  draft.changed = true;
}

/**
 * 진행 이벤트 여러 개를 차례로 반영한다(프레임 묶음 반영). 결과는 하나씩 반영한 것과 같고,
 * 아무것도 바뀌지 않으면 입력 턴을 그대로 돌려준다. 내용이 바뀌면 `sending`을 `streaming`으로 넘긴다.
 */
export function applyChatEvents(
  turn: LocalTurn,
  events: readonly ProgressEvent[],
): ChatReduceResult {
  const draft: PartsDraft = { parts: [...turn.parts], changed: false, pendingText: null };
  for (const event of events) {
    switch (event.name) {
      case "token":
        appendToken(draft, event.data.text);
        break;
      case "tool_start":
        startTool(draft, event.data);
        break;
      case "tool_end":
        endTool(draft, event.data);
        break;
      case "card_updated":
        markCardUpdated(draft);
        break;
    }
  }
  flushText(draft);
  const notifyCardUpdated = events.some((event) => event.name === "card_updated");
  if (!draft.changed) return { turn, notifyCardUpdated };
  const phase = turn.phase === "sending" ? "streaming" : turn.phase;
  return { turn: { ...turn, parts: draft.parts, phase }, notifyCardUpdated };
}

/** 진행 이벤트 하나를 반영한다(`applyChatEvents`의 한 개짜리) */
export function chatReducer(turn: LocalTurn, event: ProgressEvent): ChatReduceResult {
  return applyChatEvents(turn, [event]);
}

/** 스트림 결과로 턴을 끝낸다: `done` → done, `error` → error와 문장, `dropped` → recovering. 부분은 그대로 */
export function finishTurn(turn: LocalTurn, result: ChatStreamResult): LocalTurn {
  switch (result.end) {
    case "done":
      return { ...turn, phase: "done" };
    case "error":
      return { ...turn, phase: "error", errorMessage: result.message };
    case "dropped":
      return { ...turn, phase: "recovering" };
  }
}
