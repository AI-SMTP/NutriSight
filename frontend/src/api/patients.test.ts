// 환자·추천·처방 호출(patients.ts) 테스트. 공용 MSW 서버에 테스트마다 핸들러를 얹는다(얹은 핸들러가
// 기본 모의 핸들러보다 먼저 응답한다).
import { delay, http, HttpResponse, type HttpResponseResolver } from "msw";

import { server } from "../mocks/server";
import { expectApiError } from "../test/apiError";
import type { components } from "./generated/schema";
import {
  confirmRecommendation,
  createPrescription,
  getAlert,
  getIntakeTrend,
  getPatient,
  getRecommendation,
  listPatients,
  listPrescriptions,
  patchRecommendation,
  regenerateRecommendation,
  type AddedBy,
  type Alert,
  type AlertLevel,
  type DailyIntake,
  type IntakeTrend,
  type ItemInput,
  type ModifiedBy,
  type PatientDetail,
  type PatientListItem,
  type Prescription,
  type PrescriptionType,
  type Recommendation,
  type RecommendationItem,
} from "./patients";
import { ApiError, type ApiErrorKind } from "./provisional";

type Schemas = components["schemas"];

const PATIENT_ID = "NS03";
const REC_ID = "rec_1";
const UPDATED_AT = "2026-11-27T12:40:00+09:00";

const patientListItem: PatientListItem = {
  patient_id: PATIENT_ID,
  display_name: "환자 C",
  room: "301",
  alert_level: "warning",
  alert_nutrients: ["protein"],
};

const patientDetail: PatientDetail = {
  patient_id: PATIENT_ID,
  display_name: "환자 C",
  room: "301",
  age: 82,
  sex: "female",
  height_cm: 152,
  bmi: 19.5,
  latest_weight: { measured_on: "2026-11-20", weight_kg: 45 },
  weight_change_30d: { kg: -1.2, pct: -2.6 },
  conditions: ["고혈압"],
  ckd_dialysis: "없음",
  diet_restrictions: "없음",
  assessments: [],
  target: { energy_kcal: 1500, protein_g: 60, source: "team_set", effective_from: null },
};

const dailyIntake: DailyIntake = {
  date: "2026-11-27",
  energy_kcal: 900,
  protein_g: 30,
  energy_pct: 60,
  protein_pct: 50,
  recorded_meals: 3,
  unrecorded_meals: 0,
  npo_meals: 0,
  target: { energy_kcal: 1500, protein_g: 60, source: "team_set" },
};

const intakeTrend: IntakeTrend = {
  patient_id: PATIENT_ID,
  period_start: "2026-11-14",
  period_end: "2026-11-27",
  days: [dailyIntake],
  prescriptions: [{ prescription_id: "rx_1", confirmed_at: "2026-11-20T10:00:00+09:00" }],
};

const alert: Alert = {
  alert_id: "al_1",
  evaluated_at: "2026-11-27T12:31:00+09:00",
  level: "warning",
  nutrients: ["protein"],
  period_start: "2026-11-25",
  period_end: "2026-11-27",
  evidence: [{ nutrient: "protein", avg_pct: 48, low_days_streak: 3 }],
  unrecorded_meals: 0,
};

const item: RecommendationItem = {
  item_id: "fortify",
  type: "food_fortification",
  title: "식사 강화 7일",
  detail: "",
  duration_days: 7,
  review_date: null,
  added_by: "agent",
  evidence: [{ doc_id: "doc_1", section: "2.1" }],
};

const recommendation: Recommendation = {
  recommendation_id: REC_ID,
  patient_id: PATIENT_ID,
  alert_id: "al_1",
  status: "active",
  items: [item],
  cautions: [],
  thread_id: null,
  last_modified_by: "agent",
  created_at: "2026-11-27T12:32:00+09:00",
  updated_at: UPDATED_AT,
};

const itemInput: ItemInput = {
  item_id: "fortify",
  type: "food_fortification",
  title: "식사 강화 5일",
  detail: "",
  duration_days: 5,
  review_date: null,
};

const prescription: Prescription = {
  prescription_id: "rx_2",
  patient_id: PATIENT_ID,
  recommendation_id: REC_ID,
  status: "confirmed",
  confirmed_at: "2026-11-27T12:50:00+09:00",
  items: [item],
};

/** 열 함수를 같은 표로 돌리기 위한 엔드포인트 정의 */
interface Endpoint {
  name: string;
  method: "get" | "post" | "patch";
  path: string;
  status: number;
  body: unknown;
  call: () => Promise<unknown>;
}

const endpoints: Endpoint[] = [
  {
    name: "listPatients",
    method: "get",
    path: "/api/patients",
    status: 200,
    body: [patientListItem],
    call: () => listPatients(),
  },
  {
    name: "getPatient",
    method: "get",
    path: "/api/patients/:id",
    status: 200,
    body: patientDetail,
    call: () => getPatient(PATIENT_ID),
  },
  {
    name: "getIntakeTrend",
    method: "get",
    path: "/api/patients/:id/intake",
    status: 200,
    body: intakeTrend,
    call: () => getIntakeTrend(PATIENT_ID),
  },
  {
    name: "getAlert",
    method: "get",
    path: "/api/patients/:id/alert",
    status: 200,
    body: alert,
    call: () => getAlert(PATIENT_ID),
  },
  {
    name: "getRecommendation",
    method: "get",
    path: "/api/patients/:id/recommendation",
    status: 200,
    body: recommendation,
    call: () => getRecommendation(PATIENT_ID),
  },
  {
    name: "patchRecommendation",
    method: "patch",
    path: "/api/recommendations/:id",
    status: 200,
    body: recommendation,
    call: () => patchRecommendation(REC_ID, [itemInput], UPDATED_AT),
  },
  {
    name: "confirmRecommendation",
    method: "post",
    path: "/api/recommendations/:id/confirm",
    status: 201,
    body: prescription,
    call: () => confirmRecommendation(REC_ID, ["fortify"], UPDATED_AT),
  },
  {
    name: "regenerateRecommendation",
    method: "post",
    path: "/api/patients/:id/recommendation/regenerate",
    status: 201,
    body: recommendation,
    call: () => regenerateRecommendation(PATIENT_ID),
  },
  {
    name: "createPrescription",
    method: "post",
    path: "/api/patients/:id/prescriptions",
    status: 201,
    body: prescription,
    call: () => createPrescription(PATIENT_ID, [itemInput]),
  },
  {
    name: "listPrescriptions",
    method: "get",
    path: "/api/patients/:id/prescriptions",
    status: 200,
    body: [prescription],
    call: () => listPrescriptions(PATIENT_ID),
  },
];

function use(endpoint: Endpoint, resolver: HttpResponseResolver): void {
  server.use(http[endpoint.method](endpoint.path, resolver));
}

/** 요청 하나의 메서드·경로·쿼리·본문 */
interface SeenRequest {
  method: string;
  pathname: string;
  search: string;
  body: unknown;
}

/** 모든 `/api/*` 요청을 기록하고 `body`·`status`로 응답하는 핸들러를 얹는다 */
function recordRequests(status: number, body: unknown): SeenRequest[] {
  const seen: SeenRequest[] = [];
  server.use(
    http.all("/api/*", async ({ request }) => {
      const url = new URL(request.url);
      const text = await request.text();
      seen.push({
        method: request.method,
        pathname: url.pathname,
        search: url.search,
        body: text === "" ? undefined : JSON.parse(text),
      });
      return HttpResponse.json(body as object, { status });
    }),
  );
  return seen;
}

describe("성공 응답과 요청 형태", () => {
  const cases: {
    name: string;
    status: number;
    body: unknown;
    call: () => Promise<unknown>;
    expected: Omit<SeenRequest, "body"> & { body?: unknown };
  }[] = [
    {
      name: "listPatients",
      status: 200,
      body: [patientListItem],
      call: () => listPatients(),
      expected: { method: "GET", pathname: "/api/patients", search: "" },
    },
    {
      name: "getPatient",
      status: 200,
      body: patientDetail,
      call: () => getPatient(PATIENT_ID),
      expected: { method: "GET", pathname: "/api/patients/NS03", search: "" },
    },
    {
      name: "getIntakeTrend(기본 14일)",
      status: 200,
      body: intakeTrend,
      call: () => getIntakeTrend(PATIENT_ID),
      expected: { method: "GET", pathname: "/api/patients/NS03/intake", search: "?days=14" },
    },
    {
      name: "getIntakeTrend(30일)",
      status: 200,
      body: intakeTrend,
      call: () => getIntakeTrend(PATIENT_ID, 30),
      expected: { method: "GET", pathname: "/api/patients/NS03/intake", search: "?days=30" },
    },
    {
      name: "getAlert",
      status: 200,
      body: alert,
      call: () => getAlert(PATIENT_ID),
      expected: { method: "GET", pathname: "/api/patients/NS03/alert", search: "" },
    },
    {
      name: "getRecommendation",
      status: 200,
      body: recommendation,
      call: () => getRecommendation(PATIENT_ID),
      expected: { method: "GET", pathname: "/api/patients/NS03/recommendation", search: "" },
    },
    {
      name: "patchRecommendation",
      status: 200,
      body: recommendation,
      call: () => patchRecommendation(REC_ID, [itemInput], UPDATED_AT),
      expected: {
        method: "PATCH",
        pathname: "/api/recommendations/rec_1",
        search: "",
        body: { items: [itemInput], expected_updated_at: UPDATED_AT },
      },
    },
    {
      name: "confirmRecommendation",
      status: 201,
      body: prescription,
      call: () => confirmRecommendation(REC_ID, ["fortify", "review"], UPDATED_AT),
      expected: {
        method: "POST",
        pathname: "/api/recommendations/rec_1/confirm",
        search: "",
        body: { item_ids: ["fortify", "review"], expected_updated_at: UPDATED_AT },
      },
    },
    {
      name: "regenerateRecommendation",
      status: 201,
      body: recommendation,
      call: () => regenerateRecommendation(PATIENT_ID),
      expected: {
        method: "POST",
        pathname: "/api/patients/NS03/recommendation/regenerate",
        search: "",
      },
    },
    {
      name: "createPrescription",
      status: 201,
      body: prescription,
      call: () => createPrescription(PATIENT_ID, [itemInput]),
      expected: {
        method: "POST",
        pathname: "/api/patients/NS03/prescriptions",
        search: "",
        body: { items: [itemInput] },
      },
    },
    {
      name: "listPrescriptions",
      status: 200,
      body: [prescription],
      call: () => listPrescriptions(PATIENT_ID),
      expected: { method: "GET", pathname: "/api/patients/NS03/prescriptions", search: "" },
    },
  ];

  it.each(cases)(
    "$name이 정해진 경로로 요청하고 응답 본문을 돌려준다",
    async ({ status, body, call, expected }) => {
      const seen = recordRequests(status, body);

      await expect(call()).resolves.toEqual(body);

      expect(seen).toEqual([{ body: undefined, ...expected }]);
    },
  );

  it("경로 조각을 인코딩해 보낸다", async () => {
    const seen = recordRequests(200, patientDetail);

    await getPatient("a b/c");

    expect(seen[0]?.pathname).toBe("/api/patients/a%20b%2Fc");
  });

  it("JSON 본문 요청에 Content-Type: application/json을 붙인다", async () => {
    let contentType: string | null = null;
    server.use(
      http.patch("/api/recommendations/:id", ({ request }) => {
        contentType = request.headers.get("content-type");
        return HttpResponse.json(recommendation);
      }),
    );

    await patchRecommendation(REC_ID, [itemInput], UPDATED_AT);

    expect(contentType).toContain("application/json");
  });
});

describe("null 응답", () => {
  it("getAlert가 200 본문 null을 null로 돌려준다", async () => {
    server.use(http.get("/api/patients/:id/alert", () => HttpResponse.json(null)));

    await expect(getAlert(PATIENT_ID)).resolves.toBeNull();
  });

  it("getRecommendation이 200 본문 null을 null로 돌려준다", async () => {
    server.use(http.get("/api/patients/:id/recommendation", () => HttpResponse.json(null)));

    await expect(getRecommendation(PATIENT_ID)).resolves.toBeNull();
  });

  it.each([
    ["getPatient", "/api/patients/:id", () => getPatient(PATIENT_ID)],
    ["getIntakeTrend", "/api/patients/:id/intake", () => getIntakeTrend(PATIENT_ID)],
  ] as const)("%s는 null 본문을 server로 던진다", async (_name, path, call) => {
    server.use(http.get(path, () => HttpResponse.json(null)));

    await expectApiError(call(), "server", 200);
  });
});

describe("응답 본문 검증", () => {
  it.each([
    ["listPatients 응답이 객체", "/api/patients", {}, () => listPatients()],
    [
      "listPrescriptions 응답이 null",
      "/api/patients/:id/prescriptions",
      null,
      () => listPrescriptions(PATIENT_ID),
    ],
    [
      "listPrescriptions 원소가 null",
      "/api/patients/:id/prescriptions",
      [null],
      () => listPrescriptions(PATIENT_ID),
    ],
    [
      "listPrescriptions 원소의 items가 객체",
      "/api/patients/:id/prescriptions",
      [{ ...prescription, items: {} }],
      () => listPrescriptions(PATIENT_ID),
    ],
    [
      "getIntakeTrend의 days가 null",
      "/api/patients/:id/intake",
      { ...intakeTrend, days: null },
      () => getIntakeTrend(PATIENT_ID),
    ],
    [
      "getIntakeTrend의 prescriptions가 객체",
      "/api/patients/:id/intake",
      { ...intakeTrend, prescriptions: {} },
      () => getIntakeTrend(PATIENT_ID),
    ],
    [
      "getRecommendation의 items가 null",
      "/api/patients/:id/recommendation",
      { ...recommendation, items: null },
      () => getRecommendation(PATIENT_ID),
    ],
  ] as const)("배열 필드가 배열이 아니면(%s) server로 던진다", async (_label, path, body, call) => {
    server.use(http.get(path, () => HttpResponse.json(body)));

    await expectApiError(call(), "server", 200);
  });

  it.each([
    [
      "patchRecommendation",
      "patch",
      "/api/recommendations/:id",
      { ...recommendation, items: "x" },
      () => patchRecommendation(REC_ID, [itemInput], UPDATED_AT),
    ],
    [
      "regenerateRecommendation",
      "post",
      "/api/patients/:id/recommendation/regenerate",
      { ...recommendation, items: null },
      () => regenerateRecommendation(PATIENT_ID),
    ],
    [
      "confirmRecommendation",
      "post",
      "/api/recommendations/:id/confirm",
      { ...prescription, items: null },
      () => confirmRecommendation(REC_ID, ["fortify"], UPDATED_AT),
    ],
    [
      "createPrescription",
      "post",
      "/api/patients/:id/prescriptions",
      { ...prescription, items: {} },
      () => createPrescription(PATIENT_ID, [itemInput]),
    ],
  ] as const)(
    "%s 응답의 items가 배열이 아니면 server로 던진다",
    async (_name, method, path, body, call) => {
      server.use(http[method](path, () => HttpResponse.json(body)));

      await expectApiError(call(), "server", 200);
    },
  );

  for (const endpoint of endpoints) {
    it.each([
      ["필수 필드가 없는 객체", {}],
      ["문자열", "ok"],
    ])(`${endpoint.name} 성공 응답이 %s이면 server로 던진다`, async (_label, payload) => {
      use(endpoint, () => HttpResponse.json(payload, { status: endpoint.status }));

      await expectApiError(endpoint.call(), "server", endpoint.status);
    });

    it(`${endpoint.name} 성공 응답이 JSON이 아니면 server로 던진다`, async () => {
      use(endpoint, () => HttpResponse.text("<html>", { status: endpoint.status }));

      await expectApiError(endpoint.call(), "server", endpoint.status);
    });
  }
});

describe("상태 코드별 오류 분류", () => {
  const statusCases: [number, ApiErrorKind][] = [
    [404, "not_found"],
    [409, "conflict"],
    [422, "invalid"],
    [500, "server"],
    [503, "server"],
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
    });
  }
});

describe("409 본문의 reason", () => {
  /** 이름으로 엔드포인트 정의를 찾는다 */
  function endpointNamed(name: string): Endpoint {
    const found = endpoints.find((endpoint) => endpoint.name === name);
    if (found === undefined) throw new Error(`엔드포인트 없음: ${name}`);
    return found;
  }

  const writers = ["patchRecommendation", "confirmRecommendation"].map(
    (name) => [name, endpointNamed(name)] as const,
  );

  it('409 detail = "stale"이면 patchRecommendation이 conflict·reason stale을 던진다', async () => {
    server.use(
      http.patch("/api/recommendations/:id", () =>
        HttpResponse.json({ detail: "stale" }, { status: 409 }),
      ),
    );

    const error = await expectApiError(
      patchRecommendation(REC_ID, [itemInput], UPDATED_AT),
      "conflict",
      409,
    );

    expect(error.kind).toBe("conflict");
    expect(error.status).toBe(409);
    expect(error.reason).toBe("stale");
  });

  for (const [name, endpoint] of writers) {
    describe(name, () => {
      it.each(["stale", "not_editable"] as const)(
        '409 detail = "%s"를 reason으로 담는다',
        async (detail) => {
          use(endpoint, () => HttpResponse.json({ detail }, { status: 409 }));

          const error = await expectApiError(endpoint.call(), "conflict", 409);

          expect(error).toMatchObject({ kind: "conflict", status: 409, reason: detail });
        },
      );

      it.each([
        ["그 밖의 문자열", () => HttpResponse.json({ detail: "conflict" }, { status: 409 })],
        ["문자열이 아닌 detail", () => HttpResponse.json({ detail: ["stale"] }, { status: 409 })],
        ["detail 없음", () => HttpResponse.json({}, { status: 409 })],
        ["JSON이 아닌 본문", () => HttpResponse.text("stale", { status: 409 })],
        ["JSON null", () => HttpResponse.json(null, { status: 409 })],
        ["빈 본문", () => new HttpResponse(null, { status: 409 })],
      ])("%s이면 reason 없이 conflict로 던진다", async (_label, resolver) => {
        use(endpoint, resolver);

        const error = await expectApiError(endpoint.call(), "conflict", 409);

        expect(error).toMatchObject({ kind: "conflict", status: 409 });
        expect(error.reason).toBeUndefined();
      });

      it("409 본문을 읽다 끊기면 reason 없이 conflict로 던진다", async () => {
        const broken = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("본문 끊김"));
          },
        });
        const fetchSpy = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue(new Response(broken, { status: 409 }));

        try {
          const error = await expectApiError(endpoint.call(), "conflict", 409);
          expect(error).toMatchObject({ kind: "conflict", status: 409 });
          expect(error.reason).toBeUndefined();
        } finally {
          fetchSpy.mockRestore();
        }
      });

      it("409가 아닌 실패는 본문 detail과 무관하게 상태 코드로 분류하고 reason이 없다", async () => {
        use(endpoint, () => HttpResponse.json({ detail: "stale" }, { status: 422 }));

        const error = await expectApiError(endpoint.call(), "invalid", 422);

        expect(error).toMatchObject({ kind: "invalid", status: 422 });
        expect(error.reason).toBeUndefined();
      });
    });
  }

  it("reason을 쓰지 않는 함수는 409 detail stale이어도 reason을 담지 않는다", async () => {
    server.use(
      http.post("/api/patients/:id/prescriptions", () =>
        HttpResponse.json({ detail: "stale" }, { status: 409 }),
      ),
    );

    const error = await expectApiError(
      createPrescription(PATIENT_ID, [itemInput]),
      "conflict",
      409,
    );

    expect(error).toMatchObject({ kind: "conflict", status: 409 });
    expect(error.reason).toBeUndefined();
  });
});

describe("경로 조각 검증", () => {
  it.each([".", ".."])("조각이 %s이면 요청 없이 invalid로 막는다", async (bad) => {
    await expectApiError(getPatient(bad), "invalid", undefined);
    await expectApiError(getIntakeTrend(bad), "invalid", undefined);
    await expectApiError(getAlert(bad), "invalid", undefined);
    await expectApiError(getRecommendation(bad), "invalid", undefined);
    await expectApiError(patchRecommendation(bad, [itemInput], UPDATED_AT), "invalid", undefined);
    await expectApiError(confirmRecommendation(bad, ["fortify"], UPDATED_AT), "invalid", undefined);
    await expectApiError(regenerateRecommendation(bad), "invalid", undefined);
    await expectApiError(createPrescription(bad, [itemInput]), "invalid", undefined);
    await expectApiError(listPrescriptions(bad), "invalid", undefined);
  });
});

describe("조회 취소", () => {
  const readers = [
    ["listPatients", "/api/patients", (signal: AbortSignal) => listPatients({ signal })],
    [
      "getPatient",
      "/api/patients/:id",
      (signal: AbortSignal) => getPatient(PATIENT_ID, { signal }),
    ],
    [
      "getIntakeTrend",
      "/api/patients/:id/intake",
      (signal: AbortSignal) => getIntakeTrend(PATIENT_ID, 14, { signal }),
    ],
    [
      "getAlert",
      "/api/patients/:id/alert",
      (signal: AbortSignal) => getAlert(PATIENT_ID, { signal }),
    ],
    [
      "getRecommendation",
      "/api/patients/:id/recommendation",
      (signal: AbortSignal) => getRecommendation(PATIENT_ID, { signal }),
    ],
    [
      "listPrescriptions",
      "/api/patients/:id/prescriptions",
      (signal: AbortSignal) => listPrescriptions(PATIENT_ID, { signal }),
    ],
  ] as const;

  it.each(readers)(
    "%s 응답을 기다리는 중에 취소하면 AbortError를 그대로 던진다",
    async (_name, path, call) => {
      server.use(http.get(path, () => delay("infinite")));
      const controller = new AbortController();

      const pending = call(controller.signal).catch((err: unknown) => err);
      controller.abort();

      const error = await pending;
      expect(error).not.toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ name: "AbortError" });
    },
  );

  it("본문을 읽는 중에 취소하면 AbortError를 그대로 던진다", async () => {
    const openBody = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode("{"));
      },
    });
    server.use(
      http.get(
        "/api/patients/:id/alert",
        () => new HttpResponse(openBody, { headers: { "Content-Type": "application/json" } }),
      ),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const controller = new AbortController();

    try {
      const pending = getAlert(PATIENT_ID, { signal: controller.signal }).catch(
        (err: unknown) => err,
      );
      const response = await fetchSpy.mock.results[0]?.value;
      expect(response).toBeInstanceOf(Response);
      controller.abort();

      const error = await pending;
      expect(error).not.toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ name: "AbortError" });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("생성 타입 별칭", () => {
  it("요청·응답 타입이 생성 스키마 타입과 같다", () => {
    expectTypeOf<PatientListItem>().toEqualTypeOf<Schemas["PatientListItem"]>();
    expectTypeOf<PatientDetail>().toEqualTypeOf<Schemas["PatientDetail"]>();
    expectTypeOf<IntakeTrend>().toEqualTypeOf<Schemas["IntakeTrend"]>();
    expectTypeOf<DailyIntake>().toEqualTypeOf<Schemas["DailyIntakeOut"]>();
    expectTypeOf<Alert>().toEqualTypeOf<Schemas["AlertOut"]>();
    expectTypeOf<AlertLevel>().toEqualTypeOf<Schemas["AlertLevel"]>();
    expectTypeOf<Recommendation>().toEqualTypeOf<Schemas["RecommendationOut"]>();
    expectTypeOf<RecommendationItem>().toEqualTypeOf<Schemas["ItemOut"]>();
    expectTypeOf<ItemInput>().toEqualTypeOf<Schemas["ItemInput"]>();
    expectTypeOf<Prescription>().toEqualTypeOf<Schemas["PrescriptionOut"]>();
    expectTypeOf<PrescriptionType>().toEqualTypeOf<Schemas["PrescriptionType"]>();
    expectTypeOf<AddedBy>().toEqualTypeOf<Schemas["AddedBy"]>();
    expectTypeOf<ModifiedBy>().toEqualTypeOf<Schemas["ModifiedBy"]>();
  });

  it("getAlert·getRecommendation 반환 타입이 null을 포함한다", () => {
    expectTypeOf(getAlert).returns.resolves.toEqualTypeOf<Alert | null>();
    expectTypeOf(getRecommendation).returns.resolves.toEqualTypeOf<Recommendation | null>();
  });
});
