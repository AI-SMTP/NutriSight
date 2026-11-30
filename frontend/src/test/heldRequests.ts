// 조회·쓰기 경합 테스트 도우미. GET(`holdMealRequests`·`holdGet`)·PATCH(`holdPatch`)를 붙잡아 두고 테스트가 정한
// 순서·결과로 하나씩 끝낸다. 끝낼 때 결과를 주지 않으면 기본 핸들러(그 시점의 모의 상태)로 넘긴다.
// 쓰기는 해제 시점에 커밋하는 `holdPost`와, 커밋은 먼저 하고 응답 전달만 늦추는 `holdResponse`가 있다.
// 함께 `/api/` 요청 기록(메서드·경로, `recordApiRequests`·`recordRequests`)과 요청 본문 기록(`recordBodies`)을 남기고,
// 다음 모의 응답의 상태 코드(`nextStatus`)를 기다린다.
//
// 핸들러 순서 전제: `server.use`는 새 핸들러를 앞에 붙인다. 두 도우미는 결과를 주지 않으면 다음 핸들러로
// 넘기므로, `recordApiRequests()`는 다른 `server.use(...)`(holdMealRequests·errorHandlers 등)를 모두 부른
// 뒤 마지막에 부른다. 먼저 부르면 나중에 얹은 오류 핸들러가 앞에서 응답해 요청이 기록되지 않는다.
import { getResponse, http, HttpResponse, matchRequestUrl, type JsonBodyType } from "msw";

import type { ApiErrorKind } from "../api/provisional";
import { errorResponse } from "../mocks/errorHandlers";
import { handlers } from "../mocks/handlers";
import { server } from "../mocks/server";
import { deferred, type Deferred } from "./deferred";

/** 보류·기록 대상 메서드 */
type HeldMethod = "get" | "post" | "patch";

/** 붙잡힌 요청이 끝날 방식 */
type Release =
  { type: "pass" } | { type: "json"; body: JsonBodyType } | { type: "fail"; kind: ApiErrorKind };

export interface HeldRequest {
  /** 요청 경로(`/api/meals/2026-11-27/lunch`) */
  readonly path: string;
  /** 요청의 취소 신호. 클라이언트가 요청을 취소(abort)했는지 확인한다 */
  readonly signal: AbortSignal;
  /** 기본 핸들러로 넘긴다(그 시점의 모의 상태로 응답) */
  pass(): void;
  /** 주어진 본문으로 200 응답한다 */
  respond(body: JsonBodyType): void;
  /** 오류로 끝낸다(`network`는 연결 오류) */
  fail(kind: ApiErrorKind): void;
}

function toResponse(release: Release): Response | undefined {
  if (release.type === "pass") return undefined;
  if (release.type === "json") return HttpResponse.json(release.body);
  return errorResponse(release.kind);
}

/** 이후의 끼니 조회를 모두 붙잡는다. `held`에 도착 순서대로 쌓인다 */
export function holdMealRequests(): { held: readonly HeldRequest[] } {
  return holdGet("/api/meals/:date/:meal");
}

/** 이후 `path`로 오는 `method` 요청을 모두 붙잡는다. `holdGet`·`holdPatch`가 함께 쓴다 */
function holdRequests(method: HeldMethod, path: string): { held: readonly HeldRequest[] } {
  const held: HeldRequest[] = [];
  server.use(
    http[method](path, async ({ request }) => {
      const release = await new Promise<Release>((resolve) => {
        held.push({
          path: new URL(request.url).pathname,
          signal: request.signal,
          pass: () => resolve({ type: "pass" }),
          respond: (body) => resolve({ type: "json", body }),
          fail: (kind) => resolve({ type: "fail", kind }),
        });
      });
      return toResponse(release);
    }),
  );
  return { held };
}

/**
 * 이후 경로 패턴 `path`(`/api/patients/:id/recommendation` 등)로 오는 GET을 모두 붙잡는다.
 * `held`에 도착 순서대로 쌓이고, 각 항목을 `pass`·`respond`·`fail`로 끝낸다.
 */
export function holdGet(path: string): { held: readonly HeldRequest[] } {
  return holdRequests("get", path);
}

/**
 * 이후 경로 패턴 `path`(`/api/recommendations/:id`)로 오는 PATCH를 모두 붙잡는다(`holdGet`과 같은 방식).
 * - `pass()`는 해제 시점에 기본 핸들러로 넘긴다. 커밋·409 판정은 그 시점의 모의 상태로 한다.
 * - `respond(body)`는 200, `fail(kind)`는 오류(`conflict`면 409)로 끝내며 모의 상태를 바꾸지 않는다.
 * - 커밋을 먼저 끝내고 응답만 늦춰야 하면 `holdResponse("patch", …)`를 쓴다.
 */
export function holdPatch(path: string): { held: readonly HeldRequest[] } {
  return holdRequests("patch", path);
}

/** 이후 `/api/` 요청을 `"GET /api/meals/2026-11-27/lunch"` 형태로 기록한다(응답은 다음 핸들러가 한다) */
export function recordApiRequests(): { requests: readonly string[] } {
  const requests: string[] = [];
  server.use(
    http.all("/api/*", ({ request }) => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return undefined;
    }),
  );
  return { requests };
}

/**
 * 이후 `/api/` 요청을 `"GET /api/threads/thr_a/messages"` 형태로 도착 순서대로 기록한다. 핸들러가 아니라 서버
 * 이벤트(`request:start`)로 기록하므로 `recordApiRequests`와 달리 다른 `server.use(...)`와의 호출 순서와 상관없다.
 * 테스트가 끝나면 구독을 푼다.
 */
export function recordRequests(): { readonly requests: readonly string[] } {
  const requests: string[] = [];
  const listener = ({ request }: { request: Request }) => {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) requests.push(`${request.method} ${path}`);
  };
  server.events.on("request:start", listener);
  onTestFinished(() => {
    server.events.removeListener("request:start", listener);
  });
  return { requests };
}

/**
 * 이후 `path`로 오는 POST를 붙잡는다. `arrived`는 요청이 도착했을 때 풀리고, `gate`를 풀면 `respond`의
 * 응답으로 끝낸다(`respond`가 없거나 `undefined`를 주면 기본 핸들러로 넘긴다).
 */
export function holdPost(
  path: string,
  respond: () => Response | undefined = () => undefined,
): { gate: Deferred<void>; arrived: Deferred<void> } {
  const gate = deferred<void>();
  const arrived = deferred<void>();
  server.use(
    http.post(path, async () => {
      arrived.resolve();
      await gate.promise;
      return respond();
    }),
  );
  return { gate, arrived };
}

/**
 * 이후 `path`로 오는 `method` 요청 한 건의 응답 전달만 보류한다.
 *
 * - 요청이 오면 먼저 기본 핸들러(`mocks/handlers.ts`의 `handlers`)를 msw `getResponse`로 실행해 모의 상태 커밋·
 *   이벤트 발행·응답 본문을 확정한다. 끝나면 `committed`가 풀린다.
 * - 확정된 `Response`를 들고 있다가 `release()` 때 그대로 돌려준다. 그래서 "커밋은 먼저, 응답은 늦게"를 만든다
 *   (`holdPost`는 해제 뒤에 기본 핸들러로 넘겨 커밋이 해제 시점에 일어난다).
 * - 기본 핸들러가 응답하지 않거나 던지면(경로 오타 등 테스트 설정 오류) `committed`를 실패시키고 던진다(msw는 500으로
 *   끝낸다). `committed`를 기다리지 않은 테스트도 처리되지 않은 거부로 실패하게 둔다(설정 오류를 드러내려는 의도).
 * - 붙잡은 응답은 `release()`를 부를 때까지 돌아가지 않는다. 테스트 끝에서 `release()`를 부른다.
 * - 응답은 이 도우미가 직접 하므로 뒤에 깔린 `server.use` 핸들러는 거치지 않는다. 요청을 기록하려면 위 순서 전제대로
 *   `recordApiRequests()`를 이 도우미보다 나중에 부른다. 첫 요청 한 건만 붙잡고, 이후 요청은 다음 핸들러로 간다.
 */
export function holdResponse(
  method: HeldMethod,
  path: string,
): { committed: Deferred<void>; release(): void } {
  const committed = deferred<void>();
  const gate = deferred<void>();
  server.use(
    http[method](
      path,
      async ({ request }) => {
        let response: Response;
        try {
          const resolved = await getResponse(handlers, request);
          if (resolved === undefined) {
            throw new Error(`기본 핸들러가 응답하지 않았다: ${method} ${path}`);
          }
          response = resolved;
        } catch (err) {
          // 기본 핸들러가 응답하지 않거나 던지면, `committed`를 기다리는 테스트가 원인 없이 시간 초과되지 않도록 실패를 넘긴다
          committed.reject(err);
          throw err;
        }
        committed.resolve();
        await gate.promise;
        return response;
      },
      { once: true },
    ),
  );
  return { committed, release: () => gate.resolve() };
}

/**
 * 이후 경로 패턴 `path`로 오는 `method` 요청의 JSON 본문을 도착 순서대로 기록한다(응답은 다음 핸들러가 한다).
 * 위 핸들러 순서 전제대로 다른 `server.use(...)`를 모두 부른 뒤 부른다.
 */
export function recordBodies<T>(method: HeldMethod, path: string): { bodies: readonly T[] } {
  const bodies: T[] = [];
  server.use(
    http[method](path, async ({ request }) => {
      bodies.push((await request.clone().json()) as T);
      return undefined;
    }),
  );
  return { bodies };
}

/** 경로 패턴 `path`로 온 다음 `method` 요청의 모의 응답이 나갈 때 그 상태 코드로 풀린다 */
export function nextStatus(method: HeldMethod, path: string): Promise<number> {
  return new Promise((resolve) => {
    const listener = ({ request, response }: { request: Request; response: Response }) => {
      if (request.method !== method.toUpperCase()) return;
      if (!matchRequestUrl(new URL(request.url), path, globalThis.location.origin).matches) return;
      server.events.removeListener("response:mocked", listener);
      resolve(response.status);
    };
    server.events.on("response:mocked", listener);
  });
}
