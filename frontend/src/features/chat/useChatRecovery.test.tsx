// 끊김 복구·실행 상태 확인 폴링 훅 테스트(스펙 3.6 '실행 상태 확인', 3.7, D9).
// 조회 함수는 MSW가 아니라 테스트가 주는 가짜 `load(signal)`이다. 기본은 부를 때마다 약속(deferred)을 하나 남기고,
// 응답 시점은 테스트가 정한다. 시간은 가짜 타이머로 진행한다.
import { act, renderHook } from "@testing-library/react";
import { useEffect, useRef } from "react";

import { ApiError } from "../../api/provisional";
import { deferred, type Deferred } from "../../test/deferred";
import {
  RECOVERY_INTERVAL_MS,
  RECOVERY_LIMIT_MS,
  useChatRecovery,
  type ChatRecovery,
  type ChatRecoveryOptions,
  type RecoveryReason,
} from "./useChatRecovery";

interface Snapshot {
  running: boolean;
  label: string;
}

type Callbacks = Required<
  Pick<ChatRecoveryOptions<Snapshot>, "onComplete" | "onRunning" | "onNotFound">
>;
type Load = (signal: AbortSignal) => Promise<Snapshot>;

interface Props extends Callbacks {
  load: Load;
}

interface Call {
  signal: AbortSignal;
  response: Deferred<Snapshot>;
}

/** 훅의 기본 간격과 따로 둔 기대값. 훅 상수를 그대로 쓰면 상수가 틀려도 테스트가 따라 틀린다 */
const INTERVAL_MS = 1_000;
/** 상한 뒤 "다시 확인"만 보는 테스트의 짧은 상한 */
const SHORT_LIMIT_MS = 3 * INTERVAL_MS;

function snapshot(running: boolean, label = "s"): Snapshot {
  return { running, label };
}

function callbacks(): Callbacks {
  return { onComplete: vi.fn(), onRunning: vi.fn(), onNotFound: vi.fn() };
}

/** 부를 때마다 응답 약속을 남기는 가짜 조회 함수 */
function createLoad() {
  const calls: Call[] = [];
  const load = vi.fn<Load>((signal) => {
    const response = deferred<Snapshot>();
    calls.push({ signal, response });
    return response.promise;
  });
  return { calls, load };
}

type Settings = Pick<ChatRecoveryOptions<Snapshot>, "intervalMs" | "limitMs" | "now">;

/** 콜백·조회 함수를 쥔 채로 훅을 띄운다. 콜백·조회 함수는 `rerender`로 바꿀 수 있다 */
function mount(settings: Settings = {}) {
  const cb = callbacks();
  const { calls, load } = createLoad();
  const hook = renderHook((props: Props) => useChatRecovery<Snapshot>({ ...settings, ...props }), {
    initialProps: { ...cb, load },
  });
  return { cb, calls, load, hook };
}

type Mounted = ReturnType<typeof mount>;

function call(calls: Call[], index: number): Call {
  const found = calls[index];
  if (found === undefined) throw new Error(`조회 ${index}번이 없습니다`);
  return found;
}

async function respond(target: Call, value: Snapshot) {
  await act(async () => target.response.resolve(value));
}

async function fail(target: Call, error: unknown) {
  await act(async () => target.response.reject(error));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function recovery(m: Mounted): ChatRecovery {
  return m.hook.result.current;
}

/** 첫 조회를 붙잡아 둔 채 상한까지 진행해 `timed_out`으로 만든다 */
async function reachTimedOut(m: Mounted, reason: RecoveryReason, limitMs: number) {
  act(() => recovery(m).start(reason));
  await advance(limitMs);
  expect(recovery(m).status).toBe("timed_out");
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useChatRecovery 상수", () => {
  it("상한은 150,000ms, 간격은 1,000ms다", () => {
    expect(RECOVERY_LIMIT_MS).toBe(150_000);
    expect(RECOVERY_INTERVAL_MS).toBe(1_000);
  });
});

describe("useChatRecovery 폴링", () => {
  it("시작 전 상태는 idle이고 조회하지 않는다", () => {
    const m = mount();
    expect(recovery(m).status).toBe("idle");
    expect(m.load).not.toHaveBeenCalled();
  });

  it("첫 조회가 running = false면 곧바로 onComplete(응답, reason)를 부르고 더 조회하지 않는다", async () => {
    const m = mount();
    act(() => recovery(m).start("dropped"));
    expect(m.load).toHaveBeenCalledTimes(1);
    expect(recovery(m).status).toBe("polling");

    const done = snapshot(false, "done");
    await respond(call(m.calls, 0), done);
    expect(m.cb.onComplete).toHaveBeenCalledTimes(1);
    expect(m.cb.onComplete).toHaveBeenCalledWith(done, "dropped");
    expect(m.cb.onRunning).not.toHaveBeenCalled();
    expect(recovery(m).status).toBe("idle");

    await advance(RECOVERY_LIMIT_MS * 2);
    expect(m.load).toHaveBeenCalledTimes(1);
  });

  it("running = true 두 번 뒤 false: 1,000ms 간격으로 다시 읽고 응답마다 onRunning, 세 번째로 onComplete", async () => {
    const m = mount();
    act(() => recovery(m).start("running_on_open"));

    for (const [index, label] of ["r1", "r2"].entries()) {
      const running = snapshot(true, label);
      await respond(call(m.calls, index), running);
      expect(m.cb.onRunning).toHaveBeenLastCalledWith(running);
      expect(recovery(m).status).toBe("polling");
      await advance(INTERVAL_MS - 1);
      expect(m.load).toHaveBeenCalledTimes(index + 1);
      await advance(1);
      expect(m.load).toHaveBeenCalledTimes(index + 2);
    }

    const done = snapshot(false, "done");
    await respond(call(m.calls, 2), done);
    expect(m.cb.onRunning).toHaveBeenCalledTimes(2);
    expect(m.cb.onComplete).toHaveBeenCalledTimes(1);
    expect(m.cb.onComplete).toHaveBeenCalledWith(done, "running_on_open");
    expect(recovery(m).status).toBe("idle");
  });

  it.each([
    ["500", new ApiError("server", 500), false],
    ["네트워크", new ApiError("network"), false],
    ["ApiError가 아닌 실패", new TypeError("boom"), false],
    ["동기 throw", new ApiError("network"), true],
  ])(
    "조회 실패(%s)는 retrying으로 같은 간격에 다시 읽고, 다음 running = true면 폴링을 잇는다",
    async (_label, error, sync) => {
      const m = mount();
      if (sync) {
        m.load.mockImplementationOnce(() => {
          throw error;
        });
      }
      act(() => recovery(m).start("dropped"));
      if (sync) await act(async () => {});
      else await fail(call(m.calls, 0), error);
      expect(recovery(m).status).toBe("retrying");
      expect(m.cb.onComplete).not.toHaveBeenCalled();
      expect(m.cb.onNotFound).not.toHaveBeenCalled();

      await advance(INTERVAL_MS - 1);
      expect(m.load).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(m.load).toHaveBeenCalledTimes(2);
      // 다시 읽는 중에도 마지막 결과가 실패이므로 retrying이다
      expect(recovery(m).status).toBe("retrying");

      const running = snapshot(true, "r");
      // 동기 throw는 약속을 남기지 않으므로 두 번째 조회가 calls의 첫 항목이다
      await respond(call(m.calls, m.calls.length - 1), running);
      expect(m.cb.onRunning).toHaveBeenCalledWith(running);
      expect(recovery(m).status).toBe("polling");
      await advance(INTERVAL_MS);
      expect(m.load).toHaveBeenCalledTimes(3);
    },
  );

  it("조회 실패 뒤 running = false면 onComplete를 부른다", async () => {
    const m = mount();
    act(() => recovery(m).start("after_error"));
    await fail(call(m.calls, 0), new ApiError("server", 500));
    await advance(INTERVAL_MS);
    const done = snapshot(false, "done");
    await respond(call(m.calls, 1), done);
    expect(m.cb.onComplete).toHaveBeenCalledWith(done, "after_error");
    expect(recovery(m).status).toBe("idle");
  });

  it("404(ApiError not_found)면 폴링을 멈추고 onNotFound를 한 번 부르며 더 조회하지 않는다", async () => {
    const m = mount();
    act(() => recovery(m).start("running_on_open"));
    await respond(call(m.calls, 0), snapshot(true));
    await advance(INTERVAL_MS);
    await fail(call(m.calls, 1), new ApiError("not_found", 404));

    expect(m.cb.onNotFound).toHaveBeenCalledTimes(1);
    expect(m.cb.onComplete).not.toHaveBeenCalled();
    expect(recovery(m).status).toBe("idle");
    await advance(RECOVERY_LIMIT_MS * 2);
    expect(m.load).toHaveBeenCalledTimes(2);
    expect(m.cb.onNotFound).toHaveBeenCalledTimes(1);
  });
});

describe("useChatRecovery 상한", () => {
  it.each(["running = true", "조회 실패"])(
    "150,000ms가 지나도 %s이면 timed_out으로 멈추고, 그 뒤 조회하지 않는다",
    async (mode) => {
      const m = mount();
      if (mode === "조회 실패") m.load.mockRejectedValue(new ApiError("network"));
      else m.load.mockResolvedValue(snapshot(true));
      act(() => recovery(m).start("after_conflict"));
      await advance(RECOVERY_LIMIT_MS);

      expect(recovery(m).status).toBe("timed_out");
      // 0ms부터 1,000ms마다 읽으므로 상한 전까지 0·1,000·…·149,000ms의 150번이다
      expect(m.load).toHaveBeenCalledTimes(150);
      expect(m.cb.onComplete).not.toHaveBeenCalled();

      await advance(RECOVERY_LIMIT_MS);
      expect(m.load).toHaveBeenCalledTimes(150);
      expect(recovery(m).status).toBe("timed_out");
    },
  );

  // 늦게 깨어난 타이머(예: 백그라운드 탭)로 상한을 넘긴 뒤 응답이 오는 경우. 상한 타이머가 아니라 now로 판정한다.
  // 이때 onRunning은 부르지 않는다: 호출자는 곧바로 timed_out 문구를 보이므로 "답하는 중" 전환은 의미가 없다.
  it("상한 시각을 넘긴 뒤 running = true를 받으면 onRunning 없이 timed_out이고 다음 조회가 없다", async () => {
    let clock = 0;
    const m = mount({ now: () => clock });
    act(() => recovery(m).start("dropped"));
    clock = RECOVERY_LIMIT_MS;
    await respond(call(m.calls, 0), snapshot(true));

    expect(recovery(m).status).toBe("timed_out");
    expect(m.cb.onRunning).not.toHaveBeenCalled();
    await advance(INTERVAL_MS * 5);
    expect(m.load).toHaveBeenCalledTimes(1);
  });

  it("다음 조회 타이머가 상한 시각을 넘겨 깨어나면 요청을 보내지 않고 timed_out이다", async () => {
    let clock = 0;
    const m = mount({ now: () => clock });
    act(() => recovery(m).start("dropped"));
    await respond(call(m.calls, 0), snapshot(true));
    expect(m.cb.onRunning).toHaveBeenCalledTimes(1);

    clock = RECOVERY_LIMIT_MS;
    await advance(INTERVAL_MS);
    expect(m.load).toHaveBeenCalledTimes(1);
    expect(recovery(m).status).toBe("timed_out");
  });

  it.each([
    ["늦은 running = false", (target: Call) => respond(target, snapshot(false, "late"))],
    ["취소로 생긴 AbortError", (target: Call) => fail(target, new DOMException("x", "AbortError"))],
  ])(
    "응답 대기 중 상한: 150,000ms에 그 조회의 signal을 취소하고 timed_out, 뒤이은 %s는 버린다",
    async (_label, settle) => {
      const m = mount();
      act(() => recovery(m).start("dropped"));
      const hanging = call(m.calls, 0);

      await advance(RECOVERY_LIMIT_MS - 1);
      expect(hanging.signal.aborted).toBe(false);
      expect(recovery(m).status).toBe("polling");
      await advance(1);
      expect(hanging.signal.aborted).toBe(true);
      expect(recovery(m).status).toBe("timed_out");

      await settle(hanging);
      await advance(INTERVAL_MS * 3);
      expect(m.cb.onComplete).not.toHaveBeenCalled();
      expect(m.cb.onRunning).not.toHaveBeenCalled();
      expect(m.cb.onNotFound).not.toHaveBeenCalled();
      expect(recovery(m).status).toBe("timed_out");
      expect(m.load).toHaveBeenCalledTimes(1);
    },
  );
});

describe("useChatRecovery 다시 확인", () => {
  it.each([
    ["running = true 뒤 false", [true, false]],
    ["곧바로 false", [false]],
  ])(
    "상한 뒤 retry()는 마지막 reason으로 처음부터 다시 시작한다(첫 응답이 %s)",
    async (_label, answers) => {
      const m = mount({ limitMs: SHORT_LIMIT_MS });
      await reachTimedOut(m, "after_conflict", SHORT_LIMIT_MS);

      act(() => recovery(m).retry());
      expect(m.load).toHaveBeenCalledTimes(2);
      expect(recovery(m).status).toBe("polling");
      for (const [index, running] of answers.entries()) {
        if (index > 0) await advance(INTERVAL_MS);
        await respond(call(m.calls, index + 1), snapshot(running, `a${index}`));
      }
      expect(m.cb.onRunning).toHaveBeenCalledTimes(answers.length - 1);
      expect(m.cb.onComplete).toHaveBeenCalledTimes(1);
      expect(m.cb.onComplete).toHaveBeenCalledWith(
        snapshot(false, `a${answers.length - 1}`),
        "after_conflict",
      );
      expect(recovery(m).status).toBe("idle");
    },
  );

  it("retry()가 새로 건 상한은 retry 시점부터 150,000ms다", async () => {
    const m = mount();
    await reachTimedOut(m, "dropped", RECOVERY_LIMIT_MS);
    await advance(10_000);

    act(() => recovery(m).retry());
    await respond(call(m.calls, 1), snapshot(true));
    await advance(RECOVERY_LIMIT_MS - 1_000 - 1);
    expect(recovery(m).status).toBe("polling");
    await advance(1_000 + 1);
    expect(recovery(m).status).toBe("timed_out");
  });

  it("시작 전 retry()는 아무것도 하지 않는다", () => {
    const m = mount();
    act(() => recovery(m).retry());
    expect(m.load).not.toHaveBeenCalled();
    expect(recovery(m).status).toBe("idle");
  });

  it.each([
    [
      "stop()",
      async (m: Mounted) => {
        act(() => recovery(m).stop());
      },
    ],
    [
      "404",
      async (m: Mounted) => {
        await fail(call(m.calls, 0), new ApiError("not_found", 404));
      },
    ],
  ])("%s 뒤 retry()는 아무것도 하지 않는다", async (_label, end) => {
    const m = mount();
    act(() => recovery(m).start("dropped"));
    await end(m);
    act(() => recovery(m).retry());
    expect(m.load).toHaveBeenCalledTimes(1);
    expect(recovery(m).status).toBe("idle");
  });
});

describe("useChatRecovery 중단과 늦은 응답", () => {
  it("다시 start()하면 이전 회차의 조회를 취소하고 그 늦은 응답을 버린다", async () => {
    const m = mount();
    act(() => recovery(m).start("dropped"));
    const old = call(m.calls, 0);
    act(() => recovery(m).start("after_conflict"));
    expect(old.signal.aborted).toBe(true);
    expect(m.load).toHaveBeenCalledTimes(2);

    await respond(old, snapshot(false, "old"));
    expect(m.cb.onComplete).not.toHaveBeenCalled();
    expect(recovery(m).status).toBe("polling");

    const done = snapshot(false, "new");
    await respond(call(m.calls, 1), done);
    expect(m.cb.onComplete).toHaveBeenCalledTimes(1);
    expect(m.cb.onComplete).toHaveBeenCalledWith(done, "after_conflict");
  });

  it.each([
    ["stop()", "조회 중"],
    ["stop()", "다음 조회 대기 중"],
    ["언마운트", "조회 중"],
    ["언마운트", "다음 조회 대기 중"],
  ])("%s(%s) 뒤에는 조회·콜백이 없고 진행 중 조회는 취소된다", async (end, phase) => {
    const m = mount();
    act(() => recovery(m).start("dropped"));
    if (phase === "다음 조회 대기 중") await respond(call(m.calls, 0), snapshot(true));
    const runningCalls = vi.mocked(m.cb.onRunning).mock.calls.length;
    const inFlight = call(m.calls, 0);

    if (end === "stop()") act(() => recovery(m).stop());
    else m.hook.unmount();

    if (phase === "조회 중") {
      expect(inFlight.signal.aborted).toBe(true);
      await respond(inFlight, snapshot(false, "late"));
    }
    await advance(RECOVERY_LIMIT_MS * 2);
    expect(m.load).toHaveBeenCalledTimes(1);
    expect(m.cb.onRunning).toHaveBeenCalledTimes(runningCalls);
    expect(m.cb.onComplete).not.toHaveBeenCalled();
    if (end === "stop()") expect(recovery(m).status).toBe("idle");
  });

  it("onRunning 안에서 stop()하면 이미 예약한 다음 조회도 보내지 않는다", async () => {
    const m = mount();
    m.hook.rerender({ ...m.cb, load: m.load, onRunning: () => recovery(m).stop() });
    act(() => recovery(m).start("dropped"));
    await respond(call(m.calls, 0), snapshot(true));
    expect(recovery(m).status).toBe("idle");
    await advance(INTERVAL_MS * 3);
    expect(m.load).toHaveBeenCalledTimes(1);
  });

  it("onRunning 안에서 start()하면 새 회차만 남고 이전 회차의 예약 조회는 나가지 않는다", async () => {
    const m = mount();
    let restarted = false;
    const onRunning = () => {
      if (restarted) return;
      restarted = true;
      recovery(m).start("after_error");
    };
    m.hook.rerender({ ...m.cb, load: m.load, onRunning });
    act(() => recovery(m).start("dropped"));
    await respond(call(m.calls, 0), snapshot(true));
    expect(m.load).toHaveBeenCalledTimes(2);
    await advance(INTERVAL_MS * 3);
    expect(m.load).toHaveBeenCalledTimes(2);

    await respond(call(m.calls, 1), snapshot(false, "done"));
    expect(m.cb.onComplete).toHaveBeenCalledWith(snapshot(false, "done"), "after_error");
  });
});

describe("useChatRecovery 렌더와 인자", () => {
  it("콜백이 렌더마다 바뀌어도 폴링을 다시 시작하지 않고 마지막 콜백을 부른다", async () => {
    const m = mount();
    act(() => recovery(m).start("dropped"));
    await respond(call(m.calls, 0), snapshot(true));

    const next = callbacks();
    m.hook.rerender({ ...next, load: m.load });
    expect(m.load).toHaveBeenCalledTimes(1);

    await advance(INTERVAL_MS);
    expect(m.load).toHaveBeenCalledTimes(2);
    await respond(call(m.calls, 1), snapshot(false, "done"));
    expect(m.cb.onComplete).not.toHaveBeenCalled();
    expect(next.onComplete).toHaveBeenCalledWith(snapshot(false, "done"), "dropped");
  });

  it("load는 회차를 시작할 때 고정되고, retry()·start()는 그때의 마지막 load를 쓴다", async () => {
    const m = mount();
    act(() => recovery(m).start("dropped"));
    await respond(call(m.calls, 0), snapshot(true));

    const replaced = createLoad();
    m.hook.rerender({ ...m.cb, load: replaced.load });
    await advance(INTERVAL_MS);
    expect(m.load).toHaveBeenCalledTimes(2);
    expect(replaced.load).not.toHaveBeenCalled();

    act(() => recovery(m).retry());
    expect(replaced.load).toHaveBeenCalledTimes(1);
    expect(m.load).toHaveBeenCalledTimes(2);
  });

  it("start·retry·stop은 렌더가 바뀌어도 같은 함수다", () => {
    const m = mount();
    const before = recovery(m);
    m.hook.rerender({ ...callbacks(), load: m.load });
    const after = recovery(m);
    expect(after.start).toBe(before.start);
    expect(after.retry).toBe(before.retry);
    expect(after.stop).toBe(before.stop);
  });
});

describe("useChatRecovery StrictMode", () => {
  /** 마운트 이펙트에서 한 번만 시작하는 호출자(Story 7의 "열 때 running" 경로와 같은 모양) */
  function mountStartingOnMount(settings: Settings = {}) {
    const cb = callbacks();
    const { calls, load } = createLoad();
    const hook = renderHook(
      () => {
        const result = useChatRecovery<Snapshot>({ ...settings, ...cb, load });
        const started = useRef(false);
        const { start } = result;
        useEffect(() => {
          if (started.current) return;
          started.current = true;
          start("running_on_open");
        }, [start]);
        return result;
      },
      // `wrapper`로 감싼 <StrictMode>는 이 환경에서 이펙트를 두 번 실행하지 않는다. 루트 StrictMode 옵션을 쓴다.
      { reactStrictMode: true },
    );
    const live = () => calls.filter((c) => !c.signal.aborted);
    return { cb, calls, load, hook, live };
  }

  it("이펙트 정리·재실행 뒤에도 같은 reason으로 폴링을 잇고 onComplete에 닿는다", async () => {
    const m = mountStartingOnMount();
    // 첫 마운트의 조회는 정리 때 취소되고, 재실행이 같은 reason으로 다시 시작한다
    expect(m.calls).toHaveLength(2);
    expect(call(m.calls, 0).signal.aborted).toBe(true);
    expect(m.live()).toHaveLength(1);
    expect(m.hook.result.current.status).toBe("polling");

    const [first] = m.live();
    if (first === undefined) throw new Error("살아 있는 조회가 없습니다");
    await respond(first, snapshot(true));
    await advance(INTERVAL_MS);
    const second = m.live().at(-1);
    if (second === undefined || second === first) throw new Error("다음 조회가 없습니다");
    await respond(second, snapshot(false, "done"));

    expect(m.cb.onComplete).toHaveBeenCalledTimes(1);
    expect(m.cb.onComplete).toHaveBeenCalledWith(snapshot(false, "done"), "running_on_open");
    expect(m.hook.result.current.status).toBe("idle");
  });

  it("이펙트 정리·재실행 뒤에도 상한이 걸려 timed_out에 닿는다", async () => {
    const m = mountStartingOnMount({ limitMs: SHORT_LIMIT_MS });
    await advance(SHORT_LIMIT_MS);
    expect(m.hook.result.current.status).toBe("timed_out");
    expect(m.live()).toHaveLength(0);
  });
});
