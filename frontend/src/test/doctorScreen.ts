// 화면 ③ 환자별 대시보드 테스트 도우미.
// - 패널은 이름 있는 영역(region)으로 찾는다: "환자 목록", "요약", "섭취 부족 위험", "처방 이력".
// - 요청 기록(`recordApiRequests()`)은 `"GET /api/patients/NS10/alert"` 형태다. 자원별 요청 수는 `resourceCounts`로 센다.
// - 이벤트·연결 `open` 테스트는 첫 `open` 재조회를 끝낸 뒤(`renderDoctor`) 상태를 바꿔, 변화가 그 경로 때문임을 보인다.
import { act, screen, waitFor, within } from "@testing-library/react";

import type { Prescription, RecommendationItem } from "../api/patients";
import type { SystemEvent } from "../api/systemEvents";
import { doctorPatientPath } from "../app/screens";
import type { DoctorResource } from "../features/shared/eventRouting";
import { withClinical } from "../mocks/clinical";
import { mealOrderId } from "../mocks/fixtures";
import { mockState } from "../mocks/state";
import type { MockClinical } from "../mocks/types";
import { recordApiRequests } from "./heldRequests";
import { flushApiRequest } from "./mealScreen";
import { createMockConnect, type MockConnect } from "./mockConnect";
import { renderRoute } from "./renderRoute";

export { publishSystem } from "./statusScreen";

/** 화면 ③ 자원 6개(정본 순서) */
export const DOCTOR_RESOURCES: readonly DoctorResource[] = [
  "patients",
  "detail",
  "trend",
  "alert",
  "recommendation",
  "prescriptions",
];

/** 환자별 자원의 경로 꼬리(`/api/patients/{id}` 뒤) */
const PATIENT_SUFFIX: Readonly<Record<Exclude<DoctorResource, "patients">, string>> = {
  detail: "",
  trend: "/intake",
  alert: "/alert",
  recommendation: "/recommendation",
  prescriptions: "/prescriptions",
};

/** 자원 하나의 조회 요청 기록 문자열(쿼리 제외) */
function resourceGet(resource: DoctorResource, patientId: string): string {
  return resource === "patients"
    ? "GET /api/patients"
    : `GET /api/patients/${patientId}${PATIENT_SUFFIX[resource]}`;
}

/** 보는 환자(없으면 `null`)에서 보이는 자원. 환자가 없으면 환자 목록뿐이다 */
function visibleResources(patientId: string | null): readonly DoctorResource[] {
  return patientId === null ? ["patients"] : DOCTOR_RESOURCES;
}

/**
 * 보이는 자원별 조회 요청 수(`DOCTOR_RESOURCES` 순서). 환자가 없으면 `[환자 목록 수]` 하나다.
 */
export function resourceCounts(requests: readonly string[], patientId: string | null): number[] {
  return visibleResources(patientId).map((resource) => {
    const get = resourceGet(resource, patientId ?? "");
    return requests.filter((r) => r === get).length;
  });
}

/** `before`(`resourceCounts` 결과)에서 `targets` 자원만 `by`씩 더한 값 */
export function bump(
  before: readonly number[],
  targets: readonly DoctorResource[],
  by = 1,
): number[] {
  return before.map((n, i) => n + (targets.includes(DOCTOR_RESOURCES[i]!) ? by : 0));
}

/** 이름이 `name`인 영역 */
export function region(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

/** 환자 목록의 그 환자 행 링크(환자별 주소로 찾는다) */
export function patientLink(patientId: string): HTMLElement {
  const href = doctorPatientPath(patientId);
  const link = within(region("환자 목록"))
    .getAllByRole("link")
    .find((a) => a.getAttribute("href") === href);
  if (link === undefined) throw new Error(`${patientId} 행이 없다`);
  return link;
}

/** 환자 목록과 모든 패널이 "불러오는 중…"을 벗어날 때까지 기다린다 */
export async function waitForDoctorReady(): Promise<void> {
  const list = await screen.findByRole("region", { name: "환자 목록" });
  await waitFor(() => expect(within(list).queryAllByRole("link").length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.queryByText("불러오는 중…")).not.toBeInTheDocument());
}

/** `open`을 보내고 보이는 자원의 재조회가 각각 1건씩 나간 뒤 끝날 때까지 기다린다 */
export async function openAndSettle(
  mock: MockConnect,
  requests: readonly string[],
  patientId: string | null,
): Promise<void> {
  const before = resourceCounts(requests, patientId);
  act(() => mock.open());
  await waitFor(() =>
    expect(resourceCounts(requests, patientId)).toEqual(before.map((n) => n + 1)),
  );
  await flushApiRequest();
}

/**
 * 요청 기록 → 모의 연결로 화면 그리기 → 첫 표시 → 첫 `open` 재조회 완료까지 준비한다.
 * 응답 덮어쓰기(`server.use`)는 이보다 먼저 부른다.
 */
export async function renderDoctor(path: string, patientId: string | null) {
  const { requests } = recordApiRequests();
  const mock = createMockConnect();
  renderRoute(path, mock.connect);
  await waitForDoctorReady();
  await openAndSettle(mock, requests, patientId);
  return { requests, mock };
}

/** 모의 임상 상태를 `patch`의 결과로 바꾼다(받은 상태는 고치지 않는다) */
export function updateClinical(patch: (clinical: MockClinical) => Partial<MockClinical>): void {
  mockState.update((state) => withClinical(state, patch(state.clinical)));
}

/** 패널(영역 `regionName`)에서 항목 이름(`dt`) 옆의 값(`dd`) 글자 */
export function fieldValue(regionName: string, label: string): string {
  const term = within(region(regionName)).getByText(label, { selector: "dt" });
  return term.nextElementSibling?.textContent ?? "";
}

/** 테스트용 확정 처방. 항목 하나(기본: 경구영양보충, 제목 `<처방 ID> 항목`)를 담는다 */
export function makePrescription(
  overrides: Partial<Prescription> & Pick<Prescription, "prescription_id">,
  item: Partial<RecommendationItem> = {},
): Prescription {
  const id = overrides.prescription_id;
  return {
    patient_id: "NS10",
    recommendation_id: null,
    status: "confirmed",
    confirmed_at: "2026-11-27T11:00:00.000000",
    items: [
      {
        item_id: `${id}_1`,
        type: "ons",
        title: `${id} 항목`,
        detail: "",
        duration_days: null,
        review_date: null,
        added_by: "doctor",
        evidence: [],
        ...item,
      },
    ],
    ...overrides,
  };
}

const AT = "2026-11-27T12:55:00+09:00";

/** 화면 ③ 이벤트 6종 생성기(데이터는 계약의 최소 필드) */
export const doctorEvents = {
  intake: (patientId: string): SystemEvent => ({
    name: "intake.updated",
    data: {
      patient_id: patientId,
      meal_order_id: mealOrderId(patientId, "2026-11-27", "lunch"),
      date: "2026-11-27",
      at: AT,
    },
  }),
  alert: (patientId: string): SystemEvent => ({
    name: "alert.changed",
    data: {
      patient_id: patientId,
      alert_id: "a1",
      level: "warning",
      previous_level: "none",
      at: AT,
    },
  }),
  recCreated: (patientId: string): SystemEvent => ({
    name: "recommendation.created",
    data: { recommendation_id: "r1", patient_id: patientId, status: "active", at: AT },
  }),
  recUpdated: (patientId: string): SystemEvent => ({
    name: "recommendation.updated",
    data: {
      recommendation_id: "r1",
      patient_id: patientId,
      modified_by: "doctor",
      thread_id: null,
      at: AT,
    },
  }),
  prescription: (patientId: string): SystemEvent => ({
    name: "prescription.confirmed",
    data: { prescription_id: "p1", patient_id: patientId, recommendation_id: null, at: AT },
  }),
  photo: (patientId: string): SystemEvent => ({
    name: "photo.status_changed",
    data: {
      photo_id: "fx_lunch_NS09",
      patient_id: patientId,
      meal_plan_id: "2026-11-27_lunch_general",
      meal_order_id: mealOrderId(patientId, "2026-11-27", "lunch"),
      status: "queued",
      stage: null,
      at: AT,
    },
  }),
} as const;
