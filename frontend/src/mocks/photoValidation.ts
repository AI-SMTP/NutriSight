/**
 * 사진 목록 쿼리와 경로 ID 검사기. 위반은 422이고 본문은 FastAPI 기본 `detail` 목록 형식이다.
 *
 * - 정본: `docs/specs/photo-pipeline.md` 'HTTP API'(경로 `photo_id` 64자 초과 422, `date`는 `YYYY-MM-DD`
 *   실제 날짜, `meal`은 `breakfast`·`lunch`·`dinner`, `date`·`meal` 모두 필수).
 * - 날짜는 `lib/calendarDate.ts`의 `isCalendarDate`로 판정한다(형식은 맞지만 없는 `2026-02-30`도 422).
 */
import type { Meal } from "../api/provisional";
import { isCalendarDate } from "../lib/calendarDate";
import { MEALS } from "./fixtures";
import { issue, type ValidationIssue, type Validated } from "./clinicalValidation";

/** 경로 ID 최대 길이(백엔드 `PathId`) */
const PATH_ID_MAX = 64;

function isMeal(value: string): value is Meal {
  return (MEALS as readonly string[]).includes(value);
}

/** 경로 ID(`loc = ["path", name]`)가 64자 이하인지 */
export function validatePathId(name: string, value: string): Validated<string> {
  if (value.length <= PATH_ID_MAX) return { ok: true, value };
  return {
    ok: false,
    detail: [
      issue(
        "string_too_long",
        ["path", name],
        `String should have at most ${PATH_ID_MAX} characters`,
        value,
      ),
    ],
  };
}

function dateIssues(raw: string | null): ValidationIssue[] {
  if (raw === null) return [issue("missing", ["query", "date"], "Field required", null)];
  if (isCalendarDate(raw)) return [];
  return [
    issue("date_from_datetime_parsing", ["query", "date"], "Input should be a valid date", raw),
  ];
}

function mealIssues(raw: string | null): ValidationIssue[] {
  if (raw === null) return [issue("missing", ["query", "meal"], "Field required", null)];
  if (isMeal(raw)) return [];
  return [
    issue("enum", ["query", "meal"], "Input should be 'breakfast', 'lunch' or 'dinner'", raw),
  ];
}

/** `GET /api/photos?date=&meal=` 쿼리. 배식 계획을 찾기 전에 검사한다 */
export function validatePhotoQuery(
  params: URLSearchParams,
): Validated<{ readonly date: string; readonly meal: Meal }> {
  const date = params.get("date");
  const meal = params.get("meal");
  const detail = [...dateIssues(date), ...mealIssues(meal)];
  if (detail.length > 0 || date === null || meal === null || !isMeal(meal)) {
    return { ok: false, detail };
  }
  return { ok: true, value: { date, meal } };
}
