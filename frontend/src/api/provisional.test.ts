// 임시 계약(provisional.ts) 테스트. 공용 MSW 서버에 테스트마다 핸들러를 얹는다(얹은 핸들러가 기본 모의
// 핸들러보다 먼저 응답하므로 기본 핸들러 유무와 무관하게 돈다).
import { delay, http, HttpResponse, type HttpResponseResolver } from "msw";

import { orderBadge, type OrderStatusInput } from "../lib/mealStatus";
import { server } from "../mocks/server";
import { expectAbortError, expectApiError, jpegBlob } from "../test/apiError";
import { abortAfterHeaders, openBody } from "../test/heldBody";
import { useNodeFileForMultipart } from "../test/nodeFile";
import { apiClient } from "./client";
import type { components } from "./generated/schema";
import {
  ApiError,
  CALL_OPTIONS,
  getMeal,
  getMeta,
  isOutcomeUnknown,
  mealPlanId,
  readBody,
  recordStaffZero,
  REASON_CALL_OPTIONS,
  rejectFailedResponseWithReasons,
  segment,
  send,
  toApiError,
  uploadBaseline,
  uploadPostPhoto,
  type ApiErrorKind,
  type ApiErrorReason,
  type BaselinePhoto,
  type ConflictReason,
  type Meal,
  type MealDetail,
  type MealOrderSummary,
  type MetaResponse,
  type PhotoStatusChangedEvent,
  type PostPhotoAccepted,
  type RecordStatus,
  type Slot,
  type StaffZeroResult,
} from "./provisional";

const DATE = "2026-11-27";
/** 스텁 전의 jsdom `File`(화면이 넘기는 원본 파일과 같은 종류) */
const JsdomFile = globalThis.File;

const summary: MealOrderSummary = {
  meal_order_id: "NS03_2026-11-27_lunch",
  patient_id: "NS03",
  display_name: "환자 C",
  room: "301",
  order_status: "ordered",
  record_status: "not_recorded",
  staff_zero_reason: null,
  post_photo: null,
};

const mealDetail: MealDetail = {
  meal_plan_id: "2026-11-27_lunch_general",
  date: DATE,
  meal: "lunch",
  slots: [
    {
      slot_id: "slot_1",
      position: "아랫줄 왼쪽",
      dish_type: "rice",
      menu_name: "쌀밥",
      served_g: 210,
      energy_kcal: 315,
      protein_g: 5.5,
    },
  ],
  baseline_photo: { photo_id: "p_1", uploaded_at: "2026-11-27T11:50:00+09:00" },
  orders: [summary],
};

/** 다섯 함수를 같은 표로 돌리기 위한 엔드포인트 정의 */
interface Endpoint {
  name: string;
  method: "get" | "post";
  path: string;
  call: () => Promise<unknown>;
}

const endpoints: Endpoint[] = [
  { name: "getMeta", method: "get", path: "/api/meta", call: () => getMeta() },
  {
    name: "getMeal",
    method: "get",
    path: "/api/meals/:date/:meal",
    call: () => getMeal(DATE, "lunch"),
  },
  {
    name: "uploadBaseline",
    method: "post",
    path: "/api/meals/:date/:meal/baseline",
    call: () => uploadBaseline(DATE, "dinner", jpegBlob()),
  },
  {
    name: "uploadPostPhoto",
    method: "post",
    path: "/api/photos",
    call: () => uploadPostPhoto({ patientId: "NS03", date: DATE, meal: "lunch", blob: jpegBlob() }),
  },
  {
    name: "recordStaffZero",
    method: "post",
    path: "/api/meal-orders/:id/staff-zero",
    call: () => recordStaffZero("NS03_2026-11-27_lunch", "refused"),
  },
];

function use(endpoint: Endpoint, resolver: HttpResponseResolver): void {
  server.use(http[endpoint.method](endpoint.path, resolver));
}

describe("mealPlanId", () => {
  it("날짜·끼니로 일반식 배식 계획 ID를 만든다", () => {
    expect(mealPlanId("2026-11-27", "lunch")).toBe("2026-11-27_lunch_general");
  });
});

describe("성공 응답", () => {
  it("getMeta가 시연일을 돌려준다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.json({ demo_date: DATE })));

    await expect(getMeta()).resolves.toEqual({ demo_date: DATE });
  });

  it("getMeal이 경로에 날짜·끼니를 넣어 조회하고 끼니 상세를 돌려준다", async () => {
    let params: Record<string, unknown> = {};
    server.use(
      http.get("/api/meals/:date/:meal", (info) => {
        params = info.params;
        return HttpResponse.json(mealDetail);
      }),
    );

    await expect(getMeal(DATE, "lunch")).resolves.toEqual(mealDetail);
    expect(params).toEqual({ date: DATE, meal: "lunch" });
  });

  it("recordStaffZero가 JSON {reason}을 보내고 200 본문을 돌려준다", async () => {
    let body: unknown;
    let contentType: string | null = null;
    let params: Record<string, unknown> = {};
    const recorded = {
      meal_order_id: summary.meal_order_id,
      record_status: "recorded",
      staff_zero_reason: "not_eaten",
    };
    server.use(
      http.post("/api/meal-orders/:id/staff-zero", async (info) => {
        params = info.params;
        contentType = info.request.headers.get("content-type");
        body = await info.request.json();
        return HttpResponse.json(recorded);
      }),
    );

    await expect(recordStaffZero(summary.meal_order_id, "not_eaten")).resolves.toEqual(recorded);
    expect(params).toEqual({ id: summary.meal_order_id });
    expect(contentType).toContain("application/json");
    expect(body).toEqual({ reason: "not_eaten" });
  });
});

describe("multipart 업로드", () => {
  // jsdom `File`로는 multipart 본문이 깨지므로 이 묶음에서만 Node `File`로 바꿔 둔다(src/test/nodeFile.ts).
  useNodeFileForMultipart();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 받은 파일 항목이 보낸 JPEG 3바이트와 같은지 */
  async function expectSentFile(value: FormDataEntryValue | null | undefined): Promise<void> {
    expect(typeof value).toBe("object");
    const file = value as Blob;
    expect(file.type).toBe("image/jpeg");
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([0xff, 0xd8, 0xff]);
  }

  it("uploadBaseline이 multipart file 필드로 보내고 201 본문을 돌려준다", async () => {
    let form: FormData | undefined;
    let params: Record<string, unknown> = {};
    server.use(
      http.post("/api/meals/:date/:meal/baseline", async (info) => {
        params = info.params;
        form = await info.request.formData();
        return HttpResponse.json({ photo_id: "p_9", uploaded_at: "t" }, { status: 201 });
      }),
    );

    await expect(uploadBaseline(DATE, "dinner", jpegBlob())).resolves.toEqual({
      photo_id: "p_9",
      uploaded_at: "t",
    });
    expect(params).toEqual({ date: DATE, meal: "dinner" });
    expect([...(form?.keys() ?? [])]).toEqual(["file"]);
    await expectSentFile(form?.get("file"));
  });

  it("uploadPostPhoto가 file·patient_id·date·meal 필드로 보내고 202 본문을 돌려준다", async () => {
    let form: FormData | undefined;
    const accepted = { photo_id: "p_10", meal_order_id: summary.meal_order_id, status: "uploaded" };
    server.use(
      http.post("/api/photos", async ({ request }) => {
        form = await request.formData();
        return HttpResponse.json(accepted, { status: 202 });
      }),
    );

    const result = uploadPostPhoto({
      patientId: "NS03",
      date: DATE,
      meal: "lunch",
      blob: jpegBlob(),
    });

    await expect(result).resolves.toEqual(accepted);
    expect([...(form?.keys() ?? [])].sort()).toEqual(["date", "file", "meal", "patient_id"]);
    await expectSentFile(form?.get("file"));
    expect(form?.get("patient_id")).toBe("NS03");
    expect(form?.get("date")).toBe(DATE);
    expect(form?.get("meal")).toBe("lunch");
  });

  // Vitest jsdom 환경은 multipart 변환 중 파일 이름을 "blob"으로 바꾸므로 전송 본문 대신
  // `FormData.append`에 넘긴 이름을 확인한다.
  it.each([
    ["JPEG는 photo.jpg", jpegBlob, "photo.jpg"],
    ["그 밖의 형식은 photo", () => new Blob(["x"], { type: "image/heic" }), "photo"],
  ])("업로드 파일 이름: %s (원래 파일 이름은 보내지 않는다)", async (_label, makeBlob, name) => {
    server.use(
      http.post("/api/meals/:date/:meal/baseline", () =>
        HttpResponse.json({ photo_id: "p_9", uploaded_at: "t" }, { status: 201 }),
      ),
    );
    const append = vi.spyOn(FormData.prototype, "append");
    const blob = makeBlob();
    const named = new JsdomFile([blob], "환자_NS03_원본.heic", { type: blob.type });

    await uploadBaseline(DATE, "dinner", named);

    expect(append).toHaveBeenCalledWith("file", named, name);
  });
});

describe("apiClient 경로", () => {
  // multipart 본문을 서버 쪽에서 읽으므로 Node `File`로 바꿔 둔다(src/test/nodeFile.ts).
  useNodeFileForMultipart();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 함수 하나가 부르는 생성 클라이언트 메서드·스키마 경로·경로 인자와 MSW가 받은 요청 */
  interface ClientCase {
    fn: string;
    method: "GET" | "POST";
    schemaPath: string;
    pathParams: Record<string, string> | undefined;
    url: string;
    status: number;
    body: object;
    call: () => Promise<unknown>;
  }

  const clientCases: ClientCase[] = [
    {
      fn: "getMeta",
      method: "GET",
      schemaPath: "/api/meta",
      pathParams: undefined,
      url: "/api/meta",
      status: 200,
      body: { demo_date: DATE },
      call: () => getMeta(),
    },
    {
      fn: "getMeal",
      method: "GET",
      schemaPath: "/api/meals/{date}/{meal}",
      pathParams: { date: DATE, meal: "lunch" },
      url: `/api/meals/${DATE}/lunch`,
      status: 200,
      body: mealDetail,
      call: () => getMeal(DATE, "lunch"),
    },
    {
      fn: "uploadBaseline",
      method: "POST",
      schemaPath: "/api/meals/{date}/{meal}/baseline",
      pathParams: { date: DATE, meal: "dinner" },
      url: `/api/meals/${DATE}/dinner/baseline`,
      status: 201,
      body: { photo_id: "p_9", uploaded_at: "t" },
      call: () => uploadBaseline(DATE, "dinner", jpegBlob()),
    },
    {
      fn: "uploadPostPhoto",
      method: "POST",
      schemaPath: "/api/photos",
      pathParams: undefined,
      url: "/api/photos",
      status: 202,
      body: { photo_id: "p_10", meal_order_id: summary.meal_order_id, status: "queued" },
      call: () =>
        uploadPostPhoto({ patientId: "NS03", date: DATE, meal: "lunch", blob: jpegBlob() }),
    },
    {
      fn: "recordStaffZero",
      method: "POST",
      schemaPath: "/api/meal-orders/{meal_order_id}/staff-zero",
      pathParams: { meal_order_id: "a b/c" },
      url: "/api/meal-orders/a%20b%2Fc/staff-zero",
      status: 200,
      body: { meal_order_id: "a b/c", record_status: "recorded", staff_zero_reason: "refused" },
      call: () => recordStaffZero("a b/c", "refused"),
    },
  ];

  it.each(clientCases)(
    "$fn이 apiClient.$method($schemaPath)로 요청한다",
    async ({ method, schemaPath, pathParams, url, status, body, call }) => {
      const clientMethod = vi.spyOn(apiClient, method);
      let seen: { method: string; pathname: string } | undefined;
      server.use(
        http.all("/api/*", ({ request }) => {
          const { pathname } = new URL(request.url);
          seen = { method: request.method, pathname };
          return HttpResponse.json(body, { status });
        }),
      );

      await expect(call()).resolves.toEqual(body);

      expect(clientMethod).toHaveBeenCalledTimes(1);
      const [calledPath, init] = clientMethod.mock.calls[0] as unknown as [
        string,
        { params?: unknown },
      ];
      expect(calledPath).toBe(schemaPath);
      expect(init.params).toEqual(pathParams === undefined ? undefined : { path: pathParams });
      expect(seen).toEqual({ method, pathname: url });
    },
  );

  it("uploadPostPhoto multipart 필드가 생성 스키마의 본문 필드와 같다", async () => {
    let fields: string[] = [];
    server.use(
      http.post("/api/photos", async ({ request }) => {
        fields = [...(await request.formData()).keys()].sort();
        return HttpResponse.json(
          { photo_id: "p_10", meal_order_id: summary.meal_order_id, status: "queued" },
          { status: 202 },
        );
      }),
    );

    await uploadPostPhoto({ patientId: "NS03", date: DATE, meal: "lunch", blob: jpegBlob() });

    const schemaFields: (keyof components["schemas"]["Body_upload_post_photo_api_photos_post"])[] =
      ["date", "file", "meal", "patient_id"];
    expect(fields).toEqual(schemaFields);
  });
});

describe("생성 타입 별칭", () => {
  it("응답 타입이 생성 스키마 타입과 같다", () => {
    type Schemas = components["schemas"];
    expectTypeOf<MetaResponse>().toEqualTypeOf<Schemas["MetaOut"]>();
    expectTypeOf<MealDetail>().toEqualTypeOf<Schemas["MealDetailOut"]>();
    expectTypeOf<MealOrderSummary>().toEqualTypeOf<Schemas["MealOrderSummaryOut"]>();
    expectTypeOf<Slot>().toEqualTypeOf<Schemas["SlotOut"]>();
    expectTypeOf<BaselinePhoto>().toEqualTypeOf<Schemas["BaselineAccepted"]>();
    expectTypeOf<PostPhotoAccepted>().toEqualTypeOf<Schemas["PostPhotoAccepted"]>();
    expectTypeOf<StaffZeroResult>().toEqualTypeOf<Schemas["StaffZeroResult"]>();
    expectTypeOf<Meal>().toEqualTypeOf<Schemas["MealType"]>();
    expectTypeOf<RecordStatus>().toEqualTypeOf<Schemas["RecordStatus"]>();
  });
});

describe("상태 코드별 오류 분류", () => {
  const statusCases: [number, ApiErrorKind][] = [
    [404, "not_found"],
    [409, "conflict"],
    [413, "too_large"],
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

      it("실패 응답 본문을 읽다 끊겨도 상태 코드로 분류한다", async () => {
        // MSW는 끊긴 본문을 상태 코드와 함께 넘기지 못하므로 `fetch`가 직접 그런 응답을 돌려주게 한다
        const broken = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("본문 끊김"));
          },
        });
        const fetchSpy = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue(new Response(broken, { status: 409 }));

        try {
          await expectApiError(endpoint.call(), "conflict", 409);
          expect(fetchSpy).toHaveBeenCalledTimes(1);
        } finally {
          fetchSpy.mockRestore();
        }
      });
    });
  }

  it("표에 없는 상태 코드(400·503)는 server로 분류하고 상태 코드를 남긴다", async () => {
    server.use(http.get("/api/meta", () => new HttpResponse(null, { status: 400 })));
    await expectApiError(getMeta(), "server", 400);

    server.use(http.get("/api/meta", () => new HttpResponse(null, { status: 503 })));
    await expectApiError(getMeta(), "server", 503);
  });

  it("detail 문구가 달라도 상태 코드로만 분류한다", async () => {
    server.use(
      http.get("/api/meals/:date/:meal", () =>
        HttpResponse.json({ detail: "conflict" }, { status: 404 }),
      ),
    );

    await expectApiError(getMeal(DATE, "lunch"), "not_found", 404);
  });
});

describe("응답 본문 검증", () => {
  it("성공 응답이 JSON이 아니면 server로 던진다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.text("<html>")));

    await expectApiError(getMeta(), "server", 200);
  });

  it("성공 응답에 계약 필드가 없으면 server로 던진다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.json({ date: DATE })));

    await expectApiError(getMeta(), "server", 200);
  });

  it.each([
    ["orders가 null", { orders: null }],
    ["slots가 객체", { slots: {} }],
  ])("getMeal 응답의 배열 필드가 배열이 아니면(%s) server로 던진다", async (_label, patch) => {
    server.use(
      http.get("/api/meals/:date/:meal", () => HttpResponse.json({ ...mealDetail, ...patch })),
    );

    await expectApiError(getMeal(DATE, "lunch"), "server", 200);
  });

  for (const endpoint of endpoints) {
    it.each([
      ["필수 필드가 없는 객체", {}],
      ["배열", []],
      ["문자열", "ok"],
    ])(`${endpoint.name} 성공 응답이 %s이면 server로 던진다`, async (_label, payload) => {
      use(endpoint, () => HttpResponse.json(payload));

      await expectApiError(endpoint.call(), "server", 200);
    });
  }

  it("성공 응답이 객체가 아니면 server로 던진다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.json(null)));

    await expectApiError(getMeta(), "server", 200);
  });
});

describe("getMeal 취소", () => {
  it("이미 취소된 signal이면 ApiError가 아니라 AbortError를 그대로 던진다", async () => {
    server.use(http.get("/api/meals/:date/:meal", () => HttpResponse.json(mealDetail)));
    const controller = new AbortController();
    controller.abort();

    const error = await getMeal(DATE, "lunch", { signal: controller.signal }).catch(
      (err: unknown) => err,
    );

    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ name: "AbortError" });
  });

  it("응답을 기다리는 중에 취소하면 AbortError를 그대로 던진다", async () => {
    server.use(http.get("/api/meals/:date/:meal", () => delay("infinite")));
    const controller = new AbortController();

    const pending = getMeal(DATE, "lunch", { signal: controller.signal }).catch(
      (err: unknown) => err,
    );
    controller.abort();

    await expect(pending).resolves.toMatchObject({ name: "AbortError" });
  });

  it("본문을 읽는 중에 취소하면 AbortError를 그대로 던진다", async () => {
    // 첫 청크만 보내고 닫지 않는 스트림: 응답 헤더는 도착하지만 JSON 읽기가 끝나지 않는다
    const openBody = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode("{"));
      },
    });
    server.use(
      http.get(
        "/api/meals/:date/:meal",
        () => new HttpResponse(openBody, { headers: { "Content-Type": "application/json" } }),
      ),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();

    const pending = getMeal(DATE, "lunch", { signal: controller.signal }).catch(
      (err: unknown) => err,
    );
    // `fetch`가 Response로 끝났다 = 헤더가 도착했다. 이 뒤의 취소는 본문 읽기(readBody)에서만 드러난다
    const response = await fetchSpy.mock.results[0]?.value;
    expect(response).toBeInstanceOf(Response);
    controller.abort();

    const error = await pending;
    fetchSpy.mockRestore();
    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ name: "AbortError" });
  });

  it("이미 취소된 signal이면 요청이 서버에 닿지 않는다", async () => {
    let reached = false;
    server.use(
      http.get("/api/meals/:date/:meal", () => {
        reached = true;
        return HttpResponse.json(mealDetail);
      }),
    );
    const controller = new AbortController();
    controller.abort();

    await getMeal(DATE, "lunch", { signal: controller.signal }).catch(() => undefined);

    expect(reached).toBe(false);
  });

  it("응답을 기다리는 중에 취소하면 서버가 받은 요청도 끊긴다", async () => {
    let serverSignal: AbortSignal | undefined;
    let arrived!: () => void;
    const requestArrived = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    server.use(
      http.get("/api/meals/:date/:meal", async ({ request }) => {
        serverSignal = request.signal;
        arrived();
        await delay("infinite");
        return HttpResponse.json(mealDetail);
      }),
    );
    const controller = new AbortController();

    const pending = getMeal(DATE, "lunch", { signal: controller.signal }).catch(
      (err: unknown) => err,
    );
    await requestArrived;
    expect(serverSignal?.aborted).toBe(false);
    controller.abort();

    await expect(pending).resolves.toMatchObject({ name: "AbortError" });
    expect(serverSignal?.aborted).toBe(true);
  });

  it("취소되지 않은 signal은 조회를 그대로 진행한다", async () => {
    server.use(http.get("/api/meals/:date/:meal", () => HttpResponse.json(mealDetail)));

    const result = getMeal(DATE, "lunch", { signal: new AbortController().signal });

    await expect(result).resolves.toEqual(mealDetail);
  });
});

describe("경로 조각 검증", () => {
  // `.`·`..`은 URL 정규화로 경로를 위로 올리므로 요청을 보내지 않고 막는다.
  // 요청이 나가면 상태 코드가 붙은 오류나 처리되지 않은 요청 오류로 드러난다.
  it.each([".", ".."])("조각이 %s이면 요청 없이 invalid로 막는다", async (bad) => {
    await expectApiError(getMeal(bad, "lunch"), "invalid", undefined);
    await expectApiError(getMeal(DATE, bad as Meal), "invalid", undefined);
    await expectApiError(uploadBaseline(bad, "dinner", jpegBlob()), "invalid", undefined);
    await expectApiError(recordStaffZero(bad, "refused"), "invalid", undefined);
  });

  it("점이 들어 있어도 . 또는 ..이 아니면 인코딩해 보낸다", async () => {
    let id: unknown;
    server.use(
      http.post("/api/meal-orders/:id/staff-zero", ({ params }) => {
        id = params.id;
        return HttpResponse.json({
          meal_order_id: "a..b",
          record_status: "recorded",
          staff_zero_reason: "refused",
        });
      }),
    );

    await recordStaffZero("a..b", "refused");

    expect(id).toBe("a..b");
  });
});

describe("ApiError", () => {
  it("Error를 상속하고 kind·status를 담는다", () => {
    const error = new ApiError("conflict", 409);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ApiError");
    expect(error.kind).toBe("conflict");
    expect(error.status).toBe(409);
  });
});

describe("toApiError", () => {
  it("ApiError면 그대로 돌려준다", () => {
    const error = new ApiError("conflict", 409);

    expect(toApiError(error)).toBe(error);
  });

  it("ApiError가 아니면 server로 감싸고 원인을 남긴다", () => {
    const cause = new TypeError("boom");
    const error = toApiError(cause);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.kind).toBe("server");
    expect(error.cause).toBe(cause);
  });
});

describe("PhotoStatusChangedEvent", () => {
  it("완료 이벤트에 outcome을 담을 수 있고 없어도 된다", () => {
    const done: PhotoStatusChangedEvent = {
      photo_id: "p_81",
      patient_id: "NS07",
      meal_plan_id: "2026-11-27_lunch_general",
      meal_order_id: "NS07_2026-11-27_lunch",
      status: "done",
      stage: "alert",
      outcome: "warning_raised",
      at: "2026-11-27T12:31:05+09:00",
    };
    const withoutOutcome: PhotoStatusChangedEvent = { ...done, outcome: undefined };

    expectTypeOf<NonNullable<PhotoStatusChangedEvent["outcome"]>>().toEqualTypeOf<
      "no_change" | "alert_changed" | "warning_raised"
    >();
    expect(done.outcome).toBe("warning_raised");
    expect(withoutOutcome.outcome).toBeUndefined();
  });
});

describe("타입 호환", () => {
  it("MealOrderSummary를 OrderStatusInput 매개변수에 넘길 수 있다", () => {
    expectTypeOf<MealOrderSummary>().toExtend<OrderStatusInput>();
    // 할당문으로도 확인한다(pnpm typecheck가 검사한다).
    const input: OrderStatusInput = summary;

    expect(orderBadge(input).kind).toBe("not_recorded");
    expect(orderBadge(summary).kind).toBe("not_recorded");
  });
});

describe("ApiError reason", () => {
  it("기존 생성자 호출은 reason이 없다", () => {
    const cause = new Error("원인");
    const error = new ApiError("conflict", 409, { cause });

    expect(error.reason).toBeUndefined();
    expect(error.cause).toBe(cause);
    expect(error.message).toBe("API 오류: conflict (HTTP 409)");
  });

  it("options로 reason을 받아 담는다", () => {
    const error = new ApiError("conflict", 409, { reason: "not_editable" });

    expect(error.reason).toBe("not_editable");
    expect(error.kind).toBe("conflict");
    expect(error.status).toBe(409);
  });

  it("추천 카드 원인 타입은 stale·not_editable 두 값이다", () => {
    expectTypeOf<ConflictReason>().toEqualTypeOf<"stale" | "not_editable">();
  });

  it("reason 타입은 추천 카드 원인에 대화 질문의 thread_busy·shutting_down을 더한 것이다", () => {
    expectTypeOf<ApiErrorReason>().toEqualTypeOf<
      ConflictReason | "thread_busy" | "shutting_down"
    >();
    expectTypeOf<ApiError["reason"]>().toEqualTypeOf<ApiErrorReason | undefined>();
  });

  it("options로 대화 질문 원인도 받아 담는다", () => {
    const error = new ApiError("server", 503, { reason: "shutting_down" });

    expect(error).toMatchObject({ kind: "server", status: 503, reason: "shutting_down" });
  });
});

describe("공용 요청 도우미 export", () => {
  /** reason 미들웨어를 붙여 GET /api/meta를 부른다 */
  function callWithReason(): Promise<Response> {
    return send(() => apiClient.GET("/api/meta", { ...REASON_CALL_OPTIONS }));
  }

  it("send·readBody·CALL_OPTIONS로 호출하고 본문을 읽는다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.json({ demo_date: DATE })));

    const response = await send(() => apiClient.GET("/api/meta", { ...CALL_OPTIONS }));

    await expect(readBody<MetaResponse>(response, ["demo_date"])).resolves.toEqual({
      demo_date: DATE,
    });
  });

  it("CALL_OPTIONS의 미들웨어는 409 detail을 reason에 담지 않는다", async () => {
    server.use(
      http.get("/api/meta", () => HttpResponse.json({ detail: "stale" }, { status: 409 })),
    );

    const error = await send(() => apiClient.GET("/api/meta", { ...CALL_OPTIONS })).catch(
      (err: unknown) => err,
    );

    expect(error).toMatchObject({ kind: "conflict", status: 409 });
    expect((error as ApiError).reason).toBeUndefined();
  });

  it("segment는 . ·..이 아닌 값을 그대로 돌려준다", () => {
    expect(segment("NS03")).toBe("NS03");
  });

  it.each([".", ".."])("segment는 %s을 invalid ApiError로 막는다", (bad) => {
    let error: unknown;
    try {
      segment(bad);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: "invalid" });
  });

  it.each(["stale", "not_editable"] as const)(
    "rejectFailedResponseWithReason은 409 detail %s를 reason에 담는다",
    async (detail) => {
      server.use(http.get("/api/meta", () => HttpResponse.json({ detail }, { status: 409 })));

      const error = await callWithReason().catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ kind: "conflict", status: 409, reason: detail });
    },
  );

  it.each([
    ["그 밖의 문자열", () => HttpResponse.json({ detail: "busy" }, { status: 409 })],
    [
      "대화 질문 원인 thread_busy",
      () => HttpResponse.json({ detail: "thread_busy" }, { status: 409 }),
    ],
    ["깨진 JSON", () => HttpResponse.text("{", { status: 409 })],
  ])("rejectFailedResponseWithReason은 %s이면 reason 없이 conflict다", async (_label, resolver) => {
    server.use(http.get("/api/meta", resolver));

    const error = await callWithReason().catch((err: unknown) => err);

    expect(error).toMatchObject({ kind: "conflict", status: 409 });
    expect((error as ApiError).reason).toBeUndefined();
  });

  it("rejectFailedResponseWithReason은 409가 아닌 실패를 상태 코드로 분류한다", async () => {
    server.use(
      http.get("/api/meta", () => HttpResponse.json({ detail: "stale" }, { status: 404 })),
    );

    const error = await callWithReason().catch((err: unknown) => err);

    expect(error).toMatchObject({ kind: "not_found", status: 404 });
    expect((error as ApiError).reason).toBeUndefined();
  });

  it("rejectFailedResponseWithReason은 성공 응답을 그대로 넘긴다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.json({ demo_date: DATE })));

    const response = await callWithReason();

    await expect(readBody<MetaResponse>(response, ["demo_date"])).resolves.toEqual({
      demo_date: DATE,
    });
  });
});

describe("rejectFailedResponseWithReasons", () => {
  const chatReasons = rejectFailedResponseWithReasons({
    409: ["thread_busy"],
    503: ["shutting_down"],
  });

  /** 상태 코드별 허용 원인 미들웨어를 붙여 GET /api/meta를 부른다 */
  function callWithReasons(signal?: AbortSignal): Promise<Response> {
    return send(
      () => apiClient.GET("/api/meta", { signal, parseAs: "stream", middleware: [chatReasons] }),
      signal,
    );
  }

  it.each([
    [409, "conflict", "thread_busy"],
    [503, "server", "shutting_down"],
  ] as const)("%i 본문 detail이 허용 원인이면 reason에 담는다", async (status, kind, detail) => {
    server.use(http.get("/api/meta", () => HttpResponse.json({ detail }, { status })));

    const error = await expectApiError(callWithReasons(), kind, status);

    expect(error.reason).toBe(detail);
  });

  it.each([
    [
      "다른 상태 코드의 원인",
      409,
      "conflict",
      () => HttpResponse.json({ detail: "shutting_down" }, { status: 409 }),
    ],
    [
      "추천 카드 원인",
      409,
      "conflict",
      () => HttpResponse.json({ detail: "stale" }, { status: 409 }),
    ],
    ["detail 없음", 503, "server", () => HttpResponse.json({}, { status: 503 })],
    ["깨진 본문", 503, "server", () => HttpResponse.text("{", { status: 503 })],
    [
      "허용 원인이 없는 상태 코드",
      404,
      "not_found",
      () => HttpResponse.json({ detail: "thread_busy" }, { status: 404 }),
    ],
  ] as const)("%s이면 reason 없이 상태 코드로 분류한다", async (_label, status, kind, resolver) => {
    server.use(http.get("/api/meta", resolver));

    const error = await expectApiError(callWithReasons(), kind, status);

    expect(error.reason).toBeUndefined();
  });

  /** 409 헤더는 바로 보내고 본문은 원인 문자열을 닫기 전에서 붙잡아 둔 뒤, 본문 읽기 중에 취소한다 */
  function abortDuringErrorBody(abortReason?: unknown): Promise<unknown> {
    server.use(
      http.get(
        "/api/meta",
        () =>
          new HttpResponse(openBody('{"detail":"thread_busy'), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const controller = new AbortController();
    return abortAfterHeaders(() => callWithReasons(controller.signal), controller, abortReason);
  }

  it("오류 본문을 읽는 중에 취소하면 원인 없는 ApiError가 아니라 AbortError를 던진다", async () => {
    expectAbortError(await abortDuringErrorBody());
  });

  it("AbortError가 아닌 사유로 취소해도 오류 본문 읽기 실패를 원인 없는 ApiError로 바꾸지 않는다", async () => {
    const abortReason = new Error("화면 이탈");

    const error = await abortDuringErrorBody(abortReason);

    expect(error).not.toBeInstanceOf(ApiError);
    expect(error).toBe(abortReason);
  });

  it("성공 응답을 그대로 넘긴다", async () => {
    server.use(http.get("/api/meta", () => HttpResponse.json({ demo_date: DATE })));

    const response = await callWithReasons();

    await expect(readBody<MetaResponse>(response, ["demo_date"])).resolves.toEqual({
      demo_date: DATE,
    });
  });
});

describe("isOutcomeUnknown", () => {
  it.each([
    ["연결 오류", new ApiError("network")],
    ["상태 없는 server", new ApiError("server")],
    ["500", new ApiError("server", 500)],
    ["503", new ApiError("server", 503)],
    ["2xx 본문 형식 오류", new ApiError("server", 201)],
  ])("결과를 모르는 실패: %s", (_label, error) => {
    expect(isOutcomeUnknown(error)).toBe(true);
  });

  it.each([
    ["400", new ApiError("server", 400)],
    ["429", new ApiError("server", 429)],
    ["404", new ApiError("not_found", 404)],
    ["409", new ApiError("conflict", 409)],
    ["413", new ApiError("too_large", 413)],
    ["422", new ApiError("invalid", 422)],
  ])("서버가 거절한 실패: %s", (_label, error) => {
    expect(isOutcomeUnknown(error)).toBe(false);
  });
});
