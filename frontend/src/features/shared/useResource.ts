/**
 * 자원 하나 단위의 번호 기반 조회 훅(`docs/specs/frontend-doctor-status.md` '조회 규칙'). 화면 ①②의 끼니 조회 순서 규칙(`useMealQuery`)을
 * 자원(환자 상세·추이·경고·추천 카드·처방 이력·사진 목록 등) 하나로 일반화한다.
 *
 * - `refetch()`마다 번호를 올리고 마지막으로 보낸 요청의 응답만 화면에 반영한다.
 * - 키가 바뀌면 같은 렌더에서 이전 데이터를 지우고, 진행 중 요청을 취소해 응답을 버린다. 언마운트도 같다.
 * - 상태: `loading`, `ready`, `not_found`(404), `unreachable`(그 밖의 실패). 보여 주던 데이터가 있는 중의
 *   재조회 실패는 `ready` + `refreshError`다. 성공한 `null`도 보여 주는 데이터다(경고 "판정 없음" 등).
 * - `key === null`이면 조회하지 않는다. 이때 `view`는 `loading`이므로 호출자는 패널을 그리지 않는다.
 * - 보여 주던 데이터가 있는 중의 404도 데이터를 지우고 `not_found`로 바꾼다(자원이 사라진 것) (제안).
 *
 * 결과 계약(`FetchResult`):
 * - `refetch()`의 Promise는 같은 키에서 "이 요청 또는 이 요청 뒤에 보낸 더 최신 요청" 중 화면에 반영된 결과로
 *   끝난다. 더 최신 요청에 밀려 이 요청의 응답이 버려지면 그 최신 요청이 반영될 때 같은 결과로 끝난다.
 *   그래서 호출자는 늘 "자기 요청 시점 이후의 서버 상태"를 받는다.
 * - 키 전환·언마운트로 버려지면 `discarded`로 끝난다. 호출자는 `discarded`로 어떤 판정도 하지 않는다.
 * - `dataSeq`는 지금 화면 데이터를 만든 요청의 번호, `lastSentSeq()`는 마지막으로 보낸 번호다.
 * - Promise는 상태 갱신을 예약한 직후 끝나므로, 판정은 `FetchResult`의 `data`·`seq`로 한다. 훅 상태
 *   (`data`·`dataSeq`)는 다음 렌더에서 바뀐다.
 * - 같은 키 안에서 호출자 쪽 상태(편집 세션·제출 묶음)가 바뀐 경우는 이 훅이 판단하지 않는다. 호출자가
 *   요청을 보낼 때 자기 식별자를 잡아 두고 결과를 받을 때 비교한다.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { toApiError, type ApiError } from "../../api/provisional";
import { useLatestCallback } from "./useLatestCallback";

export type ResourceView = "loading" | "ready" | "not_found" | "unreachable";

export type FetchResult<T> =
  /** 성공. `data`가 `null`·빈 배열이어도 `ok`다 */
  | { status: "ok"; data: T; seq: number }
  | { status: "error"; error: ApiError; seq: number }
  /** 키 전환·언마운트로 버려짐 */
  | { status: "discarded" };

export interface ResourceOptions<T> {
  /** 자원 키(환자 ID, 날짜·끼니 등). `null`이면 조회하지 않는다 */
  key: string | null;
  /** 조회 함수. 렌더마다 새 함수여도 된다(요청 시점의 마지막 함수를 부른다) */
  load: (signal: AbortSignal) => Promise<T>;
}

export interface Resource<T> {
  /** 보여 줄 데이터. `view === "ready"`일 때만 의미가 있다(성공한 `null` 포함) */
  data: T | null;
  view: ResourceView;
  /** 보여 주던 데이터가 있는데 재조회가 실패했는지 */
  refreshError: boolean;
  /** 지금 화면 데이터를 만든 요청의 번호. 데이터가 없으면 `null` */
  dataSeq: number | null;
  /** 마지막으로 보낸 요청의 번호. 아직 보내지 않았으면 0 */
  lastSentSeq: () => number;
  /** 현재 키로 다시 읽는다. 늘 같은 함수다 */
  refetch: () => Promise<FetchResult<T>>;
}

interface ResourceState<T> {
  /** 이 상태가 가리키는 키 */
  key: string | null;
  data: T | null;
  view: ResourceView;
  refreshError: boolean;
  dataSeq: number | null;
}

/** 키 하나의 요청 범위. 키가 바뀌거나 언마운트하면 취소한다 */
interface KeyScope<T> {
  key: string;
  controller: AbortController;
  /** 응답을 기다리는 `refetch()` 호출. `flush`가 비우고 전부 끝낸다 */
  waiters: ((result: FetchResult<T>) => void)[];
}

/** 화면에 반영되는 결과(`discarded` 제외) */
type SettledResult<T> = Exclude<FetchResult<T>, { status: "discarded" }>;

const DISCARDED = { status: "discarded" } as const;

function initialState<T>(key: string | null): ResourceState<T> {
  return { key, data: null, view: "loading", refreshError: false, dataSeq: null };
}

/** 기다리던 호출을 모두 같은 결과로 끝내고 목록을 비운다 */
function flush<T>(scope: KeyScope<T>, result: FetchResult<T>): void {
  const pending = scope.waiters;
  scope.waiters = [];
  pending.forEach((resolve) => resolve(result));
}

/** 최신 요청의 결과를 상태에 반영한다. 결과가 다른 키의 것이면 그대로 둔다 */
function applyResult<T>(
  state: ResourceState<T>,
  key: string,
  result: SettledResult<T>,
): ResourceState<T> {
  if (state.key !== key) return state;
  if (result.status === "ok") {
    return { key, data: result.data, view: "ready", refreshError: false, dataSeq: result.seq };
  }
  if (result.error.kind === "not_found") {
    return state.view === "not_found" ? state : { ...initialState<T>(key), view: "not_found" };
  }
  if (state.view === "ready") return state.refreshError ? state : { ...state, refreshError: true };
  return { ...initialState<T>(key), view: "unreachable" };
}

/**
 * 키에 맞춘 상태. 키가 바뀌었으면 이번 렌더에서 이전 데이터를 지운다
 * (`useMealQuery.ts`의 `useSelectionState`와 같은 패턴. 이펙트에서 지우면 한 번은 이전 데이터가 그려진다).
 */
function useKeyedState<T>(key: string | null) {
  const [stored, setState] = useState<ResourceState<T>>(() => initialState<T>(key));
  const state = stored.key === key ? stored : initialState<T>(key);
  if (state !== stored) setState(state);
  return [state, setState] as const;
}

export function useResource<T>({ key, load }: ResourceOptions<T>): Resource<T> {
  const [state, setState] = useKeyedState<T>(key);
  const seqRef = useRef(0);
  const scopeRef = useRef<KeyScope<T> | null>(null);
  const latestLoad = useLatestCallback(load);

  // 키 범위: 키가 바뀌거나 언마운트하면 진행 중 요청을 취소하고 기다리던 호출을 `discarded`로 끝낸다.
  useLayoutEffect(() => {
    if (key === null) return undefined;
    const scope: KeyScope<T> = { key, controller: new AbortController(), waiters: [] };
    scopeRef.current = scope;
    return () => {
      scope.controller.abort();
      scopeRef.current = null;
      flush(scope, DISCARDED);
    };
  }, [key]);

  // 늘 같은 함수다. 어느 키인지는 지금의 범위(`scopeRef`)가 정한다.
  const refetch = useCallback((): Promise<FetchResult<T>> => {
    const scope = scopeRef.current;
    if (scope === null) return Promise.resolve(DISCARDED);
    seqRef.current += 1;
    const seq = seqRef.current;
    const { signal } = scope.controller;
    const settle = (result: SettledResult<T>) => {
      if (seq !== seqRef.current || signal.aborted) return;
      setState((current) => applyResult(current, scope.key, result));
      flush(scope, result);
    };
    const promise = new Promise<FetchResult<T>>((resolve) => {
      scope.waiters.push(resolve);
    });
    // 요청은 동기로 보낸다. `load`가 Promise를 돌려주기 전에 throw해도 실패로 받는다.
    new Promise<T>((resolve) => resolve(latestLoad(signal))).then(
      (data) => settle({ status: "ok", data, seq }),
      (error: unknown) => settle({ status: "error", error: toApiError(error), seq }),
    );
    return promise;
  }, [latestLoad, setState]);

  useEffect(() => {
    void refetch();
  }, [key, refetch]);

  const lastSentSeq = useCallback(() => seqRef.current, []);

  return {
    data: state.data,
    view: state.view,
    refreshError: state.refreshError,
    dataSeq: state.dataSeq,
    lastSentSeq,
    refetch,
  };
}
