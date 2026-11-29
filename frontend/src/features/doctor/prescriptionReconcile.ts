/**
 * 직접 처방 제출 묶음 대조(`docs/specs/frontend-doctor-status.md` '직접 처방'의 응답을 받지 못한 경우 2번). 순수 함수만 둔다.
 *
 * - 대조 기준은 편집 중인 값이 아니라 보낼 때 잡은 제출 묶음(환자 ID와 항목 `item_id` 집합)이다.
 * - 그 환자의 `recommendation_id = null`이고 `item_id` 집합이 묶음과 같은 처방이 있으면 일치다(순서 무관).
 *   새 항목 ID는 무작위 8자라 다른 처방과 겹치지 않는다고 본다.
 */
import type { Prescription } from "../../api/patients";

export interface SubmissionKey {
  readonly patientId: string;
  readonly itemIds: readonly string[];
}

function sameIdSet(prescription: Prescription, wanted: ReadonlySet<string>): boolean {
  const ids = new Set(prescription.items.map((item) => item.item_id));
  return ids.size === wanted.size && [...wanted].every((id) => ids.has(id));
}

export function matchesSubmission(
  prescriptions: readonly Prescription[],
  { patientId, itemIds }: SubmissionKey,
): boolean {
  const wanted = new Set(itemIds);
  return prescriptions.some(
    (p) => p.patient_id === patientId && p.recommendation_id === null && sameIdSet(p, wanted),
  );
}
