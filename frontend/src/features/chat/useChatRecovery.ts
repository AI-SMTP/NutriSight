/**
 * 끊김 복구·실행 상태 확인 폴링 훅(스펙 3.6 '실행 상태 확인', 3.7, D9). 메시지를 다시 읽어 `running` 동안
 * 일정 간격으로 폴링하고, `running = false` 응답을 받으면 끝낸다.
 *
 * - 시작(`start`·`retry`)마다 회차 번호를 올리고, 시작 시각 + `limitMs`에 상한 타이머를 건다. 상한은 응답을
 *   기다리는 중에도 적용된다: 상한 타이머가 진행 중 조회를 취소하고 상태를 `timed_out`으로 바꾼다(3.7 절차 3).
 *   늦게 깨어난 타이머(백그라운드 탭 등)에 대비해, 다음 조회를 예약할 때와 보내기 직전에도 `now()`로 상한을 본다.
 * - 조회마다 `AbortController`를 따로 둔다. 응답·실패를 처리하기 전에 회차 번호와 취소 여부를 확인해,
 *   이전 회차·상한 뒤·`stop()` 뒤·언마운트 뒤의 늦은 결과(취소로 생긴 `AbortError` 포함)는 버린다.
 * - 조회 실패(500·네트워크 등)는 같은 간격으로 다시 시도하고 같은 상한을 쓴다. 404(`not_found`)면 폴링을
 *   멈추고 `onNotFound`를 한 번 부른다(3.7 절차 4).
 * - `load`는 회차를 시작할 때(`start`, 그리고 `start`를 거치는 `retry`) 그때의 마지막 값으로 고정한다. 회차 도중
 *   `load`가 바뀌어도(스레드 전환 등) 그 회차는 시작한 대상만 읽는다. 대상을 바꾸려면 호출자가 다시 `start`한다.
 *   콜백(`onComplete`·`onRunning`·`onNotFound`)과 `intervalMs`·`limitMs`·`now`는 늘 마지막 렌더의 값을 읽으므로
 *   렌더마다 바뀌어도 폴링을 다시 시작하지 않는다.
 * - 이펙트 정리(StrictMode의 이펙트 재실행, `<Activity>` 숨김)가 진행 중 회차를 끊으면 그 `reason`을 기억해 두고,
 *   이펙트가 다시 실행될 때 같은 `reason`으로 처음부터 다시 시작한다(상한도 새로 센다). 진짜 언마운트는 다시
 *   실행되지 않으므로 그대로 멈춘다.
 *
 * 상태 값:
 * - `idle`: 폴링하지 않음. 시작 전, `onComplete`·`onNotFound` 뒤, `stop()` 뒤.
 * - `polling`: 확인 중(첫 응답 전 포함). 이번 회차의 첫 조회를 기다리거나, 마지막 응답이 `running = true`라 다음
 *   조회를 기다리거나 읽는 중이다. 문구는 `reason`이 고른다(3.7 절차 1: `dropped`는 "연결이 끊겨 기록을 다시 읽는
 *   중입니다", 그 밖은 "이전 질문에 답하는 중입니다"). 실행 상태 확인(`after_error`·`after_conflict`)의 첫 응답 전에는
 *   보내기만 막고, "이전 질문에 답하는 중입니다"로의 전환은 `onRunning`으로 한다(3.6 막기 표).
 * - `retrying`: 마지막 조회가 실패(404 제외)해 다음 조회를 기다리거나 읽는 중. 다시 읽는 중에도 다음 결과가
 *   오기 전까지는 `retrying`이다. 호출자는 3.7의 조회 실패 문구를 보인다.
 * - `timed_out`: 상한에 닿아 멈춤. 호출자는 "응답 상태를 확인하지 못했습니다 · 다시 확인"을 보이고 `retry()`를 단다.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

import { toApiError } from "../../api/provisional";
import { useLatestCallback } from "../shared/useLatestCallback";

/** 복구 폴링 상한. 서버 턴 시간 제한 120초 + 여유(스펙 6절 5) */
export const RECOVERY_LIMIT_MS = 150_000;
/** 복구 폴링 간격(D9) */
export const RECOVERY_INTERVAL_MS = 1_000;

/**
 * 복구를 시작한 까닭. 호출자가 문구와 완료 처리를 고르는 데 쓴다.
 * - `dropped`: 스트림이 종료 이벤트 없이 끝남·응답 전 네트워크 오류·5xx(3.7 복구)
 * - `running_on_open`: 스레드를 열었는데 `running = true`(3.7 복구)
 * - `after_conflict`: `409 thread_busy` 뒤 실행 상태 확인(3.6 409 모드)
 * - `after_error`: `error` 턴 뒤 실행 상태 확인(3.6 기준 수 모드)
 */
export type RecoveryReason = "dropped" | "running_on_open" | "after_conflict" | "after_error";

export type RecoveryStatus = "idle" | "polling" | "retrying" | "timed_out";

/** 폴링이 읽는 응답의 최소 모양(`ThreadMessages`) */
export interface RunningSnapshot {
  running: boolean;
}

export interface ChatRecoveryOptions<T extends RunningSnapshot> {
  /** 조회 함수(예: `getThreadMessages(id, { signal })`). 회차를 시작할 때 고정되고, 조회마다 새 신호를 받는다 */
  load: (signal: AbortSignal) => Promise<T>;
  /** `running = false` 응답을 받음. 이번 회차의 `reason`을 함께 넘긴다 */
  onComplete: (response: T, reason: RecoveryReason) => void;
  /**
   * 다음 조회를 예약한 `running = true` 응답마다 불린다(상태 영역 문구 전환용). 상한을 넘겨 도착한 응답은
   * 곧바로 `timed_out`이 되므로 부르지 않는다
   */
  onRunning?: (response: T) => void;
  /** 조회가 404로 실패함 */
  onNotFound: () => void;
  intervalMs?: number;
  limitMs?: number;
  /** 현재 시각(ms). 늦게 깨어난 타이머로 상한을 넘겨 다시 읽지 않도록 확인한다 */
  now?: () => number;
}

export interface ChatRecovery {
  status: RecoveryStatus;
  /** 처음부터 시작한다. 진행 중 회차가 있으면 취소한다. 늘 같은 함수다 */
  start: (reason: RecoveryReason) => void;
  /**
   * "다시 확인": 마지막 `reason`으로 처음부터 다시 시작한다. 시작한 적이 없거나 `stop()`·404 뒤면 아무것도
   * 하지 않는다
   */
  retry: () => void;
  /** 폴링을 멈추고 진행 중 조회를 취소한다. 그 뒤 콜백은 불리지 않는다 */
  stop: () => void;
}

/** 회차 하나. 훅이 ref로 소유하는 내부 상태라 `pollTimer`·`controller`는 제자리에서 바꾼다 */
interface Round<T extends RunningSnapshot> {
  readonly id: number;
  readonly reason: RecoveryReason;
  readonly load: (signal: AbortSignal) => Promise<T>;
  readonly deadline: number;
  readonly limitTimer: ReturnType<typeof setTimeout>;
  pollTimer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
}

interface Timing {
  intervalMs: number;
  limitMs: number;
  now: () => number;
}

/** 회차 처리 함수들이 함께 쓰는 ref와 고정 콜백 */
interface Context<T extends RunningSnapshot> {
  round: RefObject<Round<T> | null>;
  /** `retry()`가 쓸 마지막 `reason`. `stop()`·404 뒤에는 비운다 */
  lastReason: RefObject<RecoveryReason | null>;
  timing: RefObject<Timing>;
  setStatus: (status: RecoveryStatus) => void;
  onComplete: (response: T, reason: RecoveryReason) => void;
  onRunning: (response: T) => void;
  onNotFound: () => void;
}

/** 회차의 타이머를 모두 풀고 진행 중 조회를 취소한다 */
function cancelRound<T extends RunningSnapshot>(round: Round<T> | null): void {
  if (round === null) return;
  clearTimeout(round.limitTimer);
  if (round.pollTimer !== null) clearTimeout(round.pollTimer);
  round.controller?.abort();
}

/** 회차 번호로 지금 회차인지 본다 */
function isCurrent<T extends RunningSnapshot>(ctx: Context<T>, round: Round<T>): boolean {
  return ctx.round.current?.id === round.id;
}

function endRound<T extends RunningSnapshot>(ctx: Context<T>, next: RecoveryStatus): void {
  cancelRound(ctx.round.current);
  ctx.round.current = null;
  ctx.setStatus(next);
}

/** 상한 시각을 넘겼으면 `timed_out`으로 끝내고 참을 돌려준다 */
function expireIfPastDeadline<T extends RunningSnapshot>(
  ctx: Context<T>,
  round: Round<T>,
): boolean {
  if (ctx.timing.current.now() < round.deadline) return false;
  endRound(ctx, "timed_out");
  return true;
}

/** 다음 조회를 간격 뒤로 예약한다. 상한을 넘겼으면 예약하지 않고 거짓을 돌려준다 */
function scheduleNext<T extends RunningSnapshot>(
  ctx: Context<T>,
  round: Round<T>,
  next: RecoveryStatus,
): boolean {
  if (expireIfPastDeadline(ctx, round)) return false;
  round.controller = null;
  round.pollTimer = setTimeout(() => fetchOnce(ctx, round), ctx.timing.current.intervalMs);
  ctx.setStatus(next);
  return true;
}

function handleResponse<T extends RunningSnapshot>(
  ctx: Context<T>,
  round: Round<T>,
  response: T,
): void {
  if (!response.running) {
    endRound(ctx, "idle");
    ctx.onComplete(response, round.reason);
    return;
  }
  // 예약을 먼저 한다. `onRunning`이 던져도 폴링은 이어지고, 그 안의 `stop()`·`start()`는 이 예약을 취소한다.
  if (scheduleNext(ctx, round, "polling")) ctx.onRunning(response);
}

function handleFailure<T extends RunningSnapshot>(
  ctx: Context<T>,
  round: Round<T>,
  error: unknown,
): void {
  if (toApiError(error).kind === "not_found") {
    ctx.lastReason.current = null;
    endRound(ctx, "idle");
    ctx.onNotFound();
    return;
  }
  scheduleNext(ctx, round, "retrying");
}

/** 조회 하나를 보낸다. 결과는 회차 번호와 이 조회의 취소 여부를 확인한 뒤에만 처리한다 */
function fetchOnce<T extends RunningSnapshot>(ctx: Context<T>, round: Round<T>): void {
  if (!isCurrent(ctx, round) || expireIfPastDeadline(ctx, round)) return;
  const controller = new AbortController();
  round.pollTimer = null;
  round.controller = controller;
  const { signal } = controller;
  // 취소(상한·stop·언마운트·다시 시작)로 생긴 `AbortError`와 늦은 결과는 여기서 버려진다.
  const live = () => isCurrent(ctx, round) && !signal.aborted;
  // 요청은 동기로 보낸다. `load`가 Promise를 돌려주기 전에 throw해도 실패로 받는다.
  new Promise<T>((resolve) => resolve(round.load(signal))).then(
    (response) => {
      if (live()) handleResponse(ctx, round, response);
    },
    (error: unknown) => {
      if (live()) handleFailure(ctx, round, error);
    },
  );
}

/** 새 회차를 만들어 지금 회차로 두고 첫 조회를 보낸다. 진행 중 회차는 취소한다 */
function startRound<T extends RunningSnapshot>(
  ctx: Context<T>,
  id: number,
  reason: RecoveryReason,
  load: (signal: AbortSignal) => Promise<T>,
): void {
  cancelRound(ctx.round.current);
  const { limitMs, now } = ctx.timing.current;
  ctx.lastReason.current = reason;
  const limitTimer = setTimeout(() => {
    if (ctx.round.current?.id === id) endRound(ctx, "timed_out");
  }, limitMs);
  const round: Round<T> = {
    id,
    reason,
    load,
    deadline: now() + limitMs,
    limitTimer,
    pollTimer: null,
    controller: null,
  };
  ctx.round.current = round;
  ctx.setStatus("polling");
  fetchOnce(ctx, round);
}

export function useChatRecovery<T extends RunningSnapshot>(
  options: ChatRecoveryOptions<T>,
): ChatRecovery {
  const { load, intervalMs = RECOVERY_INTERVAL_MS, limitMs = RECOVERY_LIMIT_MS } = options;
  const now = options.now ?? Date.now;
  const [status, setStatus] = useState<RecoveryStatus>("idle");
  const round = useRef<Round<T> | null>(null);
  const lastReason = useRef<RecoveryReason | null>(null);
  /** 이펙트 정리가 끊은 회차의 `reason`. 이펙트가 다시 실행되면 이어서 시작한다 */
  const interrupted = useRef<RecoveryReason | null>(null);
  const seq = useRef(0);
  const timing = useRef<Timing>({ intervalMs, limitMs, now });
  const latestLoad = useRef(load);
  const onComplete = useLatestCallback(options.onComplete);
  const onRunning = useLatestCallback((response: T) => options.onRunning?.(response));
  const onNotFound = useLatestCallback(options.onNotFound);

  useLayoutEffect(() => {
    timing.current = { intervalMs, limitMs, now };
    latestLoad.current = load;
  });

  const ctx = useMemo<Context<T>>(
    () => ({ round, lastReason, timing, setStatus, onComplete, onRunning, onNotFound }),
    [onComplete, onRunning, onNotFound],
  );

  const start = useCallback(
    (reason: RecoveryReason) => {
      interrupted.current = null;
      seq.current += 1;
      startRound(ctx, seq.current, reason, latestLoad.current);
    },
    [ctx],
  );

  const retry = useCallback(() => {
    const reason = lastReason.current;
    if (reason !== null) start(reason);
  }, [start]);

  const stop = useCallback(() => {
    lastReason.current = null;
    interrupted.current = null;
    endRound(ctx, "idle");
  }, [ctx]);

  // 정리는 진행 중 회차를 끊고 그 reason을 기억한다. 재실행(StrictMode·Activity)이면 같은 reason으로 다시 시작한다.
  useEffect(() => {
    const resume = interrupted.current;
    if (resume !== null) start(resume);
    return () => {
      const active = round.current;
      if (active === null) return;
      interrupted.current = active.reason;
      cancelRound(active);
      round.current = null;
    };
  }, [start]);

  return { status, start, retry, stop };
}
