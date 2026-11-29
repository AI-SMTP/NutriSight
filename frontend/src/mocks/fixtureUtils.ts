// 모의 픽스처와 주입 표시가 함께 쓰는 도우미: 발주 ID 조립, 테스트 주입값 덮어쓰기 규칙, 주입 표시 소모.
// `fixtures.ts`와 `clinicalFixtures.ts`가 모두 가져오므로 둘 중 어느 쪽도 가져오지 않는다(순환 방지).
import type { Meal } from "../api/provisional";

/** 발주 ID (data-model.md 4절 예: `NS07_2026-11-23_lunch`) */
export function mealOrderId(patientId: string, date: string, meal: Meal): string {
  return `${patientId}_${date}_${meal}`;
}

/** 주입한 ID가 모두 픽스처에 있는지 확인한다. 오타를 조용히 넘기지 않도록 던진다 */
export function assertKnownIds(
  label: string,
  ids: Iterable<string>,
  known: Iterable<string>,
): void {
  const knownSet = new Set(known);
  const unknown = [...ids].filter((id) => !knownSet.has(id));
  if (unknown.length > 0) {
    throw new Error(`픽스처에 없는 ${label} ID: ${unknown.join(", ")}`);
  }
}

/** 목록에서 `id`와 같은 첫 항목을 뺀 새 목록. `id`가 없거나 목록에 없으면 `null` */
export function withoutFirst(list: readonly string[], id: string | null): string[] | null {
  const index = id === null ? -1 : list.indexOf(id);
  if (index < 0) return null;
  return [...list.slice(0, index), ...list.slice(index + 1)];
}

/** ID별 값 표에 덮어쓰기를 얹는다. 같은 ID는 교체하고, `null`이면 뺀다. 새 객체를 돌려준다 */
export function applyRecordOverrides<T>(
  records: Readonly<Record<string, T>>,
  overrides: Readonly<Record<string, T | null>>,
): Record<string, T> {
  const merged: Record<string, T | null> = { ...records, ...overrides };
  return Object.fromEntries(
    Object.entries(merged).filter((entry): entry is [string, T] => entry[1] !== null),
  );
}
