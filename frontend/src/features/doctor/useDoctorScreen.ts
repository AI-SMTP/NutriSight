/**
 * 화면 ③ 상태 훅(`docs/specs/frontend-doctor-status.md` '조회 규칙'·'SSE 구독과 재조회 대상').
 *
 * - 자원 6개: 환자 목록(키 고정)과 보는 환자의 상세·추이·경고·추천 카드·처방 이력(키 = 환자 ID).
 *   순서·키 전환·실패 규칙은 `useResource`가 맡는다. 환자를 바꾸면 이전 환자의 데이터는 같은 렌더에서 지워진다.
 * - 보는 환자가 없으면(`/doctor`) 환자별 자원의 키가 `null`이라 읽지 않는다.
 * - SSE: 이벤트를 받으면 `doctorRefetchTargets`가 고른 자원만 다시 읽는다. 연결 `open`(첫 연결·재연결)마다
 *   보이는 자원 전부를 다시 읽는다(키가 `null`인 자원은 `refetch()`가 요청을 보내지 않는다).
 * - 환자 확인 여부(`patientStatus`)를 여기서 한 번 정한다. 본문은 이 값으로만 갈라진다(참조 문서 '조회 규칙':
 *   목록에 없는 ID는 목록 조회가 끝난 뒤 안내한다. 목록을 읽지 못하면 확인할 수 없으므로 패널을 그린다).
 * - 추이·추천 카드 자원은 패널이 붙기 전에도 여기서 읽고 갱신한다(이후 패널은 이 값을 그린다).
 */
import { useSystemEvents } from "../../api/events";
import {
  getAlert,
  getIntakeTrend,
  getPatient,
  getRecommendation,
  listPatients,
  listPrescriptions,
  type Alert,
  type IntakeTrend,
  type PatientDetail,
  type PatientListItem,
  type Prescription,
  type Recommendation,
} from "../../api/patients";
import { doctorRefetchTargets, type DoctorResource } from "../shared/eventRouting";
import { useResource, type Resource } from "../shared/useResource";

/** 환자 목록 자원의 고정 키 */
const PATIENTS_KEY = "patients";

/**
 * 보는 환자의 확인 여부.
 * - `none`: 보는 환자가 없다(`/doctor`)
 * - `pending`: 목록을 읽는 중이라 아직 모른다(환자 패널을 그리지 않는다)
 * - `unknown`: 목록을 읽었고 그 목록에 없다
 * - `available`: 목록에 있거나, 목록을 읽지 못해 확인할 수 없다(패널을 그린다)
 */
export type PatientStatus = "none" | "pending" | "unknown" | "available";

export interface DoctorScreen extends ScreenResources {
  patientStatus: PatientStatus;
}

interface ScreenResources {
  patients: Resource<PatientListItem[]>;
  detail: Resource<PatientDetail>;
  trend: Resource<IntakeTrend>;
  /** 판정이 없으면 `data`가 `null`이다 */
  alert: Resource<Alert | null>;
  /** 카드가 없으면 `data`가 `null`이다 */
  recommendation: Resource<Recommendation | null>;
  prescriptions: Resource<Prescription[]>;
}

// 이벤트 표의 자원 이름 전체가 `ScreenResources`의 키와 같아야 한다(빠지면 타입 검사가 실패한다)
type ResourceTable = { [R in DoctorResource]: ScreenResources[R] };

function patientStatusOf(
  patientId: string | null,
  patients: ScreenResources["patients"],
): PatientStatus {
  if (patientId === null) return "none";
  if (patients.view === "loading") return "pending";
  const listed = patients.data?.some((p) => p.patient_id === patientId) ?? true;
  return patients.view === "ready" && !listed ? "unknown" : "available";
}

export function useDoctorScreen(patientId: string | null): DoctorScreen {
  // 키가 `null`이면 `load`를 부르지 않으므로 아래 `id`는 늘 보는 환자 ID다
  const id = patientId ?? "";
  const resources: ResourceTable = {
    patients: useResource({ key: PATIENTS_KEY, load: (signal) => listPatients({ signal }) }),
    detail: useResource({ key: patientId, load: (signal) => getPatient(id, { signal }) }),
    trend: useResource({
      key: patientId,
      load: (signal) => getIntakeTrend(id, undefined, { signal }),
    }),
    alert: useResource({ key: patientId, load: (signal) => getAlert(id, { signal }) }),
    recommendation: useResource({
      key: patientId,
      load: (signal) => getRecommendation(id, { signal }),
    }),
    prescriptions: useResource({
      key: patientId,
      load: (signal) => listPrescriptions(id, { signal }),
    }),
  };

  useSystemEvents({
    onSystemEvent: (event) => {
      for (const target of doctorRefetchTargets(event, patientId)) void resources[target].refetch();
    },
    // 첫 마운트 때는 이펙트 조회와 첫 open 재조회가 겹쳐 자원마다 GET 2건이 나간다. 참조 문서 'SSE 구독과 재조회 대상'("open마다 보이는
    // 자원 전부")대로 두며, `useResource` 번호 규칙으로 마지막 응답만 반영되므로 안전하다
    onOpen: () => {
      for (const resource of Object.values(resources)) void resource.refetch();
    },
  });

  return { ...resources, patientStatus: patientStatusOf(patientId, resources.patients) };
}
