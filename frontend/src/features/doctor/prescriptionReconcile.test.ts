// 직접 처방 제출 묶음 대조(`docs/specs/frontend-doctor-status.md` '직접 처방'의 응답을 받지 못한 경우 2번).
import { makeDirectPrescription as direct } from "../../test/directPrescription";
import { matchesSubmission } from "./prescriptionReconcile";

const BUNDLE = { patientId: "NS03", itemIds: ["d_a", "d_b"] } as const;

describe("matchesSubmission", () => {
  it("같은 환자의 직접 처방이 항목 ID 집합이 같으면 일치로 본다(순서 무관)", () => {
    const list = [direct("rx_1", ["d_x"]), direct("rx_2", ["d_b", "d_a"])];
    expect(matchesSubmission(list, BUNDLE)).toBe(true);
  });

  it.each([
    ["빈 이력", []],
    ["다른 환자", [direct("rx_1", ["d_a", "d_b"], "NS10")]],
    ["항목 일부만 같음", [direct("rx_1", ["d_a"])]],
    ["항목이 더 많음", [direct("rx_1", ["d_a", "d_b", "d_c"])]],
    ["같은 개수지만 다른 항목", [direct("rx_1", ["d_a", "d_c"])]],
  ])("일치하지 않음: %s", (_label, list) => {
    expect(matchesSubmission(list, BUNDLE)).toBe(false);
  });

  it("추천에서 확정한 처방(recommendation_id 있음)은 항목 ID 집합이 같아도 일치로 보지 않는다", () => {
    const fromCard = { ...direct("rx_1", ["d_a", "d_b"]), recommendation_id: "rec_1" };
    expect(matchesSubmission([fromCard], BUNDLE)).toBe(false);
  });
});
