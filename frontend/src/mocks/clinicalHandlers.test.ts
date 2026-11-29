// 환자·추천·처방 모의 핸들러 테스트. 공용 서버의 기본 핸들러를 API 호출 함수로 부른다.
// 모의 상태는 공용 설정(src/test/setup.ts)의 afterEach에서 픽스처 초기값으로 되돌아간다.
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
} from "../api/patients";
import type { SystemEvent } from "../api/systemEvents";
import { expectApiError } from "../test/apiError";
import { cardOf, NS10_CARD, newItem, PATIENT_IDS } from "../test/clinicalApi";
import { eventBus } from "./eventBus";
import { DEMO_DATE } from "./fixtures";
import { errorHandlers } from "./handlers";
import { server } from "./server";
import { mockState } from "./state";

async function ns10Card() {
  const card = await getRecommendation("NS10");
  if (!card) throw new Error("NS10 카드가 없다");
  return card;
}

/** JSON 본문 요청을 보내고 상태 코드와 본문을 돌려준다 */
async function sendJson(method: string, path: string, body: unknown) {
  const response = await fetch(`${location.origin}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

/** 409여야 하는 호출의 `ApiError.reason` */
async function conflictReason(promise: Promise<unknown>) {
  return (await expectApiError(promise, "conflict", 409)).reason;
}

/** 시스템 이벤트를 모은다. 해제는 테스트 끝에서 부른다 */
function collectEvents(): { events: SystemEvent[]; stop: () => void } {
  const events: SystemEvent[] = [];
  const stop = eventBus.subscribeSystem((event) => events.push(event));
  return { events, stop };
}

describe("GET /api/patients", () => {
  it("patient_id 순 10명이고 판정 필드는 최신 판정이다", async () => {
    const list = await listPatients();

    expect(list.map((p) => p.patient_id)).toEqual(PATIENT_IDS);
    expect(list[9]).toEqual({
      patient_id: "NS10",
      display_name: "NS10",
      room: "305호",
      alert_level: "warning",
      alert_nutrients: ["energy", "protein"],
    });
  });

  it("환자 목록 판정 필드: 덮어쓴 최신 판정과 같고, 판정 null인 NS01은 null·[]", async () => {
    const ns03 = mockState.get().clinical.alerts.NS03;
    if (!ns03) throw new Error("NS03 판정이 없다");
    mockState.reset({
      clinical: {
        alerts: {
          NS02: { ...ns03, alert_id: "alert_new", level: "warning", nutrients: ["protein"] },
          NS03: { ...ns03, level: "none", nutrients: [] },
        },
      },
    });

    const byId = new Map((await listPatients()).map((p) => [p.patient_id, p]));

    expect(byId.get("NS02")).toMatchObject({
      alert_level: "warning",
      alert_nutrients: ["protein"],
    });
    expect(byId.get("NS03")).toMatchObject({ alert_level: "none", alert_nutrients: [] });
    expect(byId.get("NS01")).toMatchObject({ alert_level: null, alert_nutrients: [] });
    await expect(getAlert("NS02")).resolves.toMatchObject({ alert_id: "alert_new" });
  });
});

describe("환자 조회 엔드포인트", () => {
  it("GET /api/patients/:id는 요약을 돌려준다", async () => {
    const detail = await getPatient("NS02");

    expect(detail).toMatchObject({
      patient_id: "NS02",
      room: "301호",
      sex: "female",
      age: 79,
      target: { energy_kcal: 1550, protein_g: 60, source: "team_set" },
    });
    expect(detail.assessments.length).toBeGreaterThan(0);
  });

  it("GET …/alert는 최신 판정, 판정이 없으면 null", async () => {
    await expect(getAlert("NS10")).resolves.toMatchObject({ level: "warning" });
    await expect(getAlert("NS01")).resolves.toBeNull();
  });

  it("GET …/recommendation은 active·failed 중 최신 카드, 없으면 null", async () => {
    await expect(getRecommendation("NS10")).resolves.toMatchObject({
      recommendation_id: NS10_CARD,
      status: "active",
    });
    await expect(getRecommendation("NS02")).resolves.toBeNull();
  });

  it("GET …/prescriptions는 confirmed_at 내림차순이다", async () => {
    await createPrescription("NS10", [newItem()]);

    const list = await listPrescriptions("NS10");

    expect(list).toHaveLength(2);
    expect(list.map((p) => p.confirmed_at)).toEqual(
      [...list.map((p) => p.confirmed_at)].sort().reverse(),
    );
    expect(list[1]?.prescription_id).toBe("rx_fx_NS10");
  });

  it.each([
    ["patient", () => getPatient("NS99")],
    ["intake", () => getIntakeTrend("NS99")],
    ["alert", () => getAlert("NS99")],
    ["recommendation", () => getRecommendation("NS99")],
    ["prescriptions", () => listPrescriptions("NS99")],
    ["regenerate", () => regenerateRecommendation("NS99")],
    ["createPrescription", () => createPrescription("NS99", [newItem()])],
    ["patchRecommendation", () => patchRecommendation("rec_nope", [], "x")],
    ["confirmRecommendation", () => confirmRecommendation("rec_nope", ["a"], "x")],
  ])("%s: 없는 대상은 404다", async (_label, call) => {
    await expectApiError(call(), "not_found", 404);
  });
});

describe("GET …/intake", () => {
  it.each<[string, string, number, string]>([
    ["생략", "", 14, "2026-11-14"],
    ["1", "?days=1", 1, DEMO_DATE],
    ["60", "?days=60", 14, "2026-09-29"],
  ])("days %s → %i행, period_start", async (_label, query, rows, start) => {
    const response = await fetch(`${location.origin}/api/patients/NS02/intake${query}`);
    const body = (await response.json()) as unknown;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ patient_id: "NS02", period_start: start, period_end: DEMO_DATE });
    const days = (body as { days: { date: string }[] }).days;
    expect(days).toHaveLength(rows);
    expect(days.at(-1)?.date).toBe(DEMO_DATE);
  });

  it.each(["0", "61", "1.5", "abc", ""])("days=%s → 422", async (value) => {
    const response = await fetch(`${location.origin}/api/patients/NS02/intake?days=${value}`);

    expect(response.status).toBe(422);
    expect(Array.isArray(((await response.json()) as { detail: unknown }).detail)).toBe(true);
  });

  it("기간 안 처방을 (confirmed_at, prescription_id) 오름차순으로 담는다", async () => {
    const created = await createPrescription("NS10", [newItem()]);

    const trend = await getIntakeTrend("NS10");

    expect(trend.prescriptions.map((p) => p.prescription_id)).toEqual([
      "rx_fx_NS10",
      created.prescription_id,
    ]);
    expect((await getIntakeTrend("NS10", 1)).prescriptions.map((p) => p.prescription_id)).toEqual([
      created.prescription_id,
    ]);
  });
});

describe("추천 카드 쓰기 엔드포인트", () => {
  it("PATCH는 200 카드를 돌려주고 recommendation.updated를 발행한다", async () => {
    const card = await ns10Card();
    const { events, stop } = collectEvents();

    const updated = await patchRecommendation(NS10_CARD, [newItem()], card.updated_at);
    stop();

    expect(updated.items).toEqual([{ ...newItem(), added_by: "doctor", evidence: [] }]);
    expect(updated.updated_at > card.updated_at).toBe(true);
    expect(events.map((e) => e.name)).toEqual(["recommendation.updated"]);
    await expect(getRecommendation("NS10")).resolves.toEqual(updated);
  });

  it("PATCH 409는 reason stale·not_editable을 담는다", async () => {
    const card = await ns10Card();

    expect(await conflictReason(patchRecommendation(NS10_CARD, [], "old"))).toBe("stale");

    await regenerateRecommendation("NS10");
    const reason = await conflictReason(patchRecommendation(NS10_CARD, [], card.updated_at));
    expect(reason).toBe("not_editable");
  });

  it("확정은 201 처방을 돌려주고 prescription.confirmed 하나만 발행한다", async () => {
    const card = await ns10Card();
    const { events, stop } = collectEvents();

    const prescription = await confirmRecommendation(
      NS10_CARD,
      ["ons", "fortify"],
      card.updated_at,
    );
    stop();

    expect(prescription.items.map((i) => i.item_id)).toEqual(["fortify", "ons"]);
    expect(events).toEqual([
      expect.objectContaining({
        name: "prescription.confirmed",
        data: expect.objectContaining({ prescription_id: prescription.prescription_id }),
      }),
    ]);
    await expect(getRecommendation("NS10")).resolves.toBeNull();
  });

  it("확정 409 stale은 reason을 담고, 카드에 없는 item_id는 422다", async () => {
    const card = await ns10Card();

    expect(await conflictReason(confirmRecommendation(NS10_CARD, ["a"], "old"))).toBe("stale");
    const unknown = await sendJson("POST", `/api/recommendations/${NS10_CARD}/confirm`, {
      item_ids: ["nope"],
      expected_updated_at: card.updated_at,
    });
    expect(unknown.status).toBe(422);
    expect(typeof (unknown.body as { detail: unknown }).detail).toBe("string");
  });

  it("다시 만들기는 201 active 카드이고 이전 카드는 superseded다", async () => {
    const card = await regenerateRecommendation("NS10");

    expect(card).toMatchObject({ status: "active", patient_id: "NS10" });
    expect(cardOf(mockState.get(), NS10_CARD).status).toBe("superseded");
  });
});

describe("다시 만들기 생성 실패", () => {
  it("201 failed 카드, 이전 카드 superseded, recommendation.created(failed) 1건, 후속 GET은 failed 카드", async () => {
    mockState.reset({ clinical: { failGeneration: ["NS10"] } });
    const { events, stop } = collectEvents();

    const response = await fetch(`${location.origin}/api/patients/NS10/recommendation/regenerate`, {
      method: "POST",
    });
    stop();
    const card = (await response.json()) as { recommendation_id: string };

    expect(response.status).toBe(201);
    expect(card).toMatchObject({ status: "failed", items: [], cautions: [] });
    expect(cardOf(mockState.get(), NS10_CARD).status).toBe("superseded");
    expect(events).toEqual([
      {
        name: "recommendation.created",
        data: expect.objectContaining({
          recommendation_id: card.recommendation_id,
          patient_id: "NS10",
          status: "failed",
        }),
      },
    ]);
    await expect(getRecommendation("NS10")).resolves.toEqual(card);
  });
});

describe("실제 날짜가 시연일과 달라도 새 처방이 이력과 추이 응답에 모두 들어간다", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-27T10:00:00+09:00");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("확정", async () => {
    const card = await ns10Card();

    const { prescription_id } = await confirmRecommendation(
      NS10_CARD,
      ["fortify"],
      card.updated_at,
    );

    expect((await listPrescriptions("NS10")).map((p) => p.prescription_id)).toContain(
      prescription_id,
    );
    expect((await getIntakeTrend("NS10")).prescriptions.map((p) => p.prescription_id)).toContain(
      prescription_id,
    );
  });

  it("직접 처방", async () => {
    const { prescription_id } = await createPrescription("NS03", [newItem()]);

    expect((await listPrescriptions("NS03")).map((p) => p.prescription_id)).toEqual([
      prescription_id,
    ]);
    expect((await getIntakeTrend("NS03")).prescriptions.map((p) => p.prescription_id)).toEqual([
      prescription_id,
    ]);
  });
});

describe("HTTP 경로의 요청 검증", () => {
  it.each([
    ["PATCH 최상위 추가 필드", "PATCH", "", { items: [], extra: true }],
    ["확정 item_ids [1]", "POST", "/confirm", { item_ids: [1] }],
  ])("%s는 422다", async (_label, method, suffix, fields) => {
    const { updated_at } = await ns10Card();

    const path = `/api/recommendations/${NS10_CARD}${suffix}`;
    const { status } = await sendJson(method, path, { ...fields, expected_updated_at: updated_at });

    expect(status).toBe(422);
  });

  it("422로 거절된 PATCH 뒤에도 GET 카드는 그대로다", async () => {
    const before = await ns10Card();

    const { status } = await sendJson("PATCH", `/api/recommendations/${NS10_CARD}`, {
      items: [],
      extra: true,
      expected_updated_at: before.updated_at,
    });

    expect(status).toBe(422);
    expect(await ns10Card()).toEqual(before);
  });

  it("직접 처방 review_date 2026-02-30은 422다", async () => {
    await expectApiError(
      createPrescription("NS02", [newItem({ review_date: "2026-02-30" })]),
      "invalid",
      422,
    );
  });

  it("JSON이 아닌 본문은 422다", async () => {
    const response = await fetch(`${location.origin}/api/patients/NS02/prescriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });

    expect(response.status).toBe(422);
  });

  it("review_date 0099-02-28 항목은 받는다(직접 처방 201, recommendation_id null)", async () => {
    const prescription = await createPrescription("NS02", [newItem({ review_date: "0099-02-28" })]);

    expect(prescription).toMatchObject({ recommendation_id: null, status: "confirmed" });
    expect(prescription.items[0]?.review_date).toBe("0099-02-28");
  });
});

describe("환자·추천·처방 errorHandlers", () => {
  it.each(["stale", "not_editable"] as const)(
    "patch·confirm 409는 detail %s를 고를 수 있다",
    async (reason) => {
      server.use(
        errorHandlers.patchRecommendation("conflict", reason),
        errorHandlers.confirmRecommendation("conflict", reason),
      );

      expect(await conflictReason(patchRecommendation(NS10_CARD, [], "x"))).toBe(reason);
      expect(await conflictReason(confirmRecommendation(NS10_CARD, ["a"], "x"))).toBe(reason);
    },
  );
});
