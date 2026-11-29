// 대화 패널 테스트 공용 도우미: 스트림 진행 이벤트·종료 결과·메시지 응답·로컬 턴(화면 테스트용) 만들기.
import type { ChatStreamResult } from "../api/chatEvents";
import type { ThreadMessage, ThreadMessages } from "../api/threads";
import type { LocalTurn, ProgressEvent, ToolPart } from "../features/chat/chatReducer";

export function token(text: string): ProgressEvent {
  return { name: "token", data: { text } };
}

export function toolStart(callId: string, tool = "search_guidelines"): ProgressEvent {
  return { name: "tool_start", data: { tool, call_id: callId } };
}

export function toolEnd(callId: string, ok: boolean, summary: string): ProgressEvent {
  return { name: "tool_end", data: { tool: "search_guidelines", call_id: callId, ok, summary } };
}

export const cardUpdated: ProgressEvent = {
  name: "card_updated",
  data: { recommendation_id: "rec_1" },
};

export const DONE: ChatStreamResult = { end: "done" };
export const DROPPED: ChatStreamResult = { end: "dropped" };

export function streamError(message = "실패"): ChatStreamResult {
  return { end: "error", code: "agent_failed", message };
}

export function userMessage(text: string): ThreadMessage {
  return { role: "user", text };
}

export function assistantMessage(text: string): ThreadMessage {
  return { role: "assistant", text };
}

/** `GET /api/threads/{id}/messages` 응답 */
export function threadMessages(
  messages: readonly ThreadMessage[],
  running = false,
  threadId = "th_1",
  patientId = "P001",
): ThreadMessages {
  return { thread_id: threadId, patient_id: patientId, running, messages: [...messages] };
}

/** 로컬 턴의 tool 부분. 기본은 실행 중인 `get_intake_summary` */
export function tool(overrides: Partial<ToolPart> = {}): ToolPart {
  return {
    kind: "tool",
    call_id: "c1",
    tool: "get_intake_summary",
    status: "running",
    cardUpdated: false,
    ...overrides,
  };
}

/** 로컬 턴. 기본은 부분이 없는 `streaming` 턴 */
export function turn(overrides: Partial<LocalTurn> = {}): LocalTurn {
  return { question: "질문", parts: [], phase: "streaming", ...overrides };
}
