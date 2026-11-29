/**
 * 화면 ③ 값 표기 함수. 값이 `null`이면 "기록 없음"이다 (제안).
 * 시각은 서버 문자열의 날짜·시각 부분을 그대로 보인다(시간대 변환 없음, 시스템 시계를 읽지 않는다).
 */
import { DOCTOR_MESSAGES } from "./messages";

/** 반올림한 정수 % */
export function formatPct(value: number | null): string {
  return value === null ? DOCTOR_MESSAGES.noRecord : `${Math.round(value)}%`;
}

/** 소수 첫째 자리 값. 양수에 `+`를 붙이려면 `signed` */
export function formatDecimal(value: number, signed = false): string {
  const text = value.toFixed(1);
  return signed && value > 0 ? `+${text}` : text;
}

/** `YYYY-MM-DDTHH:MM…` → `YYYY-MM-DD HH:MM` */
export function formatStamp(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

/** 기간 `시작 ~ 끝`. 한쪽이라도 없으면 "기록 없음" */
export function formatPeriod(start: string | null, end: string | null): string {
  return start === null || end === null ? DOCTOR_MESSAGES.noRecord : `${start} ~ ${end}`;
}
