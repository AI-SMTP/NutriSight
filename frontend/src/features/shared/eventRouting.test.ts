// 이벤트 → 재조회 대상 테스트(`docs/specs/frontend-doctor-status.md` 'SSE 구독과 재조회 대상' 표). 이벤트 6종 × 화면 ③(보는 환자 일치·불일치·환자 없음)과
// 화면 ④(계획 ID·날짜 일치·불일치)를 표 하나씩으로 검사한다.
import { mealPlanId } from "../../api/provisional";
import type { SystemEvent } from "../../api/systemEvents";
import { DEMO_DATE, mealOrderId } from "../../mocks/fixtures";
import {
  doctorRefetchTargets,
  statusShouldRefetch,
  type DoctorResource,
  type StatusSelection,
} from "./eventRouting";

const DATE = DEMO_DATE;
const OTHER_DATE = "2026-11-26";
const AT = "2026-11-27T12:00:00.000Z";
const PATIENT = "NS03";
const OTHER_PATIENT = "NS07";

function photoChanged(mealPlanId: string): SystemEvent {
  return {
    name: "photo.status_changed",
    data: {
      photo_id: "mock_photo_1",
      kind: "post",
      patient_id: PATIENT,
      meal_plan_id: mealPlanId,
      meal_order_id: mealOrderId(PATIENT, DATE, "lunch"),
      status: "queued",
      stage: null,
      at: AT,
    },
  };
}

function intakeUpdated(date = DATE): SystemEvent {
  return {
    name: "intake.updated",
    data: { patient_id: PATIENT, meal_order_id: mealOrderId(PATIENT, date, "lunch"), date, at: AT },
  };
}

const ALERT_CHANGED: SystemEvent = {
  name: "alert.changed",
  data: {
    patient_id: PATIENT,
    alert_id: "alert_1",
    level: "warning",
    previous_level: "caution",
    at: AT,
  },
};

const RECOMMENDATION_CREATED: SystemEvent = {
  name: "recommendation.created",
  data: { recommendation_id: "rec_1", patient_id: PATIENT, status: "active", at: AT },
};

const RECOMMENDATION_UPDATED: SystemEvent = {
  name: "recommendation.updated",
  data: {
    recommendation_id: "rec_1",
    patient_id: PATIENT,
    modified_by: "doctor",
    thread_id: null,
    at: AT,
  },
};

const PRESCRIPTION_CONFIRMED: SystemEvent = {
  name: "prescription.confirmed",
  data: { prescription_id: "rx_1", patient_id: PATIENT, recommendation_id: "rec_1", at: AT },
};

const LUNCH_PLAN = mealPlanId(DATE, "lunch");

describe("doctorRefetchTargets (화면 ③)", () => {
  type Case = [string, SystemEvent, readonly DoctorResource[], readonly DoctorResource[]];
  // [이름, 이벤트, 보는 환자일 때 기대, 그 밖(다른 환자·환자 없음)일 때 기대]
  const cases: Case[] = [
    ["photo.status_changed", photoChanged(LUNCH_PLAN), [], []],
    ["intake.updated", intakeUpdated(), ["patients", "trend", "alert"], ["patients"]],
    ["alert.changed", ALERT_CHANGED, ["patients", "alert"], ["patients"]],
    ["recommendation.created", RECOMMENDATION_CREATED, ["recommendation"], []],
    ["recommendation.updated", RECOMMENDATION_UPDATED, ["recommendation"], []],
    [
      "prescription.confirmed",
      PRESCRIPTION_CONFIRMED,
      ["prescriptions", "recommendation", "trend"],
      [],
    ],
  ];
  type Row = [string, SystemEvent, string | null, readonly DoctorResource[]];
  const rows: Row[] = cases.flatMap(([name, event, watching, other]): Row[] => [
    [`${name} · 보는 환자`, event, PATIENT, watching],
    [`${name} · 다른 환자`, event, OTHER_PATIENT, other],
    [`${name} · 환자 없음`, event, null, other],
  ]);

  it.each(rows)("%s", (_label, event, patientId, expected) => {
    expect([...doctorRefetchTargets(event, patientId)].sort()).toEqual([...expected].sort());
  });
});

describe("statusShouldRefetch (화면 ④)", () => {
  type Row = [string, SystemEvent, StatusSelection, boolean];
  const lunch: StatusSelection = { date: DATE, meal: "lunch" };
  const rows: Row[] = [
    ["photo.status_changed · 계획 ID 일치", photoChanged(LUNCH_PLAN), lunch, true],
    [
      "photo.status_changed · 다른 끼니",
      photoChanged(LUNCH_PLAN),
      { date: DATE, meal: "dinner" },
      false,
    ],
    [
      "photo.status_changed · 다른 날짜",
      photoChanged(LUNCH_PLAN),
      { date: OTHER_DATE, meal: "lunch" },
      false,
    ],
    ["intake.updated · 날짜 일치", intakeUpdated(), lunch, true],
    [
      "intake.updated · 날짜 일치(끼니 무관)",
      intakeUpdated(),
      { date: DATE, meal: "breakfast" },
      true,
    ],
    ["intake.updated · 다른 날짜", intakeUpdated(OTHER_DATE), lunch, false],
    ["alert.changed", ALERT_CHANGED, lunch, false],
    ["recommendation.created", RECOMMENDATION_CREATED, lunch, false],
    ["recommendation.updated", RECOMMENDATION_UPDATED, lunch, false],
    ["prescription.confirmed", PRESCRIPTION_CONFIRMED, lunch, false],
  ];

  it.each(rows)("%s", (_label, event, selection, expected) => {
    expect(statusShouldRefetch(event, selection)).toBe(expected);
  });
});
