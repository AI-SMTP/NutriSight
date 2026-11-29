/**
 * 추천 카드 편집 초안 항목(`docs/specs/frontend-doctor-status.md` '수정 (PATCH)').
 *
 * - 초안 항목(`DraftItem`)은 입력 칸 문자열을 그대로 담는다. 기간·재평가일은 비우면 빈 문자열이다.
 * - `toItemInput`이 생성 타입 `ItemInput`의 6개 필드만 만든다. 응답 항목에만 있는 `added_by`·`evidence`는
 *   보내지 않는다(서버 요청 모델은 모르는 필드를 422로 거부한다). 기존 항목의 `type`은 현재 값을 그대로 보낸다.
 * - `validateDraftItem`은 `backend/app/api/schemas.py`의 `ItemInput` 규칙과 같다. 글자 수는 서버의 `len`처럼
 *   코드 포인트로 센다. 날짜는 `isCalendarDate`(정수 산술)로만 판정한다.
 */
import type { ItemInput, PrescriptionType, RecommendationItem } from "../../api/patients";
import { isCalendarDate } from "../../lib/calendarDate";
import { PRESCRIPTION_TYPE_LABELS } from "./labels";
import { DRAFT_MESSAGES as M } from "./messages";

/** 편집 초안 항목. 입력 칸 값을 문자열로 담는다 */
export interface DraftItem {
  readonly item_id: string;
  readonly type: PrescriptionType;
  readonly title: string;
  readonly detail: string;
  /** 기간(일) 입력 칸. 비우면 `""` */
  readonly duration_days: string;
  /** 재평가일 입력 칸(`YYYY-MM-DD`). 비우면 `""` */
  readonly review_date: string;
  /** 편집 중 새로 붙인 항목인지. 기존 항목은 `type`을 바꾸지 못한다 */
  readonly isNew: boolean;
}

/** 칸별 검사 오류(문구) */
export type DraftErrors = Partial<
  Record<"type" | "title" | "detail" | "duration_days" | "review_date", string>
>;

const TITLE_MAX = 100;
const DETAIL_MAX = 1000;
const DURATION_MAX_DAYS = 365;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const DIGITS = /^\d+$/;
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ID_LENGTH = 8;

/** 처방 유형 7종(`PrescriptionType`). 새 항목 선택 상자와 검사가 함께 쓴다 */
export const PRESCRIPTION_TYPES = Object.keys(PRESCRIPTION_TYPE_LABELS) as PrescriptionType[];

/** 카드 항목을 초안 항목으로 복사한다 */
export function draftFromItem(item: RecommendationItem): DraftItem {
  return {
    item_id: item.item_id,
    type: item.type,
    title: item.title,
    detail: item.detail,
    duration_days: item.duration_days === null ? "" : String(item.duration_days),
    review_date: item.review_date ?? "",
    isNew: false,
  };
}

/** 새 항목 초안(빈 칸). ID는 `existingIds`와 겹치지 않는다 */
export function newDraftItem(
  type: PrescriptionType,
  existingIds: readonly string[],
  random: () => number = Math.random,
): DraftItem {
  return {
    item_id: newItemId(existingIds, random),
    type,
    title: "",
    detail: "",
    duration_days: "",
    review_date: "",
    isNew: true,
  };
}

/** 초안 항목 → 요청 항목(`ItemInput`의 6개 필드만) */
export function toItemInput(draft: DraftItem): ItemInput {
  const duration = draft.duration_days.trim();
  const reviewDate = draft.review_date.trim();
  return {
    item_id: draft.item_id,
    type: draft.type,
    title: draft.title,
    detail: draft.detail,
    duration_days: duration === "" ? null : Number(duration),
    review_date: reviewDate === "" ? null : reviewDate,
  };
}

/** 코드 포인트 수(Python `len`과 같다) */
function codePoints(text: string): number {
  let count = 0;
  // 문자열 반복은 코드 포인트 단위다. 값은 쓰지 않고 개수만 센다
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  for (const _ of text) count += 1;
  return count;
}

function durationError(value: string): string | undefined {
  const text = value.trim();
  if (text === "") return undefined;
  if (!DIGITS.test(text)) return M.duration;
  const days = Number(text);
  return inRange(days, 1, DURATION_MAX_DAYS) ? undefined : M.duration;
}

function reviewDateError(value: string): string | undefined {
  const text = value.trim();
  if (text === "") return undefined;
  if (!DATE_SHAPE.test(text)) return M.dateFormat;
  return isCalendarDate(text) ? undefined : M.dateMissing;
}

/** 칸별 검사. 어긴 칸만 키가 있다 */
export function validateDraftItem(draft: DraftItem): DraftErrors {
  const checks: [keyof DraftErrors, string | undefined][] = [
    ["type", PRESCRIPTION_TYPES.includes(draft.type) ? undefined : M.type],
    ["title", inRange(codePoints(draft.title), 1, TITLE_MAX) ? undefined : M.title],
    ["detail", inRange(codePoints(draft.detail), 0, DETAIL_MAX) ? undefined : M.detail],
    ["duration_days", durationError(draft.duration_days)],
    ["review_date", reviewDateError(draft.review_date)],
  ];
  return Object.fromEntries(checks.filter(([, message]) => message !== undefined));
}

/** 칸 오류가 있는 항목이 하나라도 있는지(카드 편집·직접 처방이 함께 쓴다) */
export function hasDraftErrors(items: readonly DraftItem[]): boolean {
  return items.some((item) => Object.keys(validateDraftItem(item)).length > 0);
}

function inRange(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

/** 새 항목 ID 재추첨 상한. 62^8가지라 정상 난수로는 닿지 않는다(고장 난 난수 함수에서 무한 반복 방지) */
const ID_ATTEMPTS_MAX = 100;

/** 새 항목 ID: `d_` + 영숫자 8자. `existingIds`와 겹치면 다시 뽑고, 상한을 넘으면 던진다 */
export function newItemId(
  existingIds: readonly string[],
  random: () => number = Math.random,
): string {
  for (let attempt = 0; attempt < ID_ATTEMPTS_MAX; attempt += 1) {
    const chars = Array.from(
      { length: ID_LENGTH },
      () => ID_CHARS[Math.floor(random() * ID_CHARS.length)],
    );
    const id = `d_${chars.join("")}`;
    if (!existingIds.includes(id)) return id;
  }
  throw new Error(`새 항목 ID를 ${ID_ATTEMPTS_MAX}번 안에 만들지 못했다`);
}
