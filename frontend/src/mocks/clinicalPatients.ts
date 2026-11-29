/**
 * 임상 모의 픽스처 중 환자 요약(`PatientDetail`). 값은 `data/seed/demo_seed.json`의 환자·체중·목표·평가다.
 *
 * - `age`는 시드 `age_at_d0`, 체중은 D-38·D-7 두 측정값, 목표는 진료팀 설정(`team_set`)이다.
 * - 평가는 `kind`별 최신 한 건을 `kind` 순으로 담는다(`patient-recommendation-api.md` '응답 모델').
 */
import type { PatientDetail } from "../api/patients";
import { addDays } from "../lib/calendarDate";

type Assessment = PatientDetail["assessments"][number];

/** [환자, 성별, 나이, 키 cm, 질환, 신장 상태, 체중 D-38 kg, 체중 D-7 kg, 목표 kcal, 목표 g] (시드) */
type PatientSeed = readonly [
  string,
  PatientDetail["sex"],
  number,
  number,
  readonly string[],
  string,
  number,
  number,
  number,
  number,
];

const PATIENT_SEEDS: readonly PatientSeed[] = [
  ["NS01", "male", 73, 166, ["고혈압"], "none", 63, 63, 1800, 65],
  ["NS02", "female", 79, 155, ["고혈압", "이상지질혈증"], "none", 54.5, 54, 1550, 60],
  ["NS03", "male", 81, 163, ["만성폐쇄성폐질환"], "none", 60, 56, 1700, 60],
  ["NS04", "female", 86, 152, ["골다공증", "고혈압"], "none", 50.5, 49, 1600, 65],
  ["NS05", "male", 80, 164, ["뇌경색 과거력", "고혈압"], "none", 61, 61, 1750, 60],
  ["NS06", "female", 77, 157, ["제2형 당뇨병"], "none", 56, 56, 1600, 56],
  ["NS07", "female", 82, 154, ["고혈압", "퇴행성 무릎관절염"], "none", 52, 50, 1500, 55],
  ["NS08", "male", 76, 168, ["이상지질혈증"], "none", 66, 66, 1850, 65],
  [
    "NS09",
    "female",
    88,
    150,
    ["골다공증", "만성콩팥병(G3b · 투석 안 함)"],
    "ckd",
    48.5,
    47,
    1500,
    50,
  ],
  ["NS10", "male", 74, 167, ["고혈압"], "none", 64, 64, 1800, 65],
];

/** [종류, 결과, 점수, 메모, 시연일 기준 일수] (시드 `patient_assessments`) */
type AssessmentSeed = readonly [string, string, number | null, string, number];

const COMMON_NONE: readonly AssessmentSeed[] = [
  ["pressure_injury", "none", null, "없음", -7],
  ["refeeding_risk", "not_high", null, "고위험 해당 없음", -7],
];

const ASSESSMENT_SEEDS: Readonly<Record<string, readonly AssessmentSeed[]>> = {
  NS01: [["nutrition_screening", "low_risk", null, "위험 낮음", -7], ...COMMON_NONE],
  NS02: [["nutrition_screening", "at_risk", null, "위험 있음", -7], ...COMMON_NONE],
  NS03: [
    ["nutrition_screening", "at_risk", null, "위험 있음", -7],
    ["pressure_injury", "none", null, "없음", -7],
    ["refeeding_risk", "not_assessed", null, "미평가", -7],
  ],
  NS04: [
    ["nutrition_screening", "at_risk", null, "위험 있음", -7],
    ["pressure_injury", "stage_2", null, "2단계 욕창", -7],
    ["refeeding_risk", "not_high", null, "고위험 해당 없음", -7],
  ],
  NS05: [
    ["nutrition_screening", "low_risk", null, "위험 낮음", -7],
    ["swallowing", "cough_observed", null, "점심 식사 중 새로 사레 발생. 삼킴 평가 미실시", -4],
    ...COMMON_NONE,
  ],
  NS06: [["nutrition_screening", "low_risk", null, "위험 낮음", -7], ...COMMON_NONE],
  NS07: [
    ["mna_sf", "at_risk", 10, "위험 있음, MNA-SF 10/14점", -7],
    ["chewing", "denture_discomfort", null, "딱딱한 반찬을 씹을 때 틀니가 불편하다고 말함", -7],
    ...COMMON_NONE,
  ],
  NS08: [["nutrition_screening", "low_risk", null, "위험 낮음", -7], ...COMMON_NONE],
  NS09: [
    ["nutrition_screening", "not_assessed", null, "미평가", -7],
    ["pressure_injury", "none", null, "없음", -7],
    ["refeeding_risk", "not_assessed", null, "미평가", -7],
  ],
  NS10: [["nutrition_screening", "low_risk", null, "위험 낮음", -7], ...COMMON_NONE],
};

function buildAssessments(patientId: string, demoDate: string): Assessment[] {
  return (ASSESSMENT_SEEDS[patientId] ?? [])
    .map(([kind, result, score, note, offset]) => ({
      kind,
      result,
      score,
      note,
      assessed_on: addDays(demoDate, offset),
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

function buildDetail(
  seed: PatientSeed,
  room: string | null,
  demoDate: string,
  targetFrom: string,
): PatientDetail {
  const [patient_id, sex, age, height_cm, conditions, ckd, w38, w7, kcal, protein] = seed;
  const kg = w7 - w38;
  return {
    patient_id,
    display_name: patient_id,
    room,
    sex,
    age,
    height_cm,
    conditions: [...conditions],
    diet_restrictions: "",
    ckd_dialysis: ckd,
    latest_weight: { measured_on: addDays(demoDate, -7), weight_kg: w7 },
    weight_change_30d: { kg, pct: (kg / w38) * 100 },
    bmi: w7 / (height_cm / 100) ** 2,
    target: {
      energy_kcal: kcal,
      protein_g: protein,
      source: "team_set",
      effective_from: targetFrom,
    },
    assessments: buildAssessments(patient_id, demoDate),
  };
}

/**
 * 환자 10명의 요약. `targetFrom`은 목표 적용 시작일이다. 추이 기간 전체에 같은 목표를 쓰도록
 * 호출자가 추이 첫날을 넘긴다 (제안. 시드의 적용 시작일은 D-7).
 */
export function buildDetails(
  patients: readonly { patient_id: string; room: string | null }[],
  demoDate: string,
  targetFrom: string,
): Record<string, PatientDetail> {
  return Object.fromEntries(
    PATIENT_SEEDS.map((seed) => {
      const room = patients.find((p) => p.patient_id === seed[0])?.room ?? null;
      return [seed[0], buildDetail(seed, room, demoDate, targetFrom)];
    }),
  );
}
