// 경고·추천 시연 전이 테스트(기본 경고 시나리오: NS03 상승, NS10 바뀜). `nutrition`·`alert` 중간 단계와
// 고정 섭취량은 모의 전용이다. 이벤트는 모의 버스의 시스템 이벤트 6종을 모두 모아 순서를 본다.
// 단계 타이머는 가짜 타이머(setTimeout·clearTimeout만)로 돌린다.
import {
  getIntakeTrend,
  getRecommendation,
  listPatients,
  regenerateRecommendation,
} from "../api/patients";
import { retryPhoto } from "../api/photos";
import {
  getMeal,
  recordStaffZero,
  uploadBaseline,
  uploadPostPhoto,
  type Meal,
} from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";
import { jpegBlob } from "../test/apiError";
import { useNodeFileForMultipart } from "../test/nodeFile";
import { createMockControls } from "./devGlobal";
import { eventBus } from "./eventBus";
import { DEMO_DATE, mealOrderId, type StateOverrides } from "./fixtures";
import { MOCK_FAILURE_ERROR } from "./pipeline";
import { installMockRuntime as install } from "./runtime";
import { mockState } from "./state";
import type { MockPhoto } from "./types";

const STEP_MS = 100;
const NS03_LUNCH = mealOrderId("NS03", DEMO_DATE, "lunch");
const NS10_LUNCH = mealOrderId("NS10", DEMO_DATE, "lunch");
/** 업로드부터 `analyzing(alert)`까지의 사진 단계 */
const TO_ALERT = [
  "uploaded",
  "queued",
  "analyzing:intake",
  "analyzing:nutrition",
  "analyzing:alert",
];
/** 업로드 뒤 `analyzing(recommendation)`까지 걸리는 단계 수 */
const STEPS_TO_RECOMMENDATION = 5;

let events: SystemEvent[] = [];
let unsubscribe: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  events = [];
  unsubscribe = eventBus.subscribeSystem((event) => {
    events = [...events, event];
  });
});

afterEach(() => {
  unsubscribe();
  vi.useRealTimers();
});

/** 이벤트를 이름으로 줄인다. 사진 이벤트는 `photo:<상태>`(분석 중이면 `photo:analyzing:<단계>`) */
function label(event: SystemEvent): string {
  if (event.name !== "photo.status_changed") return event.name;
  const { status, stage } = event.data;
  return status === "analyzing" ? `photo:analyzing:${stage}` : `photo:${status}`;
}

function labels(list: readonly SystemEvent[] = events): string[] {
  return list.map(label);
}

function photoTrail(photoId: string): string[] {
  return events
    .filter((e) => e.name === "photo.status_changed" && e.data.photo_id === photoId)
    .map((e) => label(e).slice("photo:".length));
}

function count(name: SystemEvent["name"]): number {
  return events.filter((e) => e.name === name).length;
}

function photoOf(photoId: string): MockPhoto {
  const photo = mockState.get().photos.find((p) => p.photo_id === photoId);
  if (!photo) throw new Error(`${photoId} 사진이 없다`);
  return photo;
}

function patientCards(patientId: string) {
  return mockState.get().clinical.recommendations.filter((r) => r.patient_id === patientId);
}

async function upload(patientId: string, meal: Meal = "lunch") {
  return uploadPostPhoto({ patientId, date: DEMO_DATE, meal, blob: jpegBlob() });
}

async function demoDay(patientId: string) {
  const trend = await getIntakeTrend(patientId, 1);
  const day = trend.days.at(-1);
  if (!day) throw new Error("시연일 행이 없다");
  return day;
}

/** NS10 점심을 다시 기록할 수 있게(미기록·사진 연결 없음) 둔다. 경고 시나리오는 기본값 그대로다 */
const NS10_LUNCH_OPEN: StateOverrides = {
  orders: { [NS10_LUNCH]: { record_status: "not_recorded", post_photo_id: null } },
};

describe("사진 경로의 경고 전이(모의 전용 nutrition·alert 단계)", () => {
  useNodeFileForMultipart();

  it("NS03 상승 경로: alert 다음 analyzing(recommendation)을 거쳐 done(warning_raised)로 끝나고 카드 생성이 그 사이에 있다", async () => {
    install({ stepDelayMs: 0 });
    const { photo_id: photoId } = await upload("NS03");

    vi.runAllTimers();

    expect(photoTrail(photoId)).toEqual([...TO_ALERT, "analyzing:recommendation", "done"]);
    expect(photoOf(photoId)).toMatchObject({
      status: "done",
      stage: "recommendation",
      outcome: "warning_raised",
    });
    const all = labels();
    expect(all.indexOf("recommendation.created")).toBe(
      all.indexOf("photo:analyzing:recommendation") + 1,
    );
    expect(all.indexOf("photo:done")).toBe(all.indexOf("recommendation.created") + 1);
    expect(events.at(-1)).toMatchObject({ data: { outcome: "warning_raised" } });
    expect(patientCards("NS03")).toHaveLength(1);
  });

  it("추천 단계 조회: analyzing(recommendation) 시점에 시연일 추이·환자 목록 경고·발주 기록 상태가 이미 새 값이다", async () => {
    install({ stepDelayMs: STEP_MS });
    const before = await demoDay("NS03");
    const { photo_id: photoId } = await upload("NS03");

    vi.advanceTimersByTime(STEP_MS * STEPS_TO_RECOMMENDATION);
    expect(photoOf(photoId)).toMatchObject({ status: "analyzing", stage: "recommendation" });

    const after = await demoDay("NS03");
    expect(after.recorded_meals).toBe(before.recorded_meals + 1);
    expect(after.energy_kcal ?? 0).toBeGreaterThan(before.energy_kcal ?? 0);
    const ns03 = (await listPatients()).find((p) => p.patient_id === "NS03");
    expect(ns03?.alert_level).toBe("warning");
    const order = (await getMeal(DEMO_DATE, "lunch")).orders.find((o) => o.patient_id === "NS03");
    expect(order?.record_status).toBe("recorded");
  });

  it("NS10 바뀜 경로: warning → caution이면 done(alert_changed)이고 카드를 만들지 않는다", async () => {
    mockState.reset(NS10_LUNCH_OPEN);
    install({ stepDelayMs: 0 });
    const { photo_id: photoId } = await upload("NS10");

    vi.runAllTimers();

    expect(photoTrail(photoId)).toEqual([...TO_ALERT, "done"]);
    expect(photoOf(photoId)).toMatchObject({
      status: "done",
      stage: "alert",
      outcome: "alert_changed",
    });
    const changed = events.find((e) => e.name === "alert.changed");
    expect(changed?.data).toMatchObject({
      patient_id: "NS10",
      previous_level: "warning",
      level: "caution",
    });
    expect(count("recommendation.created")).toBe(0);
  });

  it("수준 유지 환자(NS08): done(no_change)이고 alert.changed가 없다", async () => {
    install({ stepDelayMs: 0 });
    const { photo_id: photoId } = await upload("NS08");

    vi.runAllTimers();

    expect(photoTrail(photoId)).toEqual([...TO_ALERT, "done"]);
    expect(photoOf(photoId).outcome).toBe("no_change");
    expect(count("intake.updated")).toBe(1);
    expect(count("alert.changed")).toBe(0);
  });

  it("이벤트 순서와 저장 시점: intake.updated·alert.changed가 alert 다음 사진 이벤트보다 먼저이고, 각 이벤트를 받을 때 이미 저장돼 있다", async () => {
    install({ stepDelayMs: 0 });
    const accepted = await upload("NS03");
    const seen: { name: string; recorded: boolean; level: string | undefined; photo: string }[] =
      [];
    const stop = eventBus.subscribeSystem((event) => {
      const state = mockState.get();
      const order = state.orders.find((o) => o.meal_order_id === NS03_LUNCH);
      const photo = state.photos.find((p) => p.photo_id === accepted.photo_id);
      seen.push({
        name: label(event),
        recorded:
          order?.record_status === "recorded" &&
          Object.hasOwn(state.clinical.mealRecords, NS03_LUNCH),
        level: state.clinical.alerts.NS03?.level,
        photo: `${photo?.status}:${photo?.stage}`,
      });
    });

    vi.runAllTimers();
    stop();

    const afterAlert = seen.slice(seen.findIndex((s) => s.name === "photo:analyzing:alert") + 1);
    expect(afterAlert.slice(0, 3).map((s) => s.name)).toEqual([
      "intake.updated",
      "alert.changed",
      "photo:analyzing:recommendation",
    ]);
    for (const entry of afterAlert.slice(0, 3)) {
      expect(entry).toMatchObject({
        recorded: true,
        level: "warning",
        photo: "analyzing:recommendation",
      });
    }
  });

  it("intake.updated의 meal_order_id는 업로드한 발주 ID다", async () => {
    install({ stepDelayMs: 0 });
    const accepted = await upload("NS03");

    vi.runAllTimers();

    const intake = events.find((e) => e.name === "intake.updated");
    expect(intake?.data).toMatchObject({
      patient_id: "NS03",
      meal_order_id: accepted.meal_order_id,
      date: DEMO_DATE,
    });
    expect(accepted.meal_order_id).toBe(NS03_LUNCH);
  });

  it("재분석 한 건 유지: 기준 사진 교체로 다시 처리해도 시연일 기록 수·다른 끼니 기록이 그대로이고 두 번째는 수준 유지다", async () => {
    const runtime = install({ stepDelayMs: 0 });
    const { photo_id: photoId } = await upload("NS03");
    vi.runAllTimers();
    const firstCount = (await demoDay("NS03")).recorded_meals;
    const otherIds = Object.keys(mockState.get().clinical.mealRecords).filter(
      (id) => id !== NS03_LUNCH,
    );
    const cardsBefore = patientCards("NS03").length;
    events = [];

    await uploadBaseline(DEMO_DATE, "lunch", jpegBlob());
    runtime.finishAll();

    expect(photoTrail(photoId)).toEqual(TO_ALERT.slice(1).concat("done"));
    expect(photoOf(photoId)).toMatchObject({
      status: "done",
      stage: "alert",
      outcome: "no_change",
    });
    expect((await demoDay("NS03")).recorded_meals).toBe(firstCount);
    const after = mockState.get().clinical.mealRecords;
    for (const id of otherIds) expect(after).toHaveProperty([id]);
    const ns03Events = events.filter(
      (e) => e.name !== "photo.status_changed" && e.data.patient_id === "NS03",
    );
    expect(ns03Events.map((e) => e.name)).toEqual(["intake.updated"]);
    expect(patientCards("NS03")).toHaveLength(cardsBefore);
  });

  it.each([
    ["상승(NS03)", "NS03", {}],
    ["바뀜(NS10)", "NS10", NS10_LUNCH_OPEN],
    ["같음(NS08)", "NS08", {}],
  ] as const)(
    "타이머 진행과 finishAll()의 이벤트 이름·순서가 같다: %s",
    async (_name, patientId, overrides) => {
      mockState.reset(overrides);
      install({ stepDelayMs: STEP_MS });
      await upload(patientId);
      vi.runAllTimers();
      const byTimer = labels();

      mockState.reset(overrides);
      events = [];
      const runtime = install({ stepDelayMs: STEP_MS });
      await upload(patientId);
      runtime.finishAll();

      expect(labels()).toEqual(byTimer);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe("전량 기록 상승 훅", () => {
  async function staffZeroNs03(): Promise<void> {
    const result = await recordStaffZero(NS03_LUNCH, "refused");
    expect(result.record_status).toBe("recorded");
  }

  it("전량 기록 상승 뒤 추천: 응답 직후 카드가 없고 훅 타이머 뒤 active 카드와 recommendation.created가 생기며 사진 이벤트는 없다", async () => {
    install({ stepDelayMs: 0 });

    await staffZeroNs03();

    await expect(getRecommendation("NS03")).resolves.toBeNull();
    expect(labels()).toEqual(["intake.updated", "alert.changed"]);
    expect(events[1]?.data).toMatchObject({ previous_level: "caution", level: "warning" });

    vi.runAllTimers();

    expect(count("recommendation.created")).toBe(1);
    await expect(getRecommendation("NS03")).resolves.toMatchObject({ status: "active" });
    expect(labels()).toEqual(["intake.updated", "alert.changed", "recommendation.created"]);
    expect(count("photo.status_changed")).toBe(0);
  });

  it("전량 기록 상승과 finishAll(): 타이머 대신 finishAll()을 불러도 카드가 생긴다", async () => {
    const runtime = install({ stepDelayMs: STEP_MS });
    await staffZeroNs03();

    runtime.finishAll();

    await expect(getRecommendation("NS03")).resolves.toMatchObject({ status: "active" });
    expect(labels()).toEqual(["intake.updated", "alert.changed", "recommendation.created"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("mockState.reset()은 걸린 상승 훅 타이머도 취소한다", async () => {
    install({ stepDelayMs: STEP_MS });
    await staffZeroNs03();
    expect(vi.getTimerCount()).toBe(1);

    mockState.reset();

    expect(vi.getTimerCount()).toBe(0);
    expect(count("recommendation.created")).toBe(0);
  });

  it("같은 판정 자동 생성 건너뜀(전량 기록 상승 훅): 보류 중 수동 카드를 만들면 훅이 카드를 더 만들지 않는다", async () => {
    install({ stepDelayMs: STEP_MS });
    await staffZeroNs03();

    const manual = await regenerateRecommendation("NS03");
    expect(manual.alert_id).toBe(mockState.get().clinical.alerts.NS03?.alert_id);
    const cardCount = patientCards("NS03").length;
    expect(count("recommendation.created")).toBe(1);

    vi.runAllTimers();

    const current = await getRecommendation("NS03");
    expect(current?.recommendation_id).toBe(manual.recommendation_id);
    expect(current?.updated_at).toBe(manual.updated_at);
    expect(patientCards("NS03")).toHaveLength(cardCount);
    expect(count("recommendation.created")).toBe(1);
  });
});

describe("사진 경로의 같은 판정", () => {
  useNodeFileForMultipart();

  it("같은 판정 자동 생성 건너뜀(사진 경로): analyzing(recommendation)에서 수동 카드를 만들면 사진은 done(warning_raised)로 끝나고 카드는 그대로다", async () => {
    install({ stepDelayMs: STEP_MS });
    const { photo_id: photoId } = await upload("NS03");
    vi.advanceTimersByTime(STEP_MS * STEPS_TO_RECOMMENDATION);
    expect(photoOf(photoId)).toMatchObject({ status: "analyzing", stage: "recommendation" });

    const manual = await regenerateRecommendation("NS03");
    expect(count("recommendation.created")).toBe(1);

    vi.runAllTimers();

    expect(photoOf(photoId)).toMatchObject({
      status: "done",
      stage: "recommendation",
      outcome: "warning_raised",
    });
    expect(photoTrail(photoId).at(-1)).toBe("done");
    const current = await getRecommendation("NS03");
    expect(current?.recommendation_id).toBe(manual.recommendation_id);
    expect(current?.updated_at).toBe(manual.updated_at);
    expect(count("recommendation.created")).toBe(1);
  });
});

describe("failNext(모의 실패 주입)", () => {
  useNodeFileForMultipart();

  it("첫 처리는 failed, uploaded·queued에서는 소모되지 않고, 재시도하면 done이다", async () => {
    mockState.reset({ alertScenarios: {} });
    install({ stepDelayMs: STEP_MS });
    createMockControls().failNext("NS03");
    const { photo_id: photoId } = await upload("NS03");

    vi.advanceTimersByTime(STEP_MS);
    expect(photoOf(photoId).status).toBe("queued");
    vi.advanceTimersByTime(STEP_MS);
    expect(photoOf(photoId)).toMatchObject({ status: "analyzing", stage: "intake" });
    expect(mockState.get().failNext).toEqual(["NS03"]);

    vi.advanceTimersByTime(STEP_MS);
    expect(photoOf(photoId)).toMatchObject({
      status: "failed",
      stage: "intake",
      error: MOCK_FAILURE_ERROR,
    });
    expect(mockState.get().failNext).toEqual([]);

    await retryPhoto(photoId);
    vi.runAllTimers();

    expect(photoOf(photoId)).toMatchObject({ status: "done", error: null, outcome: "no_change" });
  });

  it("reset() 뒤에는 실패 표시가 사라진다", () => {
    createMockControls().failNext("NS03");
    expect(mockState.get().failNext).toEqual(["NS03"]);

    mockState.reset();

    expect(mockState.get().failNext).toEqual([]);
  });
});

describe("발행 콜백 안의 reset", () => {
  useNodeFileForMultipart();

  /** 이름이 `name`인 시스템 이벤트를 처음 받을 때 한 번 `mockState.reset()`을 부른다 */
  function resetOnFirst(name: SystemEvent["name"]): () => void {
    let done = false;
    return eventBus.subscribeSystem((event) => {
      if (event.name !== name || done) return;
      done = true;
      mockState.reset();
    });
  }

  it("상승 훅 경로: finishAll() 중 구독 콜백이 reset하면 남은 훅이 새 상태에 카드를 만들지 않는다", () => {
    const runtime = install({ stepDelayMs: STEP_MS });
    runtime.riseHook("NS03");
    runtime.riseHook("NS03");
    const stop = resetOnFirst("recommendation.created");

    runtime.finishAll();
    stop();

    expect(count("recommendation.created")).toBe(1);
    expect(patientCards("NS03")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("사진 경로(추천): analyzing(recommendation)의 카드 발행 콜백이 reset하면 새 상태에 사진 이동·이벤트가 없다", async () => {
    install({ stepDelayMs: STEP_MS });
    await upload("NS03");
    vi.advanceTimersByTime(STEP_MS * STEPS_TO_RECOMMENDATION);
    let afterReset: unknown = null;
    const stopReset = resetOnFirst("recommendation.created");
    const stopCapture = eventBus.subscribeSystem((event) => {
      if (event.name === "recommendation.created") afterReset = mockState.get();
    });
    const photoEventsBefore = count("photo.status_changed");

    vi.runAllTimers();
    stopReset();
    stopCapture();

    expect(count("recommendation.created")).toBe(1);
    // 이후 단계가 새 상태를 다시 저장하지 않는다(상태 객체가 reset 직후 그대로다).
    expect(afterReset).not.toBeNull();
    expect(mockState.get()).toBe(afterReset);
    expect(count("photo.status_changed")).toBe(photoEventsBefore);
    expect(patientCards("NS03")).toHaveLength(0);
  });

  it("사진 경로(기록): intake.updated 발행 콜백이 reset하면 새 상태에 사진 이벤트를 내지 않는다", async () => {
    install({ stepDelayMs: STEP_MS });
    await upload("NS03");
    vi.advanceTimersByTime(STEP_MS * (STEPS_TO_RECOMMENDATION - 1));
    const stop = resetOnFirst("intake.updated");
    const photoEventsBefore = count("photo.status_changed");

    vi.runAllTimers();
    stop();

    expect(count("photo.status_changed")).toBe(photoEventsBefore);
    expect(count("recommendation.created")).toBe(0);
  });
});
