/**
 * 화면 ③ 대화 모의 상태의 순수 함수: 스레드 생성·목록, 메시지 조회, 질문 검증, 턴 시작·종료, 모의 답변 계획.
 *
 * - 정본: 대화 스펙 3.8 '상태와 핸들러'·'모의 답변'. 판정 순서와 제목 규칙은 백엔드
 *   `app/api/threads.py`·`app/services/chat.py`·`app/services/threads.py`, 답변 분기와 도구 이름은
 *   `app/recommender/agent/fake_model.py`·`tools.py`를 따른다. 필드 이름은 `docs/data-model.md` 6절이다.
 *   다만 수정 분기에서 고칠 카드가 없을 때의 답변("고칠 수 있는 추천 카드가 없습니다.")은 백엔드 문장이
 *   아니라 스펙 3.8 표를 따른다(카드 없음·`active` 아님을 한 문장으로 묶는다).
 * - 쓰기는 받은 상태를 고치지 않고 새 상태를 돌려준다. 시각은 `clinical.ts`의 모의 시계(`tick`)로 만든다.
 *   늦은 타이머가 부를 수 있는 턴 종료(`finishMockTurn`)는 스레드가 없으면(reset 뒤) 상태를 그대로 돌려준다.
 * - 핸들러 계약(Story 4):
 *   1. 질문을 `validateQuestion`으로 검사한 뒤 `startMockTurn`으로 턴을 시작하고, 그 결과 상태로
 *      `planMockTurn`을 부른다(호출 ID가 스레드 기록 길이를 쓰므로 턴마다 달라진다).
 *   2. 핸들러는 계획과 `editByChat`을 같은 상태 스냅샷으로 부른다(둘 다 `chatEditableCard`로 판정한다).
 *   3. `planMockTurn`은 상태를 바꾸지 않는다. 종료 이벤트(`done`·`error`)는 핸들러가 마지막에 하나 붙이고,
 *      답변 기록과 실행 중 해제는 `finishMockTurn`으로 한다.
 * - 모의 한계:
 *   - 글자 수는 UTF-16 `.length`로 센다(Python은 코드 포인트). 공백 판정은 JS `\s`·`trim()`이다.
 *   - 수정 분기는 백엔드 `DRAFT_ITEMS_MAX`(카드 항목 수 상한) 검사를 하지 않는다.
 */
import type { ChatEvent } from "../api/chatEvents";
import type { Thread, ThreadMessage, ThreadMessages } from "../api/threads";
import { NOT_FOUND, tick } from "./clinical";
import { CHAT_FOLLOWUP_ITEM_ID, chatEditableCard } from "./clinicalOutcome";
import { intakeTrend, patientDetail } from "./clinicalQueries";
import {
  extraKeys,
  isRecord,
  issue,
  stringTypeIssue,
  type ValidationIssue,
} from "./clinicalValidation";
import type { MockChat, MockState } from "./types";
import type { WriteFailure, WriteSuccess } from "./writeResult";

/** 실패 결과. 응답 상태 코드와 본문 `detail` */
export type ChatFailure = WriteFailure & { readonly detail: unknown };

/** 상태를 바꾸지 않는 조회·검증 결과 */
export type ChatRead<T> = { readonly ok: true; readonly value: T } | ChatFailure;

/** 상태를 바꾸는 쓰기 결과 */
export type ChatWrite<T> = Omit<WriteSuccess<T>, "events"> | ChatFailure;

/** 모의 턴 계획: 종료 이벤트를 뺀 이벤트 차례와 기록할 답변 본문(토큰을 이은 값) */
export interface MockTurnPlan {
  readonly events: readonly ChatEvent[];
  readonly answer: string;
}

/** 제목 글자 수 상한 (백엔드 `services/threads.TITLE_MAX`) */
const TITLE_MAX = 40;
/** 질문 글자 수 상한 (백엔드 `MESSAGE_TEXT_MAX`) */
const MESSAGE_TEXT_MAX = 2000;
/** 실행 중 409의 `detail` */
const THREAD_BUSY_DETAIL = "thread_busy";
/** 스레드 ID의 16진수 자리 수 (`thr_` + uuid4 hex) */
const THREAD_HEX_DIGITS = 32;

// ── 스레드 ────────────────────────────────────────────────────────────────

function withChat(state: MockState, patch: Partial<MockChat>): MockState {
  return { ...state, chat: { ...state.chat, ...patch } };
}

function hasPatient(state: MockState, patientId: string): boolean {
  return patientDetail(state, patientId) !== undefined;
}

function findThread(state: MockState, threadId: string): Thread | undefined {
  return state.chat.threads.find((t) => t.thread_id === threadId);
}

/** 상태에 반드시 있는 스레드. 없으면 던진다(검증을 거친 뒤에만 부른다) */
function requireThread(state: MockState, threadId: string): Thread {
  const thread = findThread(state, threadId);
  if (!thread) throw new Error(`스레드가 없다: ${threadId}`);
  return thread;
}

/** 상태에 반드시 있는 스레드의 환자 ID. 없으면 던진다(검증을 거친 뒤에만 부른다) */
export function threadPatientId(state: MockState, threadId: string): string {
  return requireThread(state, threadId).patient_id;
}

/** `POST /api/patients/{id}/threads`: 제목 없는 새 스레드. 없는 환자 404 */
export function createMockThread(state: MockState, patientId: string): ChatWrite<Thread> {
  if (!hasPatient(state, patientId)) return NOT_FOUND;
  const [afterClock, at] = tick(state);
  const seq = state.chat.threadSeq;
  const thread: Thread = {
    thread_id: `thr_${seq.toString(16).padStart(THREAD_HEX_DIGITS, "0")}`,
    patient_id: patientId,
    title: null,
    created_at: at,
  };
  const next = withChat(afterClock, {
    threads: [...afterClock.chat.threads, thread],
    threadSeq: seq + 1,
  });
  return { ok: true, state: next, value: thread };
}

/** `GET /api/patients/{id}/threads`: `created_at` 내림차순(같으면 ID 내림차순). 없는 환자 404 */
export function listMockThreads(state: MockState, patientId: string): ChatRead<Thread[]> {
  if (!hasPatient(state, patientId)) return NOT_FOUND;
  const threads = state.chat.threads
    .filter((t) => t.patient_id === patientId)
    .toSorted(
      (a, b) => b.created_at.localeCompare(a.created_at) || b.thread_id.localeCompare(a.thread_id),
    );
  return { ok: true, value: threads };
}

/**
 * `GET /api/threads/{id}/messages`. 실제와 같이 `running`을 기록보다 먼저 읽는다(턴은 기록을 쓴 뒤
 * 실행 중 집합에서 빠지므로 `running = false`면 끝난 턴의 메시지가 모두 응답에 있다). 없는 스레드 404
 */
export function readThreadMessages(state: MockState, threadId: string): ChatRead<ThreadMessages> {
  const thread = findThread(state, threadId);
  if (!thread) return NOT_FOUND;
  const running = state.chat.running.includes(threadId);
  const messages = state.chat.messages[threadId] ?? [];
  return {
    ok: true,
    value: { thread_id: threadId, patient_id: thread.patient_id, running, messages: [...messages] },
  };
}

// ── 질문 검증 ─────────────────────────────────────────────────────────────

const NOT_OBJECT_MSG = "Input should be a valid dictionary or object to extract fields from";
const TEXT_LOC = ["body", "text"] as const;

/** pydantic 길이 제약 오류(`string_too_short`·`string_too_long`)와 그 `ctx` */
function lengthIssue(kind: "short" | "long", text: string): ValidationIssue {
  return kind === "short"
    ? issue("string_too_short", TEXT_LOC, "String should have at least 1 character", text, {
        min_length: 1,
      })
    : issue(
        "string_too_long",
        TEXT_LOC,
        `String should have at most ${MESSAGE_TEXT_MAX} characters`,
        text,
        { max_length: MESSAGE_TEXT_MAX },
      );
}

/** `text` 필드 오류. 문제가 없으면 빈 목록 */
function checkMessageText(body: Readonly<Record<string, unknown>>): ValidationIssue[] {
  if (!Object.hasOwn(body, "text")) return [issue("missing", TEXT_LOC, "Field required", body)];
  const text = body.text;
  if (typeof text !== "string") return [stringTypeIssue(text, TEXT_LOC)];
  const length = text.trim().length;
  if (length < 1) return [lengthIssue("short", text)];
  if (length > MESSAGE_TEXT_MAX) return [lengthIssue("long", text)];
  return [];
}

/**
 * `MessageCreate` 본문 검사(`extra="forbid"`, `text`는 앞뒤 공백을 뗀 뒤 1~2,000자). FastAPI와 같이
 * 필드 오류가 `extra_forbidden`보다 먼저다. 통과하면 앞뒤 공백을 뗀 질문을 돌려준다
 */
function checkMessageBody(body: unknown): ValidationIssue[] | string {
  if (!isRecord(body)) return [issue("model_attributes_type", ["body"], NOT_OBJECT_MSG, body)];
  const issues = [...checkMessageText(body), ...extraKeys(body, ["text"], ["body"])];
  return issues.length > 0 ? issues : (body.text as string).trim();
}

/**
 * `POST /api/threads/{id}/messages`의 판정: 본문 422 → 없는 스레드 404 → 실행 중 409 `thread_busy`.
 * 통과하면 앞뒤 공백을 뗀 질문을 돌려준다
 */
export function validateQuestion(
  state: MockState,
  threadId: string,
  body: unknown,
): ChatRead<string> {
  const checked = checkMessageBody(body);
  if (typeof checked !== "string") return { ok: false, status: 422, detail: checked };
  if (!findThread(state, threadId)) return NOT_FOUND;
  if (state.chat.running.includes(threadId)) {
    return { ok: false, status: 409, detail: THREAD_BUSY_DETAIL };
  }
  return { ok: true, value: checked };
}

// ── 턴 시작·종료 ──────────────────────────────────────────────────────────

/** 첫 질문으로 만든 제목: 연속 공백을 한 칸으로 줄이고 앞뒤를 뗀 앞 40자. 비면 `null` */
function titleOf(question: string): string | null {
  const title = question.split(/\s+/).filter(Boolean).join(" ").slice(0, TITLE_MAX);
  return title === "" ? null : title;
}

function appendMessage(state: MockState, threadId: string, message: ThreadMessage): MockState {
  const history = state.chat.messages[threadId] ?? [];
  return withChat(state, {
    messages: { ...state.chat.messages, [threadId]: [...history, message] },
  });
}

/**
 * 턴 시작: 실행 중 집합에 넣고 질문을 기록한다. 제목이 없는 스레드면 첫 질문으로 제목을 넣는다
 * (백엔드 `set_first_title`). 검증(`validateQuestion`)을 통과한 스레드에만 부른다
 */
export function startMockTurn(state: MockState, threadId: string, question: string): MockState {
  const thread = requireThread(state, threadId);
  const title = thread.title ?? titleOf(question);
  const { threads, running, messages } = state.chat;
  return withChat(state, {
    threads: threads.map((t) => (t.thread_id === threadId ? { ...t, title } : t)),
    running: [...running, threadId],
    messages: {
      ...messages,
      [threadId]: [...(messages[threadId] ?? []), { role: "user", text: question }],
    },
  });
}

/**
 * 턴 종료: 본문 있는 답변이면 기록하고 실행 중 집합에서 뺀다(기록을 먼저 쓰고 예약을 푼다).
 * 스레드가 없으면(reset 뒤 늦은 타이머) 상태를 그대로 돌려준다
 */
export function finishMockTurn(
  state: MockState,
  threadId: string,
  answer: string | null,
): MockState {
  if (!findThread(state, threadId)) return state;
  const recorded = answer
    ? appendMessage(state, threadId, { role: "assistant", text: answer })
    : state;
  return withChat(recorded, { running: recorded.chat.running.filter((id) => id !== threadId) });
}

// ── 모의 답변 (백엔드 가짜 채팅 모델 분기) ───────────────────────────────

/** 답변 앞 표시 (백엔드 `fake_model.ANSWER_PREFIX`) */
const ANSWER_PREFIX = "[모의 응답] ";
const SUMMARY_DAYS = 7;
const EDIT_WORDS = ["수정", "추가"] as const;
const EVIDENCE_WORDS = ["근거", "가이드라인"] as const;
const SUMMARY_TOOL = "get_intake_summary";
const SEARCH_TOOL = "search_guidelines";
const DRAFT_TOOL = "draft_prescription";
/** 모의 가이드라인 검색 결과(문서 ID·절) */
const MOCK_GUIDELINE_HITS: readonly { doc_id: string; section: string }[] = [
  { doc_id: "espen_geriatrics", section: "R20" },
  { doc_id: "espen_geriatrics", section: "R23" },
];
const NO_EDITABLE_CARD = "고칠 수 있는 추천 카드가 없습니다.";
/** 답변 조각: 어절과 뒤따르는 공백(이으면 원문이다) */
const WORD = /\S+\s*/g;

interface ToolCall {
  readonly tool: string;
  readonly summary: string;
}

/** 분기 결과: 차례로 부를 도구, (수정했으면) 고친 카드 ID, 답변 본문(앞 표시 제외) */
interface Branch {
  readonly calls: readonly ToolCall[];
  readonly updatedCardId: string | null;
  readonly reply: string;
}

const SUMMARY_CALL: ToolCall = {
  tool: SUMMARY_TOOL,
  summary: `최근 ${SUMMARY_DAYS}일 섭취 요약과 현재 카드를 조회했습니다`,
};

function editBranch(state: MockState, patientId: string): Branch {
  const card = chatEditableCard(state, patientId);
  if (card === null) {
    return { calls: [SUMMARY_CALL], updatedCardId: null, reply: NO_EDITABLE_CARD };
  }
  // `editByChat`과 같은 규칙: `chat_followup`이 없을 때만 항목이 하나 늘어난다
  const hasFollowup = card.items.some((item) => item.item_id === CHAT_FOLLOWUP_ITEM_ID);
  const count = card.items.length + (hasFollowup ? 0 : 1);
  const draft = { tool: DRAFT_TOOL, summary: `추천 카드를 수정했습니다(항목 ${count}개)` };
  return {
    calls: [SUMMARY_CALL, draft],
    updatedCardId: card.recommendation_id,
    reply: `추천 카드 초안을 수정했습니다(항목 ${count}개). 확정은 화면에서 해 주세요.`,
  };
}

function evidenceBranch(): Branch {
  const sources = MOCK_GUIDELINE_HITS.map((hit) => `${hit.doc_id} ${hit.section}`).join(", ");
  const search = {
    tool: SEARCH_TOOL,
    summary: `가이드라인 근거 ${MOCK_GUIDELINE_HITS.length}건을 찾았습니다`,
  };
  return { calls: [search], updatedCardId: null, reply: `관련 가이드라인 근거: ${sources}.` };
}

function summaryBranch(state: MockState, patientId: string): Branch {
  const level = state.clinical.alerts[patientId]?.level ?? "판정 없음";
  const recorded = intakeTrend(state, patientId, SUMMARY_DAYS).days.filter(
    (day) => day.recorded_meals > 0,
  ).length;
  return {
    calls: [SUMMARY_CALL],
    updatedCardId: null,
    reply: `최근 ${SUMMARY_DAYS}일 경고 수준은 ${level}이고 섭취가 기록된 날은 ${recorded}일입니다.`,
  };
}

/** 질문 문구로 분기를 고른다. 수정·추가가 근거·가이드라인보다 먼저다 */
function branchOf(state: MockState, patientId: string, question: string): Branch {
  if (EDIT_WORDS.some((word) => question.includes(word))) return editBranch(state, patientId);
  if (EVIDENCE_WORDS.some((word) => question.includes(word))) return evidenceBranch();
  return summaryBranch(state, patientId);
}

function toolEvents(call: ToolCall, callId: string): ChatEvent[] {
  return [
    { name: "tool_start", data: { tool: call.tool, call_id: callId } },
    {
      name: "tool_end",
      data: { tool: call.tool, call_id: callId, ok: true, summary: call.summary },
    },
  ];
}

/**
 * 질문 하나의 모의 턴 계획. 도구 `tool_start/end` 쌍 → (수정했으면 초안 `tool_end` 바로 뒤) `card_updated`
 * → 답변 토큰 순서다. 호출 ID는 스레드 기록 길이와 차례로 만든다. `startMockTurn` 뒤의 상태로 부르면
 * 질문이 기록에 들어가 있어 턴끼리 호출 ID가 겹치지 않는다. 상태를 바꾸지 않는다
 */
export function planMockTurn(state: MockState, threadId: string, question: string): MockTurnPlan {
  const { patient_id: patientId } = requireThread(state, threadId);
  const branch = branchOf(state, patientId, question);
  const position = (state.chat.messages[threadId] ?? []).length;
  const tools = branch.calls.flatMap((call, index) =>
    toolEvents(call, `mock_call_${position}_${index}`),
  );
  const cardUpdated: ChatEvent[] =
    branch.updatedCardId === null
      ? []
      : [{ name: "card_updated", data: { recommendation_id: branch.updatedCardId } }];
  const answer = ANSWER_PREFIX + branch.reply;
  const tokens: ChatEvent[] = (answer.match(WORD) ?? []).map((text) => ({
    name: "token",
    data: { text },
  }));
  return { events: [...tools, ...cardUpdated, ...tokens], answer };
}
