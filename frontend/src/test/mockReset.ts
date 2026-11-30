// 모의 상태 초기화 도우미. 경고 시나리오를 비워(모든 환자 수준 유지) 처리 단계만 보는 기존 테스트가
// 기본 시연 시나리오(NS03 상승·NS10 바뀜)에 흔들리지 않게 한다.
import type { StateOverrides } from "../mocks/fixtures";
import { mockState } from "../mocks/state";

/** `overrides`를 얹되 경고 시나리오는 비운 상태로 되돌린다 */
export function resetSteady(overrides: StateOverrides = {}): void {
  mockState.reset({ ...overrides, alertScenarios: {} });
}
