import { doctorPatientPath, screenMeta } from "./screens";

describe("screens", () => {
  it.each([
    ["/doctor", { title: "환자별 대시보드", role: "의사", layout: "desk" }],
    ["/doctor/NS03", { title: "환자별 대시보드", role: "의사", layout: "desk" }],
    ["/status", { title: "처리 상태", role: null, layout: "desk" }],
    ["/", { title: "역할 선택", role: null, layout: "mobile" }],
    ["/baseline", { title: "기준 식전 사진", role: "영양사", layout: "mobile" }],
    ["/post-meal", { title: "식후 사진", role: "요양보호사", layout: "mobile" }],
    ["/camera-check", { title: "촬영 확인", role: null, layout: "mobile" }],
    ["/nowhere", { title: "역할 선택", role: null, layout: "mobile" }],
  ])("%s의 상단 표시와 레이아웃", (path, meta) => {
    expect(screenMeta(path)).toEqual(meta);
  });

  it.each([
    ["NS03", "/doctor/NS03"],
    ["a b/c?d", "/doctor/a%20b%2Fc%3Fd"],
  ])("doctorPatientPath(%s)는 %s다", (patientId, path) => {
    expect(doctorPatientPath(patientId)).toBe(path);
  });
});
