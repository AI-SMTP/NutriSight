// 메시지 목록 테스트(대화 스펙 3.5 표시 규칙, D4 평문, '이전 말풍선은 다시 그리지 않는다').
// 실제 `MessageBubble`을 감싸 렌더할 때마다 말풍선 글자를 기록한다. 실제 컴포넌트가 `memo`이면 감싼 것도 `memo`로
// 두고(비교 함수 그대로), 아니면 그대로 둔다. 그래서 `memo`를 빼면 앞 말풍선이 다시 그려져 다시 그리기 테스트가
// 실패한다. 감싼 것도 실제 렌더를 그대로 돌려주므로 표시 규칙 테스트는 실제 말풍선을 본다.
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";

import { assistantMessage, DONE, token, tool, turn, userMessage } from "../../test/chat";
import { A_RECORD, bubble, bubblePairs, expectBefore, toolLine } from "../../test/chatPanel";
import type { LocalTurn, ProgressEvent } from "./chatReducer";
import styles from "./ChatPanel.module.css";
import { MessageList } from "./MessageList";
import {
  applyTurnEvents,
  finishLastTurn,
  sendQuestion,
  startCreatedThread,
  type ChatTurnsState,
} from "./turns";

/** 렌더된 말풍선 글자를 렌더 순서대로 쌓는다 */
const bubbleRenders = vi.hoisted(() => [] as string[]);

vi.mock("./MessageBubble", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./MessageBubble")>();
  const { memo } = await import("react");
  type Props = { content: { text: string } };
  const real = actual.MessageBubble as unknown as
    | ComponentType<Props>
    | {
        $$typeof: symbol;
        type: (props: Props) => ReactNode;
        compare: ((a: Props, b: Props) => boolean) | null;
      };
  const isMemo = typeof real === "object" && real.$$typeof === Symbol.for("react.memo");
  const inner = (isMemo ? real.type : real) as (props: Props) => ReactNode;
  function Counted(props: Props) {
    bubbleRenders.push(props.content.text);
    return inner(props);
  }
  return {
    ...actual,
    MessageBubble: isMemo ? memo(Counted, real.compare ?? undefined) : Counted,
  };
});

const CSS = readFileSync(join(import.meta.dirname, "ChatPanel.module.css"), "utf8");

beforeEach(() => {
  bubbleRenders.length = 0;
});

function renderTurns(localTurns: readonly LocalTurn[], messages = A_RECORD) {
  return render(<MessageList messages={messages} localTurns={localTurns} />);
}

describe("말풍선", () => {
  it("서버 기록의 질문·답변 말풍선 뒤에 로컬 턴의 질문·답변 말풍선을 차례로 그린다", () => {
    renderTurns([turn({ question: "q2", parts: [{ kind: "text", text: "a2" }] })]);

    expect(bubblePairs()).toEqual([
      ["user", "q1"],
      ["assistant", "a1"],
      ["user", "q2"],
      ["assistant", "a2"],
    ]);
  });

  it("로컬 턴의 질문은 앞뒤 공백을 떼고 보인다", () => {
    renderTurns([turn({ question: "  섭취 요약  " })], []);

    // 글자 찾기·toHaveTextContent는 공백을 정규화하므로 textContent를 그대로 비교한다
    expect(bubble("섭취 요약").textContent).toBe("섭취 요약");
  });

  it("답변의 HTML 문자열은 글자 그대로 보이고 요소로 해석하지 않는다", () => {
    const { container } = renderTurns(
      [turn({ parts: [{ kind: "text", text: "<b>굵게</b>" }] })],
      [assistantMessage("<i>기록</i>")],
    );

    expect(screen.getByText("<b>굵게</b>")).toBeInTheDocument();
    expect(screen.getByText("<i>기록</i>")).toBeInTheDocument();
    expect(container.querySelector("b, i")).toBeNull();
  });

  it("답변 줄바꿈을 유지한다(white-space: pre-wrap 클래스)", () => {
    renderTurns([turn({ parts: [{ kind: "text", text: "첫 줄\n둘째 줄" }] })]);

    const text = screen.getByText(/첫 줄/);
    expect(text.textContent).toBe("첫 줄\n둘째 줄");
    expect(text).toHaveClass(styles.bubbleText!);
    expect(CSS).toMatch(/\.bubbleText\s*\{[^}]*white-space:\s*pre-wrap/);
  });

  it("error 턴은 부분 답변 아래에 서버의 고정 문장을 보인다", () => {
    const message = "응답 시간이 초과되었습니다. 다시 질문해 주세요.";
    renderTurns([
      turn({ phase: "error", parts: [{ kind: "text", text: "부분 답변" }], errorMessage: message }),
    ]);

    expectBefore(bubble("부분 답변"), screen.getByText(message));
  });
});

describe("도구 줄", () => {
  it.each([
    ["get_intake_summary", "섭취 요약 조회"],
    ["search_guidelines", "가이드라인 검색"],
    ["draft_prescription", "추천 카드 수정"],
    ["unknown_tool", "unknown_tool"],
  ])("%s는 '%s'로 보인다", (name, label) => {
    renderTurns([turn({ parts: [tool({ tool: name })] })]);

    expect(toolLine(label)).toBeInTheDocument();
  });

  it.each([
    ["running", "실행 중", undefined],
    ["ok", "성공", "요약 3건"],
    ["failed", "실패", "조회 실패"],
  ] as const)("상태 %s는 '%s'와 summary(%s)를 보인다", (status, label, summary) => {
    renderTurns([turn({ parts: [tool({ status, summary })] })]);

    const line = toolLine("섭취 요약 조회");
    expect(line).toHaveAttribute("data-tool-status", status);
    expect(line.textContent).toBe(
      summary === undefined ? `섭취 요약 조회 ${label}` : `섭취 요약 조회 ${label} · ${summary}`,
    );
  });

  it("cardUpdated인 도구 줄에만 '추천 카드를 고쳤습니다'를 함께 보인다", () => {
    renderTurns([
      turn({
        parts: [
          tool({ call_id: "c1", status: "ok" }),
          tool({ call_id: "c2", tool: "draft_prescription", status: "ok", cardUpdated: true }),
        ],
      }),
    ]);

    expect(toolLine("추천 카드 수정")).toHaveTextContent("추천 카드를 고쳤습니다");
    expect(toolLine("섭취 요약 조회")).not.toHaveTextContent("추천 카드를 고쳤습니다");
  });

  it("도구 줄 앞뒤 text 부분은 각각 말풍선이다", () => {
    renderTurns([
      turn({
        parts: [{ kind: "text", text: "앞" }, tool({ status: "ok" }), { kind: "text", text: "뒤" }],
      }),
    ]);

    const line = toolLine("섭취 요약 조회");
    expectBefore(bubble("앞"), line);
    expectBefore(line, bubble("뒤"));
  });
});

const SERVER = [userMessage("s1"), assistantMessage("s2")];

/** 앞 턴(질문·답변 끝남)과 답변 중인 마지막 턴(질문·첫 토큰) */
function twoTurns(): ChatTurnsState {
  let state = sendQuestion(startCreatedThread(), "q1");
  state = applyTurnEvents(state, [token("a1")]).state;
  state = finishLastTurn(state, DONE);
  state = sendQuestion(state, "q2");
  return applyTurnEvents(state, [token("b")]).state;
}

describe("다시 그리기", () => {
  it("처음에는 서버 기록·앞 턴·마지막 턴 말풍선을 한 번씩 그린다", () => {
    render(<MessageList messages={SERVER} localTurns={twoTurns().localTurns} />);

    expect(bubbleRenders).toEqual(["s1", "s2", "q1", "a1", "q2", "b"]);
  });

  // 애니메이션 프레임 단위 묶음 자체는 useChatPanel의 scheduleFrame 테스트가 검증한다. 여기서는 한 번에 반영한
  // 묶음이 말풍선 하나의 렌더 한 번이 되는지만 본다.
  it.each<[string, readonly ProgressEvent[], string]>([
    ["토큰 하나를 반영하면 마지막 말풍선만 다시 그린다", [token("c")], "bc"],
    [
      "한 번에 반영한 토큰 3개는 마지막 말풍선을 한 번 다시 그린다",
      [token("c"), token("d"), token("e")],
      "bcde",
    ],
  ])("%s", (_name, events, last) => {
    const before = twoTurns();
    const { rerender } = render(<MessageList messages={SERVER} localTurns={before.localTurns} />);
    const mark = bubbleRenders.length;

    const after = applyTurnEvents(before, events).state;
    rerender(<MessageList messages={SERVER} localTurns={after.localTurns} />);

    expect(bubbleRenders.slice(mark)).toEqual([last]);
  });
});
