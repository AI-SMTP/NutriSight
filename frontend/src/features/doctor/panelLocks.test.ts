// 추천 카드 패널 조작 잠금 표(`docs/specs/frontend-doctor-status.md` '패널 잠금과 포커스')
import { cardLocks, panelMode } from "./panelLocks";

const BASE = { busy: false, sheetOpen: false, editing: false, reloading: false };

describe("panelMode", () => {
  it.each([
    [{}, "idle"],
    [{ reloading: true }, "reloading"],
    [{ editing: true }, "editing"],
    [{ editing: true, reloading: true }, "editing"],
    [{ sheetOpen: true }, "locked"],
    [{ busy: true }, "locked"],
    [{ busy: true, sheetOpen: true, editing: true, reloading: true }, "locked"],
  ] as const)("%o → %s", (input, mode) => {
    expect(panelMode({ ...BASE, ...input })).toBe(mode);
  });
});

describe("cardLocks", () => {
  it.each([
    // 시트 열림·요청 중: 카드 조작 전부를 막는다
    ["locked", { edit: true, regenerate: true, confirm: true }],
    // 편집 중: 수정·확정·체크 상자를 막고, 다시 만들기는 열어 둔다(누르면 "먼저 편집을 취소하세요")
    ["editing", { edit: true, regenerate: false, confirm: true }],
    // 확정 409·404 뒤 재조회 중: 확정·체크 상자만 막는다
    ["reloading", { edit: false, regenerate: false, confirm: true }],
    ["idle", { edit: false, regenerate: false, confirm: false }],
  ] as const)("%s", (mode, locks) => {
    expect(cardLocks(mode)).toEqual(locks);
  });
});
