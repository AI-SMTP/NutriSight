// 자원 조회 훅 테스트(`docs/specs/frontend-doctor-status.md` '조회 규칙' 규칙 4 결과 계약 포함).
// 응답 시점은 테스트가 정한다: `load`가 부를 때마다 약속(deferred)을 하나 만들고, 테스트가 순서를 골라 끝낸다.
import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";

import { ApiError } from "../../api/provisional";
import { deferred, type Deferred } from "../../test/deferred";
import { useResource, type FetchResult, type Resource } from "./useResource";

interface Call<T> {
  key: string;
  signal: AbortSignal;
  response: Deferred<T>;
}

/** 부를 때마다 응답 약속을 남기는 조회 함수 묶음 */
function createLoader<T>() {
  const calls: Call<T>[] = [];
  const loaderFor = (key: string) => (signal: AbortSignal) => {
    const response = deferred<T>();
    calls.push({ key, signal, response });
    return response.promise;
  };
  return { calls, loaderFor };
}

interface Props {
  resourceKey: string | null;
}

/** 렌더마다 (키, 데이터)를 남겨 "같은 렌더에서 지웠는지"를 확인한다 */
function setup<T>(
  initialKey: string | null = "NS01",
  wrapper?: (p: { children: ReactNode }) => ReactNode,
) {
  const loader = createLoader<T>();
  const renders: { key: string | null; data: T | null }[] = [];
  const hook = renderHook(
    ({ resourceKey }: Props) => {
      const resource = useResource<T>({
        key: resourceKey,
        load: loader.loaderFor(resourceKey ?? "(none)"),
      });
      renders.push({ key: resourceKey, data: resource.data });
      return resource;
    },
    { initialProps: { resourceKey: initialKey }, wrapper },
  );
  return { ...hook, ...loader, renders };
}

/** 응답을 끝내고 반영(상태 갱신·약속 처리)을 기다린다 */
async function respond<T>(call: Call<T> | undefined, finish: (response: Deferred<T>) => void) {
  if (call === undefined) throw new Error("요청이 있어야 한다");
  await act(async () => {
    finish(call.response);
    await Promise.resolve();
  });
}

const settle = <T,>(call: Call<T> | undefined, value: T) =>
  respond(call, (response) => response.resolve(value));

const fail = <T,>(call: Call<T> | undefined, error: unknown) =>
  respond(call, (response) => response.reject(error));

/** 약속이 끝났는지 지켜본다 */
function track<T>(promise: Promise<FetchResult<T>>) {
  const box: { result: FetchResult<T> | undefined } = { result: undefined };
  void promise.then((result) => {
    box.result = result;
  });
  return box;
}

function refetch<T>(result: { current: Resource<T> }): Promise<FetchResult<T>> {
  let promise!: Promise<FetchResult<T>>;
  act(() => {
    promise = result.current.refetch();
  });
  return promise;
}

describe("useResource 조회 규칙", () => {
  it("마운트하면 한 번 조회하고 성공하면 ready와 데이터·번호를 보인다", async () => {
    const { result, calls } = setup<string>();
    expect(result.current.view).toBe("loading");
    expect(result.current.data).toBeNull();
    expect(result.current.dataSeq).toBeNull();
    expect(calls).toHaveLength(1);

    await settle(calls[0], "첫 응답");

    expect(result.current.view).toBe("ready");
    expect(result.current.data).toBe("첫 응답");
    expect(result.current.refreshError).toBe(false);
    expect(result.current.dataSeq).toBe(1);
    expect(result.current.lastSentSeq()).toBe(1);
  });

  it("두 번째 요청이 먼저 끝나고 첫 응답이 늦게 와도 두 번째 값을 유지한다", async () => {
    const { result, calls } = setup<string>();
    void refetch(result);
    expect(calls).toHaveLength(2);

    await settle(calls[1], "두 번째");
    await settle(calls[0], "늦은 첫 번째");

    expect(result.current.data).toBe("두 번째");
    expect(result.current.dataSeq).toBe(2);
  });

  it("앞선 요청의 응답은 최신 요청이 끝나기 전에 와도 반영하지 않는다", async () => {
    const { result, calls } = setup<string>();
    void refetch(result);

    await settle(calls[0], "낡은 응답");

    expect(result.current.view).toBe("loading");
    expect(result.current.data).toBeNull();
    expect(result.current.dataSeq).toBeNull();
  });

  it("404면 not_found, 그 밖의 첫 조회 실패면 unreachable이다", async () => {
    const notFound = setup<string>();
    await fail(notFound.calls[0], new ApiError("not_found", 404));
    expect(notFound.result.current.view).toBe("not_found");
    expect(notFound.result.current.data).toBeNull();

    const unreachable = setup<string>();
    await fail(unreachable.calls[0], new ApiError("network"));
    expect(unreachable.result.current.view).toBe("unreachable");
    expect(unreachable.result.current.refreshError).toBe(false);
  });

  it("데이터가 있는 중의 재조회 실패는 ready + refreshError이고 다음 성공에서 풀린다", async () => {
    const { result, calls } = setup<string>();
    await settle(calls[0], "보이는 값");

    void refetch(result);
    await fail(calls[1], new ApiError("server", 500));

    expect(result.current.view).toBe("ready");
    expect(result.current.refreshError).toBe(true);
    expect(result.current.data).toBe("보이는 값");
    expect(result.current.dataSeq).toBe(1);

    void refetch(result);
    await settle(calls[2], "새 값");

    expect(result.current.refreshError).toBe(false);
    expect(result.current.data).toBe("새 값");
    expect(result.current.dataSeq).toBe(3);
  });

  it("값이 null인 성공 뒤의 재조회 실패도 데이터를 지우지 않고 refreshError로 보인다", async () => {
    const { result, calls } = setup<string | null>();
    await settle(calls[0], null);

    void refetch(result);
    await fail(calls[1], new ApiError("network"));

    expect(result.current.view).toBe("ready");
    expect(result.current.refreshError).toBe(true);
  });

  it("데이터가 있는 중에 404가 오면 데이터를 지우고 not_found로 바꾼다", async () => {
    const { result, calls } = setup<string>();
    await settle(calls[0], "보이는 값");

    void refetch(result);
    await fail(calls[1], new ApiError("not_found", 404));

    expect(result.current.view).toBe("not_found");
    expect(result.current.data).toBeNull();
    expect(result.current.dataSeq).toBeNull();
  });

  it("키가 바뀌면 같은 렌더에서 이전 데이터를 지우고 이전 키의 늦은 응답을 버린다", async () => {
    const { result, calls, renders, rerender } = setup<string>("NS01");
    await settle(calls[0], "NS01 값");
    void refetch(result);
    const staleSignal = calls[1]?.signal;

    rerender({ resourceKey: "NS02" });

    expect(renders.filter((r) => r.key === "NS02").every((r) => r.data === null)).toBe(true);
    expect(result.current.view).toBe("loading");
    expect(result.current.dataSeq).toBeNull();
    expect(staleSignal?.aborted).toBe(true);
    expect(calls.at(-1)?.key).toBe("NS02");

    await settle(calls[1], "NS01 늦은 값");
    expect(result.current.data).toBeNull();

    await settle(calls.at(-1), "NS02 값");
    expect(result.current.data).toBe("NS02 값");
  });

  it("언마운트하면 진행 중 요청을 취소하고 늦은 응답을 버린다", async () => {
    const { result, calls, renders, unmount } = setup<string>();
    const signal = calls[0]?.signal;
    const rendersBefore = renders.length;

    unmount();
    expect(signal?.aborted).toBe(true);

    await settle(calls[0], "늦은 값");
    expect(renders).toHaveLength(rendersBefore);
    expect(result.current.data).toBeNull();
  });

  it("키가 null이면 조회하지 않는다", () => {
    const { result, calls } = setup<string>(null);
    expect(calls).toHaveLength(0);
    expect(result.current.view).toBe("loading");
    expect(result.current.lastSentSeq()).toBe(0);
  });

  it("refetch는 렌더가 바뀌어도 같은 함수이고 늘 현재 키로 조회한다", async () => {
    const { result, calls, rerender } = setup<string>("NS01");
    const first = result.current.refetch;

    rerender({ resourceKey: "NS02" });
    expect(result.current.refetch).toBe(first);

    void refetch(result);
    expect(calls.at(-1)?.key).toBe("NS02");
    await settle(calls.at(-1), "NS02 값");
  });

  it("StrictMode에서도 마지막 마운트의 조회만 반영한다", async () => {
    const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
    const { result, calls } = setup<string>("NS01", strict);
    const live = calls.filter((call) => !call.signal.aborted);
    expect(live).toHaveLength(1);

    await settle(live[0], "값");
    await waitFor(() => expect(result.current.data).toBe("값"));
  });
});

describe("useResource 결과 계약", () => {
  it("성공한 null은 ok이고 dataSeq가 그 요청 번호와 같다", async () => {
    const { result, calls } = setup<string | null>();
    await settle(calls[0], "처음");

    const promise = refetch(result);
    await settle(calls[1], null);

    await expect(promise).resolves.toEqual({ status: "ok", data: null, seq: 2 });
    expect(result.current.view).toBe("ready");
    expect(result.current.data).toBeNull();
    expect(result.current.dataSeq).toBe(2);
  });

  it("성공한 빈 배열은 ok다", async () => {
    const { result, calls } = setup<string[]>();
    const promise = refetch(result);
    await settle(calls[1], []);

    await expect(promise).resolves.toEqual({ status: "ok", data: [], seq: 2 });
    expect(result.current.data).toEqual([]);
  });

  it("실패는 error와 ApiError·요청 번호로 끝난다", async () => {
    const { result, calls } = setup<string>();
    await settle(calls[0], "처음");
    const error = new ApiError("server", 500);

    const promise = refetch(result);
    await fail(calls[1], error);

    await expect(promise).resolves.toEqual({ status: "error", error, seq: 2 });
  });

  it("ApiError가 아닌 실패는 server 분류의 ApiError로 끝난다", async () => {
    const { result, calls } = setup<string>();
    const promise = refetch(result);
    await fail(calls[1], new TypeError("깨진 응답"));

    const outcome = await promise;
    expect(outcome.status).toBe("error");
    if (outcome.status !== "error") throw new Error("error여야 한다");
    expect(outcome.error).toBeInstanceOf(ApiError);
    expect(outcome.error.kind).toBe("server");
    expect(result.current.view).toBe("unreachable");
  });

  it("load가 Promise를 돌려주기 전에 throw해도 error로 끝나고 unreachable이다", async () => {
    const thrown = new ApiError("invalid");
    const { result } = renderHook(() =>
      useResource<string>({
        key: "NS01",
        load: () => {
          throw thrown;
        },
      }),
    );
    await waitFor(() => expect(result.current.view).toBe("unreachable"));

    const promise = refetch(result);

    await expect(promise).resolves.toEqual({ status: "error", error: thrown, seq: 2 });
  });

  it("첫 요청이 더 최신 요청에 밀리면 첫 Promise가 최신 요청의 결과로 끝난다", async () => {
    const { result, calls } = setup<string>();
    await settle(calls[0], "처음");

    const older = track(refetch(result));
    const newer = track(refetch(result));
    expect(result.current.lastSentSeq()).toBe(3);

    await settle(calls[1], "밀린 응답");
    expect(older.result).toBeUndefined();

    await settle(calls[2], "최신 응답");

    const latest: FetchResult<string> = { status: "ok", data: "최신 응답", seq: 3 };
    expect(older.result).toEqual(latest);
    expect(newer.result).toEqual(latest);
    expect(result.current.dataSeq).toBe(3);
  });

  it("밀린 요청은 최신 요청이 실패하면 그 실패 결과로 끝난다", async () => {
    const { result, calls } = setup<string>();
    await settle(calls[0], "처음");
    const error = new ApiError("network");

    const older = track(refetch(result));
    void refetch(result);
    await settle(calls[1], "밀린 응답");
    await fail(calls[2], error);

    expect(older.result).toEqual({ status: "error", error, seq: 3 });
    expect(result.current.refreshError).toBe(true);
    expect(result.current.dataSeq).toBe(1);
  });

  it("중간 요청의 응답으로는 앞선 Promise가 끝나지 않고 마지막 요청의 결과로 끝난다", async () => {
    const { result, calls } = setup<string>();
    const promise = track(refetch(result));
    const later = track(refetch(result));

    await settle(calls[1], "중간");
    expect(promise.result).toBeUndefined();

    await settle(calls[2], "마지막");
    expect(promise.result).toEqual({ status: "ok", data: "마지막", seq: 3 });
    expect(later.result).toEqual({ status: "ok", data: "마지막", seq: 3 });
  });

  it("키가 바뀌면 이전 키의 요청은 discarded로 끝난다", async () => {
    const { result, calls, rerender } = setup<string>("NS01");
    const promise = refetch(result);

    rerender({ resourceKey: "NS02" });
    await settle(calls[1], "NS01 늦은 값");

    await expect(promise).resolves.toEqual({ status: "discarded" });
  });

  it("언마운트하면 진행 중 요청은 discarded로 끝난다", async () => {
    const { result, calls, unmount } = setup<string>();
    const promise = refetch(result);

    unmount();
    await settle(calls[1], "늦은 값");

    await expect(promise).resolves.toEqual({ status: "discarded" });
  });

  it("언마운트 뒤에 부른 refetch는 조회하지 않고 discarded로 끝난다", async () => {
    const { result, calls, unmount } = setup<string>();
    const { refetch: stale } = result.current;
    unmount();

    await expect(stale()).resolves.toEqual({ status: "discarded" });
    expect(calls).toHaveLength(1);
  });

  it("키가 null이면 refetch는 discarded다", async () => {
    const { result, calls } = setup<string>(null);
    await expect(refetch(result)).resolves.toEqual({ status: "discarded" });
    expect(calls).toHaveLength(0);
  });
});
