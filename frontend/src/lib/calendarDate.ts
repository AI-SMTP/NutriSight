/**
 * 달력 날짜(`YYYY-MM-DD`) 판정과 날짜 산술. 모의 API와 화면이 함께 쓴다.
 *
 * - 범위는 Python `date`가 받는 0001-01-01~9999-12-31과 같다(`backend/app/api/schemas.py`의 `review_date`).
 * - 시스템 시계·`Date` 객체를 쓰지 않고 정수 산술로만 계산한다. `Date`의 UTC 변환은 0~99년을
 *   1900년대로 바꾸므로 `0099-02-28` 같은 날짜를 잘못 다룬다.
 */

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

const MONTH_DAYS: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1]!;
}

interface Ymd {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function parse(text: string): Ymd | null {
  const match = DATE_TEXT.exec(text);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** `YYYY-MM-DD` 전체 일치이고 실제로 있는 날짜(0001-01-01~9999-12-31)인지 */
export function isCalendarDate(text: string): boolean {
  return parse(text) !== null;
}

/** 달력 날짜의 일련번호(그레고리력 역산). 기준점과 무관한 일련번호라 두 값의 차이만 뜻이 있다 */
function toOrdinal({ year, month, day }: Ymd): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe;
}

function fromOrdinal(ordinal: number): Ymd {
  const era = Math.floor(ordinal / 146097);
  const doe = ordinal - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

/** 앞을 0으로 채워 `width`자리로 맞춘다 */
export function zeroPad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** 달력 날짜에 `days`일을 더한 날짜. 달력 날짜가 아니면 던진다 */
export function addDays(text: string, days: number): string {
  const ymd = parse(text);
  if (!ymd) throw new Error(`달력 날짜가 아니다: ${text}`);
  const { year, month, day } = fromOrdinal(toOrdinal(ymd) + days);
  return `${zeroPad(year, 4)}-${zeroPad(month, 2)}-${zeroPad(day, 2)}`;
}
