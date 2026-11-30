// 화면 ③ 상태 훅 테스트(`docs/specs/frontend-doctor-status.md` '조회 규칙'·'SSE 구독과 재조회 대상'): 자원 6개와 SSE 재조회.
// 추이·추천 카드는 훅 값으로 확인하고(화면 표시는 IntakeTrend·RecommendationCard 테스트), 나머지는 같은 훅 값을 그린 화면으로 확인한다.
import { act, render, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { http } from "msw";
import { MemoryRouter } from "react-router";

import { SystemEventsProvider } from "../../api/events";
import { NS10_CARD_ID } from "../../mocks/clinicalFixtures";
import { errorHandlers } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { deferred } from "../../test/deferred";
import {
  bump,
  DOCTOR_RESOURCES,
  doctorEvents,
  makePrescription,
  openAndSettle,
  patientLink,
  publishSystem,
  region,
  resourceCounts,
  updateClinical,
  waitForDoctorReady,
} from "../../test/doctorScreen";
import { recordApiRequests } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import { createMockConnect } from "../../test/mockConnect";
import { DoctorView } from "./DoctorPage";
import { useDoctorScreen, type DoctorScreen } from "./useDoctorScreen";

/** 훅을 부르고 그 값을 화면 ③ 본문으로 그린다. 렌더마다 마지막 훅 값을 `onScreen`으로 알린다 */
function Harness({
  patientId,
  onScreen,
}: {
  patientId: string | null;
  onScreen: (screen: DoctorScreen) => void;
}) {
  const screen = useDoctorScreen(patientId);
  useEffect(() => {
    onScreen(screen);
  });
  return <DoctorView patientId={patientId} screen={screen} />;
}

/** 훅과 본문을 그린다(첫 표시를 기다리지 않는다) */
function mountHarness(patientId: string | null) {
  const { requests } = recordApiRequests();
  const mock = createMockConnect();
  let latest: DoctorScreen | null = null;
  render(
    <MemoryRouter>
      <SystemEventsProvider connect={mock.connect}>
        <Harness
          patientId={patientId}
          onScreen={(s) => {
            latest = s;
          }}
        />
      </SystemEventsProvider>
    </MemoryRouter>,
  );
  const current = (): DoctorScreen => {
    if (latest === null) throw new Error("훅 값이 아직 없다");
    return latest;
  };
  return { requests, mock, current };
}

/** 훅과 본문을 그리고 첫 표시와 첫 `open` 재조회가 끝날 때까지 기다린다 */
async function renderHarness(patientId: string | null) {
  const harness = mountHarness(patientId);
  await waitForDoctorReady();
  await openAndSettle(harness.mock, harness.requests, patientId);
  return harness;
}

const NEW_RX = makePrescription(
  { prescription_id: "rx_new_NS10" },
  { type: "dietitian_referral", title: "영양사 상담 의뢰" },
);

describe("useDoctorScreen", () => {
  describe("patientStatus", () => {
    it("보는 환자가 없으면 none이다", async () => {
      const { current } = await renderHarness(null);

      expect(current().patientStatus).toBe("none");
    });

    it("목록을 읽는 동안은 pending이고, 목록에 있으면 available이 된다", async () => {
      const gate = deferred<void>();
      server.use(
        http.get("/api/patients", async () => {
          await gate.promise;
          return undefined;
        }),
      );
      const { current } = mountHarness("NS10");
      await waitFor(() => expect(current().detail.view).toBe("ready"));

      expect(current().patientStatus).toBe("pending");
      gate.resolve();
      await waitFor(() => expect(current().patientStatus).toBe("available"));
    });

    it("목록을 읽었고 그 목록에 없으면 unknown이다", async () => {
      const { current } = mountHarness("NS99");

      await waitFor(() => expect(current().patients.view).toBe("ready"));
      expect(current().patientStatus).toBe("unknown");
    });

    it("목록을 읽지 못하면(unreachable) 확인할 수 없으므로 available이다", async () => {
      server.use(errorHandlers.patients("server"));
      const { current } = mountHarness("NS10");

      await waitFor(() => expect(current().patients.view).toBe("unreachable"));
      expect(current().patientStatus).toBe("available");
    });
  });

  it("보는 환자가 없으면 환자 목록만 읽는다", async () => {
    const { requests, current } = await renderHarness(null);

    expect(current().patients.view).toBe("ready");
    expect(current().detail.view).toBe("loading");
    expect(requests.filter((r) => r.startsWith("GET /api/patients/"))).toEqual([]);
  });

  it("보는 환자의 자원 5개와 환자 목록을 읽는다(추이·추천 카드 포함)", async () => {
    const { current } = await renderHarness("NS10");

    expect(current().trend.data?.patient_id).toBe("NS10");
    expect(current().trend.data?.days.length).toBeGreaterThan(0);
    expect(current().recommendation.data?.recommendation_id).toBe(NS10_CARD_ID);
    expect(current().prescriptions.data?.[0]?.prescription_id).toBe("rx_fx_NS10");
  });

  it("intake.updated는 보는 환자의 추이를 다시 읽어 훅 값을 바꾼다", async () => {
    const { current } = await renderHarness("NS10");
    const firstDate = current().trend.data?.days[0]?.date;
    setFirstTrendEnergy(12.5);

    publishSystem(doctorEvents.intake("NS10"));

    await waitFor(() => expect(current().trend.data?.days[0]?.energy_pct).toBe(12.5));
    expect(current().trend.data?.days[0]?.date).toBe(firstDate);
  });

  it("recommendation.updated는 보는 환자의 추천 카드를 다시 읽어 훅 값을 바꾼다", async () => {
    const { current } = await renderHarness("NS10");
    renameCardFirstItem("다른 곳에서 바꾼 제목");

    publishSystem(doctorEvents.recUpdated("NS10"));

    await waitFor(() =>
      expect(current().recommendation.data?.items[0]?.title).toBe("다른 곳에서 바꾼 제목"),
    );
  });

  it("재연결 전체 재조회: 끊긴 동안 6개 자원이 모두 바뀌면 open 한 번에 각각 1건씩 다시 읽고 6개 값이 모두 새 값이 된다", async () => {
    const { requests, mock, current } = await renderHarness("NS10");
    expect(patientLink("NS02")).not.toHaveTextContent("NS02 새 이름");

    mock.disconnect();
    changeAllResources();
    // 연결이 끊긴 동안의 이벤트는 화면에 닿지 않는다
    publishSystem(doctorEvents.intake("NS10"));
    publishSystem(doctorEvents.recUpdated("NS10"));
    publishSystem(doctorEvents.prescription("NS10"));
    const before = resourceCounts(requests, "NS10");

    act(() => mock.open());

    await waitFor(() =>
      expect(resourceCounts(requests, "NS10")).toEqual(bump(before, DOCTOR_RESOURCES)),
    );
    // 6개 값: 패널 4개(목록·요약·경고·처방 이력)와 훅 값 2개(추이·추천 카드)
    await waitFor(() => {
      expect(patientLink("NS02")).toHaveTextContent("NS02 새 이름");
      expect(within(region("요약")).getByText("저염식")).toBeInTheDocument();
      expect(within(region("섭취 부족 위험")).getByText("5끼")).toBeInTheDocument();
      expect(within(region("처방 이력")).getByText(/영양사 상담 의뢰/)).toBeInTheDocument();
      expect(current().trend.data?.days[0]?.energy_pct).toBe(12.5);
      expect(current().trend.data?.prescriptions.map((p) => p.prescription_id)).toContain(
        "rx_new_NS10",
      );
      expect(current().recommendation.data?.items[0]?.title).toBe("재연결 뒤 새 제목");
    });
    // 다시 읽은 요청은 각 자원 1건뿐이다
    await flushApiRequest();
    expect(resourceCounts(requests, "NS10")).toEqual(bump(before, DOCTOR_RESOURCES));
  });
});

/** NS10 카드의 첫 항목 제목을 바꾼다 */
function renameCardFirstItem(title: string): void {
  updateClinical((clinical) => ({
    recommendations: clinical.recommendations.map((card) =>
      card.recommendation_id === NS10_CARD_ID
        ? {
            ...card,
            items: card.items.map((item, i) => (i === 0 ? { ...item, title } : item)),
          }
        : card,
    ),
  }));
}

/** 환자 목록·상세·추이·경고·추천 카드·처방 이력을 모두 바꾼다 */
function changeAllResources(): void {
  mockState.update((state) => ({
    ...state,
    patients: state.patients.map((p) =>
      p.patient_id === "NS02" ? { ...p, display_name: "NS02 새 이름" } : p,
    ),
  }));
  updateClinical((clinical) => {
    const detail = clinical.details.NS10!;
    const alert = clinical.alerts.NS10!;
    return {
      details: { ...clinical.details, NS10: { ...detail, diet_restrictions: "저염식" } },
      alerts: { ...clinical.alerts, NS10: { ...alert, unrecorded_meals: 5 } },
      prescriptions: [...clinical.prescriptions, NEW_RX],
    };
  });
  setFirstTrendEnergy(12.5);
  renameCardFirstItem("재연결 뒤 새 제목");
}

/** NS10 추이 첫날(시연일 이전 이력의 첫 행)의 열량 %를 바꾼다 */
function setFirstTrendEnergy(pct: number): void {
  updateClinical((clinical) => ({
    history: {
      ...clinical.history,
      NS10: (clinical.history.NS10 ?? []).map((d, i) => (i === 0 ? { ...d, energy_pct: pct } : d)),
    },
  }));
}
