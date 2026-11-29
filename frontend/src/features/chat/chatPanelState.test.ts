// 대화 패널 화면 상태의 보내기 판정(대화 스펙 3.6 '막기', 스펙 해석 메모 15). 훅 테스트는 실행 중 스냅샷을 열면
// 같은 커밋에서 복구가 시작돼 `recovery === "idle"`인 틈을 볼 수 없으므로, 그 틈의 판정을 여기서 직접 본다.
import { threadMessages, userMessage } from "../../test/chat";
import { applyOpen, changeSelection, initialPanelState, isSendable } from "./chatPanelState";

function openedWith(running: boolean) {
  const selected = changeSelection(initialPanelState("NS10"), {
    kind: "thread",
    threadId: "thr_a",
    firstQuestion: false,
  });
  return applyOpen(selected, {
    view: "ready",
    dataSeq: 1,
    data: threadMessages([userMessage("q")], running, "thr_a", "NS10"),
  });
}

describe("isSendable", () => {
  it("열어 반영한 서버 스냅샷이 running = true면 복구가 아직 시작 전(idle)이어도 막는다", () => {
    expect(isSendable(openedWith(true), true, "idle")).toBe(false);
  });

  it("running = false면 연다", () => {
    expect(isSendable(openedWith(false), true, "idle")).toBe(true);
  });
});
