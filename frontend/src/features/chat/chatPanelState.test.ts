// 대화 패널 화면 상태의 보내기 판정(대화 스펙 3.6 '막기', 스펙 해석 메모 15). 훅 테스트는 실행 중 스냅샷을 열면
// 같은 커밋에서 복구가 시작돼 `recovery === "idle"`인 틈을 볼 수 없으므로, 그 틈의 판정을 여기서 직접 본다.
import { threadMessages, userMessage } from "../../test/chat";
import type { ResourceView } from "../shared/useResource";
import {
  applyOpen,
  blockKind,
  changeSelection,
  initialPanelState,
  isSendable,
  messagesViewOf,
  type Selection,
} from "./chatPanelState";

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

describe("blockKind", () => {
  it("복구 상한 뒤(timed_out)에는 막기 안내가 없다(상한 안내는 화면이 recoveryStatus로 보인다)", () => {
    expect(blockKind(openedWith(true), "timed_out")).toBeNull();
  });

  it("서버 스냅샷이 running = true면 busy다", () => {
    expect(blockKind(openedWith(true), "idle")).toBe("busy");
  });
});

describe("messagesViewOf", () => {
  const THREAD: Selection = { kind: "thread", threadId: "thr_a", firstQuestion: false };

  function selected(selection: Selection) {
    const initial = initialPanelState("NS10");
    return selection.kind === "none" ? initial : changeSelection(initial, selection);
  }

  it.each<[string, Selection, ResourceView, string]>([
    ["고른 스레드가 없으면(목록 읽기 전) 숨김", { kind: "none" }, "loading", "hidden"],
    ["메시지 404는 숨김(안내는 패널 notice가 맡는다)", THREAD, "not_found", "hidden"],
    ["메시지 조회 중이면 loading", THREAD, "loading", "loading"],
    ["메시지 연결 실패면 unreachable", THREAD, "unreachable", "unreachable"],
    ["빈 대화는 ready", { kind: "empty" }, "loading", "ready"],
  ])("%s", (_name, selection, view, expected) => {
    expect(messagesViewOf(selected(selection), { view })).toBe(expected);
  });

  it("열기 반영 뒤에는 자원 상태와 관계없이 ready", () => {
    expect(messagesViewOf(openedWith(false), { view: "unreachable" })).toBe("ready");
  });
});
