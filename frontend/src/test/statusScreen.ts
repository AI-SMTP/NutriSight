// 화면 ④ 시스템 처리 상태 테스트 도우미. 시계 고정은 화면 ①②와 같은 `useMealScreenEnv`를 쓴다.
// 사진 표는 이름이 "사진 처리 상태"인 표이고, 행은 환자 칸의 `data-testid="patient-<환자 ID>"`로 찾는다.
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import type { PhotoStatusView } from "../api/photos";
import type { Meal } from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";
import { eventBus } from "../mocks/eventBus";
import { DEMO_DATE } from "../mocks/fixtures";
import { listPhotoViews } from "../mocks/mealActions";
import { findPlan } from "../mocks/operations";
import { server } from "../mocks/server";
import { mockState } from "../mocks/state";

export { localTime, useMealScreenEnv as useStatusScreenEnv } from "./mealScreen";

/** 사진 목록 조회 경로(쿼리 제외). `recordApiRequests()`의 기록과 맞춘다 */
const PHOTOS_GET = "GET /api/photos";

/** 사진 표("사진 처리 상태")가 보일 때까지 기다린다 */
export async function waitForPhotoTable(): Promise<HTMLElement> {
  return screen.findByRole("table", { name: "사진 처리 상태" });
}

/** 표의 데이터 행(머리글 제외) */
export function dataRows(): HTMLElement[] {
  const table = screen.queryByRole("table", { name: "사진 처리 상태" });
  if (table === null) return [];
  return within(table)
    .getAllByRole("row")
    .filter((row) => within(row).queryAllByRole("cell").length > 0);
}

/** 환자 ID의 행. 없으면 `null` */
export function queryPhotoRow(name: string): HTMLElement | null {
  return dataRows().find((row) => within(row).queryByTestId(`patient-${name}`) !== null) ?? null;
}

/** 환자 ID의 행 */
export function photoRow(name: string): HTMLElement {
  const row = queryPhotoRow(name);
  if (row === null) throw new Error(`${name} 행이 없다`);
  return row;
}

/** 행의 열 하나(`data-column` 값: patient·status·stage·outcome·error·time) */
export function cellOf(name: string, column: string): HTMLElement {
  const cell = photoRow(name).querySelector<HTMLElement>(`[data-column="${column}"]`);
  if (cell === null) throw new Error(`${name} 행에 ${column} 열이 없다`);
  return cell;
}

/** 행의 상태 문구가 `expected`가 될 때까지 기다린다 */
export async function waitForStatus(name: string, expected: string): Promise<void> {
  await waitFor(() => expect(statusText(name)).toBe(expected));
}

/** 행의 상태 문구(재시도 버튼 글자 제외) */
export function statusText(name: string): string {
  return within(cellOf(name, "status")).getByTestId("status-label").textContent ?? "";
}

/** 기록된 요청 중 사진 목록 조회만 */
export function photoGets(requests: readonly string[]): string[] {
  return requests.filter((r) => r === PHOTOS_GET);
}

/** 모의 서버의 지금 상태로 만든 사진 목록 응답 */
export function currentRows(meal: Meal = "lunch", date = DEMO_DATE): PhotoStatusView[] {
  const state = mockState.get();
  const plan = findPlan(state, date, meal);
  if (!plan) throw new Error(`${date} ${meal} 배식 계획이 없다`);
  return listPhotoViews(state, plan);
}

/** 한 환자의 행을 덮어쓴 목록 */
export function patchRow(
  rows: readonly PhotoStatusView[],
  patientId: string,
  patch: Partial<PhotoStatusView>,
): PhotoStatusView[] {
  return rows.map((row) => (row.patient_id === patientId ? { ...row, ...patch } : row));
}

/**
 * 이후 사진 목록 조회의 응답을 `rows()`의 값으로 덮는다(모의 상태와 무관하게 응답을 직접 정한다).
 * `recordApiRequests()`보다 먼저 부른다.
 */
export function overridePhotoList(rows: () => readonly PhotoStatusView[]): void {
  server.use(http.get("/api/photos", () => HttpResponse.json([...rows()])));
}

/** 모의 이벤트 버스로 시스템 이벤트를 보낸다(연결이 `open`된 동안만 화면에 닿는다) */
export function publishSystem(event: SystemEvent): void {
  act(() => {
    eventBus.publishSystem(event);
  });
}
