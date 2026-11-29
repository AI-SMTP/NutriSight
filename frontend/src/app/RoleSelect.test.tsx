import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderRoute } from "../test/renderRoute";

describe("RoleSelect", () => {
  it.each([
    [/의사/, "/doctor", "③ 환자별 대시보드", "환자별 대시보드"],
    [/처리 상태/, "/status", "④ 시스템 처리 상태", "처리 상태"],
  ])("의사·처리 상태 링크는 각 경로로 이동한다: %s → %s", async (name, href, detail, title) => {
    renderRoute("/");

    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("href", href);
    expect(link).toHaveTextContent(detail);
    expect(screen.queryByText("준비 중")).not.toBeInTheDocument();
    await userEvent.click(link);

    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
  });

  it.each([
    [/영양사/, "/baseline", "기준 식전 사진"],
    [/요양보호사/, "/post-meal", "식후 사진"],
  ])("%s 링크는 %s로 이동한다", async (name, href, title) => {
    renderRoute("/");

    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("href", href);
    await userEvent.click(link);

    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
  });

  it("아래쪽 '촬영 확인' 링크는 /camera-check로 이동한다", async () => {
    renderRoute("/");

    await userEvent.click(screen.getByRole("link", { name: "촬영 확인" }));

    expect(screen.getByRole("heading", { level: 1, name: "촬영 확인" })).toBeInTheDocument();
  });
});
