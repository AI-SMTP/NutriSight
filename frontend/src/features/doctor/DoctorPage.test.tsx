// 화면 ③ 환자 선택과 요약·경고·처방 이력 패널 테스트(`docs/specs/frontend-doctor-status.md` '목표 흐름'·'라우트와 레이아웃'·'조회 규칙'·'SSE 구독과 재조회 대상').
// 기본 MSW 핸들러와 픽스처를 쓴다. 초기 판정: NS01 판정 없음(`null`), NS03 주의, NS10 경고, 나머지 정상.
// NS10은 추천 카드와 직접 작성 처방 한 건(`rx_fx_NS10`)이 있다.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import type { Alert, PatientDetail } from "../../api/patients";
import { doctorPatientPath } from "../../app/screens";
import { errorHandlers } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { mockState } from "../../mocks/state";
import { deferred } from "../../test/deferred";
import {
  bump,
  doctorEvents,
  fieldValue,
  makePrescription,
  patientLink,
  publishSystem,
  region,
  renderDoctor,
  resourceCounts,
  updateClinical,
  waitForDoctorReady,
} from "../../test/doctorScreen";
import { recordApiRequests } from "../../test/heldRequests";
import { flushApiRequest } from "../../test/mealScreen";
import { renderRoute } from "../../test/renderRoute";

const summaryValue = (label: string) => fieldValue("요약", label);
const alertValue = (label: string) => fieldValue("섭취 부족 위험", label);

/** 모의 상태의 그 환자 판정 */
function alertOf(patientId: string): Alert {
  const alert = mockState.get().clinical.alerts[patientId];
  if (!alert) throw new Error(`${patientId} 판정이 없다`);
  return alert;
}

describe("화면 ③ 환자 목록", () => {
  it("/doctor는 환자 10명의 이름·병실·경고 배지를 보이고 본문은 '환자를 고르세요'다", async () => {
    renderRoute("/doctor");
    await waitForDoctorReady();

    const links = within(region("환자 목록")).getAllByRole("link");
    expect(links).toHaveLength(10);
    expect(patientLink("NS01")).toHaveTextContent("301호");
    expect(patientLink("NS01")).toHaveTextContent("판정 없음");
    expect(patientLink("NS02")).toHaveTextContent("정상");
    expect(patientLink("NS03")).toHaveTextContent("주의");
    expect(patientLink("NS10")).toHaveTextContent("305호");
    expect(patientLink("NS10")).toHaveTextContent("경고");
    expect(screen.getByText("환자를 고르세요")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "요약" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "대화" })).not.toBeInTheDocument();
  });

  it("행은 환자별 주소로 가는 링크이고, 고른 환자만 aria-current=page다", async () => {
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    expect(patientLink("NS03")).toHaveAttribute("href", doctorPatientPath("NS03"));
    expect(patientLink("NS10")).toHaveAttribute("aria-current", "page");
    expect(patientLink("NS03")).not.toHaveAttribute("aria-current");
  });

  it("'주의' 경고 배지는 caution tone이고 추천 카드의 'AI 제안' 배지(accent)와 tone이 다르다", async () => {
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const caution = within(patientLink("NS03")).getByText("주의");
    const aiBadge = within(region("추천 카드")).getAllByText("AI 제안")[0]!;
    expect(caution).toHaveAttribute("data-tone", "caution");
    expect(aiBadge).toHaveAttribute("data-tone", "accent");
  });

  it("행을 누르면 그 환자의 대시보드로 바뀐다", async () => {
    const user = userEvent.setup();
    renderRoute("/doctor");
    await waitForDoctorReady();

    await user.click(patientLink("NS03"));
    await waitForDoctorReady();

    expect(patientLink("NS03")).toHaveAttribute("aria-current", "page");
    expect(within(region("요약")).getByRole("heading", { name: /NS03/ })).toBeInTheDocument();
    expect(alertValue("수준")).toBe("주의");
    expect(within(region("섭취 부족 위험")).getByText("주의")).toHaveAttribute(
      "data-tone",
      "caution",
    );
  });

  it("본문은 '환자 정보' 영역이고 환자 패널은 그 안에, 환자 목록·대화 영역은 그 밖에 있다", async () => {
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const main = region("환자 정보");
    for (const name of ["요약", "섭취 부족 위험", "처방 이력"]) {
      expect(within(main).getByRole("region", { name })).toBeInTheDocument();
    }
    expect(within(main).queryByRole("region", { name: "환자 목록" })).not.toBeInTheDocument();
    expect(within(main).queryByRole("complementary", { name: "대화" })).not.toBeInTheDocument();
  });

  it("목록에 없는 ID는 목록 조회가 끝난 뒤 '환자를 찾을 수 없습니다'를 보이고 목록은 그대로다", async () => {
    const gate = deferred<void>();
    server.use(
      http.get("/api/patients", async () => {
        await gate.promise;
        return undefined;
      }),
    );
    const { requests } = recordApiRequests();
    renderRoute("/doctor/NS99");
    await screen.findByRole("region", { name: "환자 목록" });
    // 목록 요청은 도착했지만 붙잡혀 있고, 그동안 NS99의 환자 자원 5개는 404로 끝난다
    await waitFor(() => expect(resourceCounts(requests, "NS99")).toEqual([1, 1, 1, 1, 1, 1]));
    await flushApiRequest();
    await flushApiRequest();

    expect(screen.queryByText("환자를 찾을 수 없습니다")).not.toBeInTheDocument();
    gate.resolve();

    expect(await screen.findAllByText("환자를 찾을 수 없습니다")).toHaveLength(1);
    expect(within(region("환자 목록")).getAllByRole("link")).toHaveLength(10);
    expect(screen.queryByRole("region", { name: "요약" })).not.toBeInTheDocument();
  });
});

describe("화면 ③ 요약·경고·처방 이력 패널", () => {
  it("요약 카드는 성별·나이·키·최근 체중과 30일 변화·BMI·질환·식사 제한·투석 여부·목표·최근 평가를 보인다", async () => {
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    expect(
      within(region("요약")).getByRole("heading", { name: "NS10 · 305호" }),
    ).toBeInTheDocument();
    expect(summaryValue("성별")).toBe("남성");
    expect(summaryValue("나이")).toBe("74세");
    expect(summaryValue("키")).toBe("167 cm");
    expect(summaryValue("최근 체중")).toBe("64.0 kg (2026-11-20 측정)");
    expect(summaryValue("30일 변화")).toBe("0.0 kg (0.0%)");
    expect(summaryValue("BMI")).toBe("22.9");
    expect(summaryValue("질환")).toBe("고혈압");
    expect(summaryValue("식사 제한")).toBe("기록 없음");
    expect(summaryValue("투석 여부")).toBe("해당 없음");
    expect(summaryValue("현재 목표")).toBe("열량 1800 kcal · 단백질 65 g · 진료팀 설정");
    const assessments = within(region("요약")).getAllByRole("listitem");
    expect(assessments.map((item) => item.textContent)).toEqual([
      "영양위험 선별: 위험 낮음 (2026-11-20)",
      "욕창: 없음 (2026-11-20)",
      "재급식 위험: 고위험 해당 없음 (2026-11-20)",
    ]);
  });

  it("요약 카드의 값이 null이면 '기록 없음'이고, 체중이 줄면 음수 변화를 보인다", async () => {
    const detail = mockState.get().clinical.details.NS09 as PatientDetail;
    server.use(
      http.get("/api/patients/NS09", () =>
        HttpResponse.json({
          ...detail,
          height_cm: null,
          bmi: null,
          latest_weight: null,
          conditions: [],
          assessments: [],
          target: { ...detail.target, source: "kdri" },
        }),
      ),
    );
    renderRoute("/doctor/NS09");
    await waitForDoctorReady();

    expect(summaryValue("성별")).toBe("여성");
    expect(summaryValue("키")).toBe("기록 없음");
    expect(summaryValue("BMI")).toBe("기록 없음");
    expect(summaryValue("최근 체중")).toBe("기록 없음");
    expect(summaryValue("30일 변화")).toBe("-1.5 kg (-3.1%)");
    expect(summaryValue("질환")).toBe("기록 없음");
    expect(summaryValue("투석 여부")).toBe("만성콩팥병(투석 안 함)");
    expect(summaryValue("현재 목표")).toBe("열량 1500 kcal · 단백질 50 g · 한국인 영양소 섭취기준");
    expect(summaryValue("최근 평가")).toBe("기록 없음");
  });

  it("경고 패널은 '섭취 부족 위험' 제목 아래 수준·부족 영양소·영양소별 평균 %와 연속 일수·근거 기간·미기록 끼니 수를 보인다", async () => {
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const panel = region("섭취 부족 위험");
    expect(within(panel).getByRole("heading", { name: "섭취 부족 위험" })).toBeInTheDocument();
    expect(alertValue("수준")).toBe("경고");
    expect(alertValue("부족 영양소")).toBe("열량, 단백질");
    expect(
      within(panel)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["열량 평균 44% · 최장 연속 부족 7일", "단백질 평균 41% · 최장 연속 부족 7일"]);
    expect(alertValue("근거 기간")).toBe("2026-11-20 ~ 2026-11-26");
    expect(alertValue("미기록 끼니")).toBe("0끼");
  });

  it("요약 영역 환자 이름 옆에 경고 수준 배지가 보이고 tone이 경고 수준과 같다", async () => {
    const user = userEvent.setup();
    renderRoute("/doctor/NS03");
    await waitForDoctorReady();

    const heading = within(region("요약")).getByRole("heading", { name: "NS03 · 302호" });
    const caution = within(region("요약")).getByText("주의");
    expect(caution).toHaveAttribute("data-tone", "caution");
    expect(caution.parentElement).toBe(heading.parentElement);

    await user.click(patientLink("NS01"));
    await waitForDoctorReady();
    const noAlert = within(region("요약")).getByText("판정 없음");
    expect(noAlert).toHaveAttribute("data-tone", "neutral");
    expect(within(region("요약")).getByRole("heading", { name: "NS01 · 301호" })).toBeVisible();
  });

  it("요약 영역 배지는 경고 판정을 불러오는 동안에는 보이지 않는다", async () => {
    const held = deferred<void>();
    server.use(
      http.get("/api/patients/NS03/alert", async () => {
        await held.promise;
        return HttpResponse.json(alertOf("NS03"));
      }),
    );
    renderRoute("/doctor/NS03");
    await waitFor(() =>
      expect(within(region("요약")).getByRole("heading", { name: "NS03 · 302호" })).toBeVisible(),
    );

    expect(within(region("요약")).queryByText("주의")).not.toBeInTheDocument();
    held.resolve();
    await waitFor(() => expect(within(region("요약")).getByText("주의")).toBeInTheDocument());
  });

  it("경고 패널의 영양소별 평균 칸은 부족 영양소만 data-short=true다", async () => {
    const user = userEvent.setup();
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const shortOf = () =>
      within(region("섭취 부족 위험"))
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-short"));
    expect(shortOf()).toEqual(["true", "true"]);

    await user.click(patientLink("NS03"));
    await waitForDoctorReady();
    expect(shortOf()).toEqual(["true", "false"]);

    await user.click(patientLink("NS02"));
    await waitForDoctorReady();
    expect(shortOf()).toEqual(["false", "false"]);
  });

  it("판정이 없으면(null) 경고 패널은 '판정 없음'이다", async () => {
    renderRoute("/doctor/NS01");
    await waitForDoctorReady();

    expect(within(region("섭취 부족 위험")).getByText("판정 없음")).toBeInTheDocument();
    expect(within(region("섭취 부족 위험")).queryByText("수준")).not.toBeInTheDocument();
  });

  it("경고 판정의 평균 %·기간이 null이면 '기록 없음', 부족 영양소가 없으면 '없음'이다", async () => {
    mockState.reset({
      clinical: {
        alerts: {
          NS02: {
            ...alertOf("NS02"),
            period_start: null,
            period_end: null,
            evidence: [{ nutrient: "energy", avg_pct: null, low_days_streak: 0 }],
          },
        },
      },
    });
    renderRoute("/doctor/NS02");
    await waitForDoctorReady();

    expect(alertValue("수준")).toBe("정상");
    expect(alertValue("부족 영양소")).toBe("없음");
    expect(alertValue("근거 기간")).toBe("기록 없음");
    expect(within(region("섭취 부족 위험")).getByRole("listitem")).toHaveTextContent(
      "열량 평균 기록 없음 · 최장 연속 부족 0일",
    );
  });

  it("처방 이력은 서버 순서 그대로 항목과 출처(추천에서 확정·직접 작성)를 보인다", async () => {
    const list = [
      makePrescription({ prescription_id: "rx_a", confirmed_at: "2026-11-20T09:00:00.000000" }),
      makePrescription({
        prescription_id: "rx_b",
        confirmed_at: "2026-11-26T15:30:00.000000",
        recommendation_id: "rec_1",
      }),
    ];
    server.use(http.get("/api/patients/NS10/prescriptions", () => HttpResponse.json(list)));
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const entries = within(region("처방 이력")).getAllByRole("article");
    expect(entries).toHaveLength(2);
    expect(entries[0]).toHaveTextContent("2026-11-20 09:00");
    expect(entries[0]).toHaveTextContent("직접 작성");
    expect(entries[0]).toHaveTextContent("경구영양보충 · rx_a 항목");
    expect(entries[1]).toHaveTextContent("2026-11-26 15:30");
    expect(entries[1]).toHaveTextContent("추천에서 확정");
  });

  it("처방이 없으면 '처방 이력이 없습니다'다", async () => {
    renderRoute("/doctor/NS02");
    await waitForDoctorReady();

    expect(within(region("처방 이력")).getByText("처방 이력이 없습니다")).toBeInTheDocument();
  });

  it("한 패널이 실패해도(경고 500) 다른 패널은 보인다", async () => {
    server.use(errorHandlers.alert("server"));
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    const alertPanel = region("섭취 부족 위험");
    expect(within(alertPanel).getByText("서버에 연결할 수 없습니다")).toBeInTheDocument();
    expect(within(alertPanel).getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
    expect(summaryValue("성별")).toBe("남성");
    expect(within(region("처방 이력")).getByText(/오후 간식 추가/)).toBeInTheDocument();
    expect(patientLink("NS10")).toHaveTextContent("경고");
  });

  it("환자 목록이 실패해도 환자 패널은 보인다", async () => {
    server.use(errorHandlers.patients("server"));
    renderRoute("/doctor/NS10");
    await waitFor(() => expect(screen.queryByText("불러오는 중…")).not.toBeInTheDocument());

    expect(within(region("환자 목록")).getByText("서버에 연결할 수 없습니다")).toBeInTheDocument();
    expect(summaryValue("성별")).toBe("남성");
  });

  it("상세가 404이면 요약 카드에 '환자를 찾을 수 없습니다'를 보인다", async () => {
    server.use(errorHandlers.patient("not_found"));
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();

    expect(within(region("요약")).getByText("환자를 찾을 수 없습니다")).toBeInTheDocument();
  });

  it("환자를 바꾸면 이전 환자의 데이터가 같은 렌더에서 사라진다", async () => {
    const user = userEvent.setup();
    const gate = deferred<void>();
    server.use(
      http.get("/api/patients/NS03*", async () => {
        await gate.promise;
        return undefined;
      }),
    );
    renderRoute("/doctor/NS10");
    await waitForDoctorReady();
    expect(within(region("처방 이력")).getByText(/오후 간식 추가/)).toBeInTheDocument();

    await user.click(patientLink("NS03"));

    // NS03 응답이 붙잡혀 있는 동안: NS10 데이터는 없고 패널은 불러오는 중이다
    expect(patientLink("NS03")).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText(/오후 간식 추가/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /NS10/ })).not.toBeInTheDocument();
    expect(within(region("섭취 부족 위험")).queryByText("경고")).not.toBeInTheDocument();
    expect(within(region("요약")).getByText("불러오는 중…")).toBeInTheDocument();
    gate.resolve();
    await waitForDoctorReady();
    expect(
      within(region("요약")).getByRole("heading", { name: "NS03 · 302호" }),
    ).toBeInTheDocument();
  });

  it.each(["NS10", "NS01", "NS03"])("%s 화면 어디에도 '영양불량' 문자열이 없다", async (id) => {
    renderRoute(`/doctor/${id}`);
    await waitForDoctorReady();

    expect(document.body.textContent).not.toContain("영양불량");
    expect(region("섭취 부족 위험")).toBeInTheDocument();
  });
});

describe("화면 ③ SSE 재조회", () => {
  it("경고 갱신 1: intake.updated만 오고 수준이 같은 채 평균 %가 바뀌면 경고 패널이 새 값으로 바뀐다", async () => {
    await renderDoctor("/doctor/NS03", "NS03");
    expect(alertValue("수준")).toBe("주의");
    expect(within(region("섭취 부족 위험")).getAllByRole("listitem")[0]).toHaveTextContent(
      "열량 평균 68%",
    );

    const current = alertOf("NS03");
    updateClinical((clinical) => ({
      alerts: {
        ...clinical.alerts,
        NS03: {
          ...current,
          evidence: current.evidence.map((e) =>
            e.nutrient === "energy" ? { ...e, avg_pct: 61, low_days_streak: 2 } : e,
          ),
        },
      },
    }));
    publishSystem(doctorEvents.intake("NS03"));

    await waitFor(() =>
      expect(within(region("섭취 부족 위험")).getAllByRole("listitem")[0]).toHaveTextContent(
        "열량 평균 61% · 최장 연속 부족 2일",
      ),
    );
    expect(alertValue("수준")).toBe("주의");
  });

  it("경고 갱신 2: 판정 null인 NS01의 첫 none 판정이 alert.changed 없이 intake.updated로 목록 배지와 경고 패널에 반영된다", async () => {
    await renderDoctor("/doctor/NS01", "NS01");
    expect(patientLink("NS01")).toHaveTextContent("판정 없음");
    expect(within(region("섭취 부족 위험")).getByText("판정 없음")).toBeInTheDocument();

    updateClinical((clinical) => ({
      alerts: { ...clinical.alerts, NS01: { ...alertOf("NS02"), alert_id: "alert_new_NS01" } },
    }));
    publishSystem(doctorEvents.intake("NS01"));

    await waitFor(() => expect(alertValue("수준")).toBe("정상"));
    expect(patientLink("NS01")).toHaveTextContent("정상");
    expect(patientLink("NS01")).not.toHaveTextContent("판정 없음");
  });

  it.each([
    ["intake", ["patients", "trend", "alert"]],
    ["alert", ["patients", "alert"]],
    ["recCreated", ["recommendation"]],
    ["recUpdated", ["recommendation"]],
    ["prescription", ["prescriptions", "recommendation", "trend"]],
    ["photo", []],
  ] as const)("보는 환자의 %s 이벤트는 표의 자원만 다시 읽는다", async (kind, targets) => {
    const { requests } = await renderDoctor("/doctor/NS10", "NS10");
    const counts = () => resourceCounts(requests, "NS10");
    const before = counts();

    publishSystem(doctorEvents[kind]("NS10"));

    const expected = bump(before, targets);
    await waitFor(() => expect(counts()).toEqual(expected));
    await flushApiRequest();
    expect(counts()).toEqual(expected);
  });

  it("다른 환자의 이벤트는 보는 환자의 상세 자원을 다시 읽지 않는다(목록만 다시 읽는다)", async () => {
    const { requests } = await renderDoctor("/doctor/NS10", "NS10");
    const counts = () => resourceCounts(requests, "NS10");
    const before = counts();
    const expected = bump(before, ["patients"], 2);

    for (const kind of ["intake", "alert", "recCreated", "recUpdated", "prescription"] as const) {
      publishSystem(doctorEvents[kind]("NS03"));
    }
    await waitFor(() => expect(counts()).toEqual(expected));
    await flushApiRequest();

    expect(counts()).toEqual(expected);
    expect(requests.filter((r) => r.startsWith("GET /api/patients/NS03"))).toEqual([]);
  });

  it("/doctor에서는 연결 open이 환자 목록만 다시 읽는다", async () => {
    const { requests, mock } = await renderDoctor("/doctor", null);
    updateClinical((clinical) => ({
      alerts: { ...clinical.alerts, NS01: { ...alertOf("NS02"), level: "warning" } },
    }));
    mock.disconnect();
    const before = requests.length;

    act(() => mock.open());

    await waitFor(() => expect(patientLink("NS01")).toHaveTextContent("경고"));
    await flushApiRequest();
    expect(requests.slice(before).filter((r) => r !== "GET /api/meta")).toEqual([
      "GET /api/patients",
    ]);
  });
});
