/**
 * 추천 카드·처방 쓰기 요청 본문 검사기. 위반은 모두 422이고 본문은 FastAPI 기본 `detail` 목록 형식이다.
 *
 * - 정본: `backend/app/api/schemas.py`의 `_RequestModel`(`extra="forbid"`)·`ItemInput`·`_ItemsBody`·
 *   `RecommendationPatch`·`PrescriptionCreate`·`ConfirmRequest`와 `backend/app/services/item_rules.py`의
 *   `check_*` 함수. 여기에 없는 규칙은 넣지 않는다.
 * - `expected_updated_at`은 문자열이면 받는다(형식 검사 없음). 확정 `item_ids` 원소의 형식·중복은 검사하지
 *   않는다(중복은 서비스에서 하나로 취급).
 * - 모의 한계 1: 문자열 길이는 UTF-16 `.length`로 센다. Python은 코드 포인트로 세므로 이모지 같은
 *   보충 평면 문자는 모의가 두 글자로 세어 상한에 더 일찍 걸린다.
 * - 모의 한계 2: `JSON.parse`가 `1.0`을 `1`로 바꾸므로 `duration_days: 1.0`을 정수로 받는다
 *   (본문 표기 `1.0`과 `1`을 구분할 수 없다).
 */
import type { ItemInput, PrescriptionType } from "../api/patients";
import { isCalendarDate } from "../lib/calendarDate";

/** FastAPI 기본 검증 오류 한 건 */
export interface ValidationIssue {
  readonly type: string;
  readonly loc: readonly (string | number)[];
  readonly msg: string;
  readonly input: unknown;
  /** 제약 값(pydantic `string_too_short`의 `min_length` 등). 없는 오류는 키가 없다 */
  readonly ctx?: Readonly<Record<string, number>>;
}

export type Validated<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly detail: readonly ValidationIssue[] };

export interface PatchBody {
  readonly items: readonly ItemInput[];
  readonly expected_updated_at: string;
}

export interface PrescriptionBody {
  readonly items: readonly ItemInput[];
}

export interface ConfirmBody {
  readonly item_ids: readonly string[];
  readonly expected_updated_at: string;
}

/** 요청 목록 상한(확정 `item_ids`, 직접 처방 `items`) */
const REQUEST_LIST_MAX = 100;
const ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const TITLE_MAX = 100;
const DETAIL_MAX = 1000;
const DURATION_MAX_DAYS = 365;

const PRESCRIPTION_TYPES: ReadonlySet<unknown> = new Set<PrescriptionType>([
  "food_fortification",
  "ons",
  "texture_modification",
  "snack_addition",
  "dietitian_referral",
  "monitoring_review",
  "other",
]);

type Loc = readonly (string | number)[];
type Record_ = Readonly<Record<string, unknown>>;

/** FastAPI 기본 검증 오류 한 건을 만든다(사진 조회·경로 검사기·대화 질문 검사기도 쓴다) */
export function issue(
  type: string,
  loc: Loc,
  msg: string,
  input: unknown,
  ctx?: Readonly<Record<string, number>>,
): ValidationIssue {
  return ctx === undefined
    ? { type, loc: [...loc], msg, input }
    : { type, loc: [...loc], msg, input, ctx };
}

/** 문자열이 아닌 값의 `string_type` 오류 */
export function stringTypeIssue(value: unknown, loc: Loc): ValidationIssue {
  return issue("string_type", loc, "Input should be a valid string", value);
}

/** 배열이 아닌 객체인지(본문·항목 검사의 첫 판정, 대화 질문 검사기도 쓴다) */
export function isRecord(value: unknown): value is Record_ {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 허용 키 밖의 키마다 `extra_forbidden` (키 순서) */
export function extraKeys(value: Record_, allowed: readonly string[], loc: Loc): ValidationIssue[] {
  return Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) =>
      issue("extra_forbidden", [...loc, key], "Extra inputs are not permitted", value[key]),
    );
}

/** 허용 키 밖의 키는 `extra_forbidden`, 빠진 필수 키는 `missing` */
function checkKeys(value: Record_, allowed: readonly string[], loc: Loc): ValidationIssue[] {
  const extra = extraKeys(value, allowed, loc);
  const missing = allowed
    .filter((key) => !Object.hasOwn(value, key))
    .map((key) => issue("missing", [...loc, key], "Field required", value));
  return [...extra, ...missing];
}

function checkText(value: unknown, loc: Loc, min: number, max: number): ValidationIssue[] {
  if (typeof value !== "string") return [stringTypeIssue(value, loc)];
  if (value.length < min || value.length > max) {
    return [issue("value_error", loc, `Value error, ${min}~${max}자여야 한다`, value)];
  }
  return [];
}

function checkItemId(value: unknown, loc: Loc): ValidationIssue[] {
  if (typeof value === "string" && ITEM_ID_PATTERN.test(value)) return [];
  return [issue("value_error", loc, "Value error, item_id는 영문·숫자·_·- 1~32자여야 한다", value)];
}

function checkDuration(value: unknown, loc: Loc): ValidationIssue[] {
  if (value === null) return [];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return [issue("int_type", loc, "Input should be a valid integer", value)];
  }
  if (value < 1 || value > DURATION_MAX_DAYS) {
    return [
      issue(
        "value_error",
        loc,
        `Value error, duration_days는 1~${DURATION_MAX_DAYS}이어야 한다`,
        value,
      ),
    ];
  }
  return [];
}

function checkReviewDate(value: unknown, loc: Loc): ValidationIssue[] {
  if (value === null || (typeof value === "string" && isCalendarDate(value))) return [];
  return [issue("value_error", loc, "Value error, review_date는 YYYY-MM-DD 날짜여야 한다", value)];
}

function checkType(value: unknown, loc: Loc): ValidationIssue[] {
  if (PRESCRIPTION_TYPES.has(value)) return [];
  return [issue("enum", loc, "Input should be one of PrescriptionType", value)];
}

type FieldCheck = (value: unknown, loc: Loc) => ValidationIssue[];
/** 필드 이름 → 검사기. 이 표의 순서가 오류가 나오는 순서이고 키 목록(허용·필수 키)이기도 하다 */
type FieldChecks = Readonly<Record<string, FieldCheck>>;

/** 표에 있는 필드 중 `value`에 있는 것만 검사한다 */
function checkFields(value: Record_, loc: Loc, checks: FieldChecks): ValidationIssue[] {
  return Object.entries(checks).flatMap(([key, check]) =>
    Object.hasOwn(value, key) ? check(value[key], [...loc, key]) : [],
  );
}

const ITEM_CHECKS: FieldChecks = {
  item_id: checkItemId,
  type: checkType,
  title: (value, loc) => checkText(value, loc, 1, TITLE_MAX),
  detail: (value, loc) => checkText(value, loc, 0, DETAIL_MAX),
  duration_days: checkDuration,
  review_date: checkReviewDate,
};

/** `ItemInput` 하나. 키가 맞을 때만 필드 값을 본다 */
function checkItem(value: unknown, loc: Loc): ValidationIssue[] {
  if (!isRecord(value)) return [issue("model_type", loc, "Input should be an object", value)];
  const keyIssues = checkKeys(value, Object.keys(ITEM_CHECKS), loc);
  return keyIssues.length > 0 ? keyIssues : checkFields(value, loc, ITEM_CHECKS);
}

function checkLength(
  list: readonly unknown[],
  loc: Loc,
  min: number,
  max: number,
): ValidationIssue[] {
  if (list.length < min)
    return [issue("too_short", loc, `List should have at least ${min} item`, list)];
  if (list.length > max)
    return [issue("too_long", loc, `List should have at most ${max} items`, list)];
  return [];
}

/** 목록: 목록이어야 하고, 길이가 `[min, max]` 안이어야 하며, 원소마다 `checkElement`를 통과해야 한다 */
function checkList(
  value: unknown,
  loc: Loc,
  [min, max]: readonly [number, number],
  checkElement: FieldCheck,
): ValidationIssue[] {
  if (!Array.isArray(value))
    return [issue("list_type", loc, "Input should be a valid list", value)];
  return [
    ...checkLength(value, loc, min, max),
    ...value.flatMap((element, index) => checkElement(element, [...loc, index])),
  ];
}

/** 항목 목록. 항목 위반이 없을 때만 `item_id` 유일성을 본다(모델 검증기 순서) */
function checkItems(range: readonly [number, number]): FieldCheck {
  return (value, loc) => {
    const issues = checkList(value, loc, range, checkItem);
    if (issues.length > 0) return issues;
    const seen = new Set<string>();
    for (const { item_id } of value as ItemInput[]) {
      if (seen.has(item_id)) {
        return [issue("value_error", ["body"], `Value error, item_id가 겹친다: ${item_id}`, value)];
      }
      seen.add(item_id);
    }
    return [];
  };
}

const checkStamp: FieldCheck = (value, loc) => checkText(value, loc, 0, Infinity);

const checkItemIds: FieldCheck = (value, loc) =>
  checkList(value, loc, [1, REQUEST_LIST_MAX], (id, at) =>
    typeof id === "string" ? [] : [issue("string_type", at, "Input should be a valid string", id)],
  );

/** 최상위 본문: 객체여야 하고 허용 키만 있어야 한다. 키가 맞으면 필드 검사를 더한다 */
function validateBody<T>(body: unknown, checks: FieldChecks): Validated<T> {
  if (!isRecord(body)) {
    return {
      ok: false,
      detail: [issue("model_attributes_type", ["body"], "Input should be an object", body)],
    };
  }
  const issues = [
    ...checkKeys(body, Object.keys(checks), ["body"]),
    ...checkFields(body, ["body"], checks),
  ];
  return issues.length > 0 ? { ok: false, detail: issues } : { ok: true, value: body as T };
}

/** `PATCH /api/recommendations/{id}` 본문 (`RecommendationPatch`) */
export function validatePatchBody(body: unknown): Validated<PatchBody> {
  return validateBody<PatchBody>(body, {
    items: checkItems([0, Infinity]),
    expected_updated_at: checkStamp,
  });
}

/** `POST /api/patients/{id}/prescriptions` 본문 (`PrescriptionCreate`) */
export function validatePrescriptionBody(body: unknown): Validated<PrescriptionBody> {
  return validateBody<PrescriptionBody>(body, { items: checkItems([1, REQUEST_LIST_MAX]) });
}

/** `POST /api/recommendations/{id}/confirm` 본문 (`ConfirmRequest`) */
export function validateConfirmBody(body: unknown): Validated<ConfirmBody> {
  return validateBody<ConfirmBody>(body, {
    item_ids: checkItemIds,
    expected_updated_at: checkStamp,
  });
}

/** `days` 쿼리 기본값과 상한 */
const DEFAULT_TREND_DAYS = 14;
const MAX_TREND_DAYS = 60;

/** `GET …/intake`의 `days` 쿼리(기본 14, 1~60 정수). `raw`는 쿼리 값이고 없으면 `null`이다 */
export function validateTrendDays(raw: string | null): Validated<number> {
  if (raw === null) return { ok: true, value: DEFAULT_TREND_DAYS };
  const days = /^[+-]?\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
  if (days >= 1 && days <= MAX_TREND_DAYS) return { ok: true, value: days };
  return {
    ok: false,
    detail: [
      issue(
        "value_error",
        ["query", "days"],
        `Input should be an integer between 1 and ${MAX_TREND_DAYS}`,
        raw,
      ),
    ],
  };
}
