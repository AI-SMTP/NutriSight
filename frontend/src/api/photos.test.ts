// 사진 목록·재시도 호출(photos.ts) 테스트. 공용 MSW 서버에 테스트마다 핸들러를 얹는다.
import { delay, http, HttpResponse, type HttpResponseResolver } from "msw";

import { server } from "../mocks/server";
import { expectApiError } from "../test/apiError";
import type { components } from "./generated/schema";
import { listPhotos, retryPhoto, type PhotoStatusView, type RetryAccepted } from "./photos";
import { ApiError, type ApiErrorKind } from "./provisional";

const DATE = "2026-11-27";

const photo: PhotoStatusView = {
  photo_id: "p_81",
  patient_id: "NS07",
  display_name: "환자 G",
  meal_order_id: "NS07_2026-11-27_lunch",
  status: "failed",
  stage: "intake",
  outcome: null,
  error: "intake: 모델 응답 시간 초과",
  uploaded_at: "2026-11-27T12:30:00+09:00",
  updated_at: "2026-11-27T12:31:00+09:00",
};

const accepted: RetryAccepted = { photo_id: "p_81", status: "queued" };

interface Endpoint {
  name: string;
  method: "get" | "post";
  path: string;
  status: number;
  call: () => Promise<unknown>;
}

const endpoints: Endpoint[] = [
  {
    name: "listPhotos",
    method: "get",
    path: "/api/photos",
    status: 200,
    call: () => listPhotos(DATE, "lunch"),
  },
  {
    name: "retryPhoto",
    method: "post",
    path: "/api/photos/:id/retry",
    status: 202,
    call: () => retryPhoto("p_81"),
  },
];

function use(endpoint: Endpoint, resolver: HttpResponseResolver): void {
  server.use(http[endpoint.method](endpoint.path, resolver));
}

describe("listPhotos", () => {
  it("date·meal 쿼리로 조회하고 사진 목록을 돌려준다", async () => {
    let seen:
      { method: string; pathname: string; date: string | null; meal: string | null } | undefined;
    server.use(
      http.get("/api/photos", ({ request }) => {
        const url = new URL(request.url);
        seen = {
          method: request.method,
          pathname: url.pathname,
          date: url.searchParams.get("date"),
          meal: url.searchParams.get("meal"),
        };
        return HttpResponse.json([photo]);
      }),
    );

    await expect(listPhotos(DATE, "dinner")).resolves.toEqual([photo]);
    expect(seen).toEqual({ method: "GET", pathname: "/api/photos", date: DATE, meal: "dinner" });
  });

  it("빈 목록을 그대로 돌려준다", async () => {
    server.use(http.get("/api/photos", () => HttpResponse.json([])));

    await expect(listPhotos(DATE, "lunch")).resolves.toEqual([]);
  });

  it.each([
    ["객체", { photos: [] }],
    ["null", null],
  ])("응답이 배열이 아니면(%s) server로 던진다", async (_label, body) => {
    server.use(http.get("/api/photos", () => HttpResponse.json(body)));

    await expectApiError(listPhotos(DATE, "lunch"), "server", 200);
  });

  it("응답을 기다리는 중에 취소하면 AbortError를 그대로 던진다", async () => {
    server.use(http.get("/api/photos", () => delay("infinite")));
    const controller = new AbortController();

    const pending = listPhotos(DATE, "lunch", { signal: controller.signal }).catch(
      (err: unknown) => err,
    );
    controller.abort();

    const error = await pending;
    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ name: "AbortError" });
  });
});

describe("retryPhoto", () => {
  it("경로에 사진 ID를 넣어 POST하고 202 본문을 돌려준다", async () => {
    let seen: { method: string; pathname: string } | undefined;
    server.use(
      http.post("/api/photos/:id/retry", ({ request }) => {
        seen = { method: request.method, pathname: new URL(request.url).pathname };
        return HttpResponse.json(accepted, { status: 202 });
      }),
    );

    await expect(retryPhoto("a b/c")).resolves.toEqual(accepted);
    expect(seen).toEqual({ method: "POST", pathname: "/api/photos/a%20b%2Fc/retry" });
  });

  it.each([".", ".."])("사진 ID가 %s이면 요청 없이 invalid로 막는다", async (bad) => {
    await expectApiError(retryPhoto(bad), "invalid", undefined);
  });

  it.each([
    ["필수 필드가 없는 객체", {}],
    ["배열", []],
  ])("성공 응답이 %s이면 server로 던진다", async (_label, body) => {
    server.use(http.post("/api/photos/:id/retry", () => HttpResponse.json(body, { status: 202 })));

    await expectApiError(retryPhoto("p_81"), "server", 202);
  });
});

describe("상태 코드별 오류 분류", () => {
  const statusCases: [number, ApiErrorKind][] = [
    [404, "not_found"],
    [409, "conflict"],
    [422, "invalid"],
    [500, "server"],
  ];

  for (const endpoint of endpoints) {
    describe(endpoint.name, () => {
      it.each(statusCases)("HTTP %i → %s", async (status, kind) => {
        use(endpoint, () => HttpResponse.json({ detail: "무시되는 본문" }, { status }));

        await expectApiError(endpoint.call(), kind, status);
      });

      it("네트워크 오류 → network(상태 코드 없음)", async () => {
        use(endpoint, () => HttpResponse.error());

        await expectApiError(endpoint.call(), "network", undefined);
      });

      it("성공 응답이 JSON이 아니면 server로 던진다", async () => {
        use(endpoint, () => HttpResponse.text("<html>", { status: endpoint.status }));

        await expectApiError(endpoint.call(), "server", endpoint.status);
      });
    });
  }
});

describe("생성 타입 별칭", () => {
  it("응답 타입이 생성 스키마 타입과 같다", () => {
    type Schemas = components["schemas"];
    expectTypeOf<PhotoStatusView>().toEqualTypeOf<Schemas["PhotoStatusView"]>();
    expectTypeOf<RetryAccepted>().toEqualTypeOf<Schemas["RetryAccepted"]>();
  });
});
