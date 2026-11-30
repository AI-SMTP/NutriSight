// 질문 입력칸 테스트(대화 스펙 3.6 '입력'·'막기'). 키 동작·글자 수·막힘 이유는 입력칸 컴포넌트를 직접 그리고,
// 공백·상한에 따른 보내기 막힘은 대화 패널(모의 API, 빈 대화)에서 실제 보내기 판정으로 확인한다.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useState } from "react";

import { questionInput, renderPanelScreen, sendButton } from "../../test/chatPanel";
import { Composer } from "./Composer";
import { CHAT_BLOCK, CHAT_INPUT, QUESTION_MAX_CHARS } from "./messages";

interface HarnessProps {
  readonly initial?: string;
  readonly canSend?: boolean;
  readonly blockNotice?: string | null;
  readonly onSend: () => void;
}

/** 입력칸 값을 상태로 두고 Composer를 그린다 */
function Harness({ initial = "", canSend = true, blockNotice = null, onSend }: HarnessProps) {
  const [value, setValue] = useState(initial);
  return (
    <Composer
      value={value}
      onChange={setValue}
      onSend={onSend}
      canSend={canSend}
      blockNotice={blockNotice}
    />
  );
}

describe("Composer 키·버튼", () => {
  const pressEnter = (user: UserEvent) => user.type(questionInput(), "{Enter}");
  const clickSend = (user: UserEvent) => user.click(sendButton());

  it.each([
    ["Enter는 보낸다(줄바꿈을 넣지 않는다)", true, pressEnter, 1],
    ["보내기 버튼을 누르면 보낸다", true, clickSend, 1],
    ["막혀 있으면 Enter로 보내지 않는다(줄바꿈도 넣지 않는다)", false, pressEnter, 0],
    ["막혀 있으면 버튼으로 보내지 않는다", false, clickSend, 0],
  ])("%s", async (_name, canSend, act, sends) => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<Harness initial="질문" canSend={canSend} onSend={onSend} />);

    await act(user);

    expect(onSend).toHaveBeenCalledTimes(sends);
    expect(questionInput()).toHaveValue("질문");
    expect(sendButton()).toHaveProperty("disabled", !canSend);
  });

  it("Shift+Enter는 줄바꿈이고 보내지 않는다", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);

    await user.type(questionInput(), "첫 줄{Shift>}{Enter}{/Shift}둘째 줄");

    expect(onSend).not.toHaveBeenCalled();
    expect(questionInput()).toHaveValue("첫 줄\n둘째 줄");
  });

  it("한글 조합 중(isComposing·keyCode 229)의 Enter는 보내지 않는다", () => {
    const onSend = vi.fn();
    render(<Harness initial="안녕" onSend={onSend} />);

    fireEvent.keyDown(questionInput(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(questionInput(), { key: "Enter", keyCode: 229 });

    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("Composer 안내", () => {
  it.each([
    [QUESTION_MAX_CHARS, null],
    [QUESTION_MAX_CHARS + 1, "2,001 / 2,000자"],
  ])("%i자면 글자 수 '%s'", (length, count) => {
    render(<Harness initial={"가".repeat(length)} onSend={vi.fn()} />);

    if (count === null) {
      expect(screen.queryByText(/\/ 2,000자$/)).not.toBeInTheDocument();
      expect(screen.queryByText(CHAT_INPUT.tooLong)).not.toBeInTheDocument();
    } else {
      expect(screen.getByText(count)).toBeInTheDocument();
      expect(screen.getByText(CHAT_INPUT.tooLong)).toBeInTheDocument();
    }
  });

  it("막힘 이유를 보인다", () => {
    render(
      <Harness initial="질문" canSend={false} blockNotice={CHAT_BLOCK.busy} onSend={vi.fn()} />,
    );

    expect(screen.getByText("이전 질문에 답하는 중입니다")).toBeInTheDocument();
  });
});

describe("대화 패널의 보내기 판정", () => {
  it.each([
    ["공백만", "   \n  "],
    ["2,001자", "가".repeat(QUESTION_MAX_CHARS + 1)],
  ])("%s 입력하면 보내기가 막힌다", async (_name, value) => {
    renderPanelScreen();
    // 빈 대화가 열리면 유효한 질문으로 보내기가 열린다
    fireEvent.change(questionInput(), { target: { value: "질문" } });
    await waitFor(() => expect(sendButton()).toBeEnabled());

    fireEvent.change(questionInput(), { target: { value } });

    expect(sendButton()).toBeDisabled();
  });
});
