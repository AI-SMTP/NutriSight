// 섭취 추이(`IntakeTrend`) 테스트 픽스처. 화면 ③ 추이 패널과 행 변환 테스트가 함께 쓴다.
import type { DailyIntake, IntakeTrend } from "../api/patients";

const TARGET = { energy_kcal: 1500, protein_g: 60, source: "kdri" } as const;

/** 테스트용 하루. 기본은 3끼 기록, 열량 80%·단백질 70% */
export function trendDay(date: string, overrides: Partial<DailyIntake> = {}): DailyIntake {
  return {
    date,
    energy_kcal: 1200,
    protein_g: 42,
    energy_pct: 80,
    protein_pct: 70,
    recorded_meals: 3,
    unrecorded_meals: 0,
    npo_meals: 0,
    target: TARGET,
    ...overrides,
  };
}

/** NS10의 2주 추이(2026-11-14 ~ 2026-11-27). 기본은 날도 처방도 없다 */
export function trendOf(overrides: Partial<IntakeTrend> = {}): IntakeTrend {
  return {
    patient_id: "NS10",
    period_start: "2026-11-14",
    period_end: "2026-11-27",
    days: [],
    prescriptions: [],
    ...overrides,
  };
}
