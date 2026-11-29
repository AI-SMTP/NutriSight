// 패널 공용 조회 상태 표시 테스트(`docs/specs/frontend-doctor-status.md` '조회 규칙' 규칙 3): 로딩·404·연결 실패(다시 시도)·재조회 실패(데이터 유지 + 다시 시도).
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ResourcePanel, RESOURCE_MESSAGES, type ResourcePanelState } from "./ResourcePanel";

function state(overrides: Partial<ResourcePanelState<string | null>>) {
  return {
    data: null,
    view: "loading",
    refreshError: false,
    refetch: vi.fn(),
    ...overrides,
  } satisfies ResourcePanelState<string | null>;
}

function renderPanel(resource: ResourcePanelState<string | null>, notFoundMessage?: string) {
  return render(
    <ResourcePanel resource={resource} notFoundMessage={notFoundMessage}>
      {(data) => <p>데이터: {data ?? "없음"}</p>}
    </ResourcePanel>,
  );
}

describe("ResourcePanel", () => {
  it("loading이면 불러오는 중 안내만 보인다", () => {
    renderPanel(state({ view: "loading" }));
    expect(screen.getByText(RESOURCE_MESSAGES.loading)).toBeInTheDocument();
    expect(screen.queryByText(/데이터:/)).not.toBeInTheDocument();
  });

  it("unreachable이면 연결 실패 안내와 다시 시도 버튼을 보이고 누르면 다시 읽는다", async () => {
    const resource = state({ view: "unreachable" });
    renderPanel(resource);

    expect(screen.getByText(RESOURCE_MESSAGES.unreachable)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: RESOURCE_MESSAGES.retry }));
    expect(resource.refetch).toHaveBeenCalledTimes(1);
  });

  it("not_found면 받은 안내를 보이고, 없으면 기본 안내를 보인다", () => {
    const { unmount } = renderPanel(state({ view: "not_found" }), "환자를 찾을 수 없습니다");
    expect(screen.getByText("환자를 찾을 수 없습니다")).toBeInTheDocument();
    unmount();

    renderPanel(state({ view: "not_found" }));
    expect(screen.getByText(RESOURCE_MESSAGES.notFound)).toBeInTheDocument();
  });

  it("hideNotFound면 not_found에 아무것도 그리지 않는다(안내는 바깥이 맡는다)", () => {
    const { container } = render(
      <ResourcePanel resource={state({ view: "not_found" })} hideNotFound>
        {(data) => <p>데이터: {data ?? "없음"}</p>}
      </ResourcePanel>,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("ready면 데이터(성공한 null 포함)를 그린다", () => {
    renderPanel(state({ view: "ready", data: null }));
    expect(screen.getByText("데이터: 없음")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("재조회 실패면 데이터를 그대로 두고 새로 고치지 못했다는 안내와 다시 시도를 띄운다", async () => {
    const resource = state({ view: "ready", data: "보이는 값", refreshError: true });
    renderPanel(resource);

    expect(screen.getByText("데이터: 보이는 값")).toBeInTheDocument();
    expect(screen.getByText(RESOURCE_MESSAGES.refreshFailed)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: RESOURCE_MESSAGES.retry }));
    expect(resource.refetch).toHaveBeenCalledTimes(1);
  });
});
