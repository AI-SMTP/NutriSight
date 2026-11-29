// 직접 처방 상태 기계 순수 함수 테스트(`docs/specs/frontend-doctor-status.md` '직접 처방').
// - 전이는 할 수 없는 단계에서 `null`을 돌려준다. 표시·잠금은 `directView` 한 곳에서 도출한다.
// - 늦은 대조(`lateMatch`)는 렌더 때 본 확인 묶음과 지금 상태(`read()`)가 같은 묶음일 때만 저장 확인으로 바꾼다.
//   재조회 응답이 그려진 렌더와 그 이펙트 사이에 "새 처방으로 다시 작성"을 확정한 경합을 상태로 재현한다.
import { ApiError } from "../../api/provisional";
import { makeDirectPrescription } from "../../test/directPrescription";
import {
  applyCheck,
  beginCheck,
  beginSubmit,
  cancelEditing,
  closeSheet,
  directView,
  INITIAL_DIRECT,
  lateMatch,
  openEditor,
  requestRewrite,
  requestSheet,
  rewriteDraft,
  setDraftItems,
  startRecheck,
  submitRejected,
  submitSucceeded,
  type DirectState,
} from "./directPrescriptionState";
import { newDraftItem } from "./itemDraft";

/** 결과가 `null`이면 던진다(앞 단계 준비용) */
function must(state: DirectState | null): DirectState {
  if (state === null) throw new Error("전이가 null이다");
  return state;
}

/** 제목을 채운 항목 1개 초안(편집 중) */
function editing(): DirectState {
  const opened = must(openEditor(INITIAL_DIRECT));
  return { ...opened, items: opened.items.map((i) => ({ ...i, title: "죽" })) };
}

/** 확정 시트에서 보낸 직후(`submitting`)와 그 묶음 */
function submitting() {
  const started = beginSubmit(must(requestSheet(editing())), "NS03");
  if (started === null) throw new Error("제출을 시작하지 못했다");
  return started;
}

/** 응답 유실 → 결과 미확인까지 간 상태(기준 번호 3) */
function unconfirmed(): DirectState {
  const { state, bundle } = submitting();
  return { ...must(beginCheck(state, bundle, 3)), phase: "unconfirmed" };
}

/** 상태 `state`의 확인 묶음과 일치하는 NS03 직접 처방 이력 */
const matchingHistory = (state: DirectState) => [
  makeDirectPrescription("rx_1", state.active?.itemIds ?? []),
];

/** 항목 `n`개 초안(편집 중) */
const withItems = (n: number): DirectState => ({
  ...editing(),
  items: Array.from({ length: n }, () => ({ ...newDraftItem("other", []), title: "죽" })),
});

describe("directView", () => {
  it.each([
    [0, false, false],
    [1, true, false],
    [100, true, false],
    [101, false, true],
  ])("항목 %i개: 확정 열림 %s, 상한 안내 %s", (n, canSubmit, overLimit) => {
    const view = directView(withItems(n));
    expect(view.canSubmit).toBe(canSubmit);
    expect(view.overLimit).toBe(overLimit);
  });

  it.each([
    ["closed", { editorOpen: false, readOnly: true, showCancel: false, showChoices: false }],
    ["editing", { editorOpen: true, readOnly: false, showCancel: true, showChoices: false }],
    ["submitting", { editorOpen: true, readOnly: true, showCancel: false, showChoices: false }],
    ["checking", { editorOpen: true, readOnly: true, showCancel: false, showChoices: false }],
    ["unconfirmed", { editorOpen: true, readOnly: true, showCancel: false, showChoices: true }],
    ["saved", { editorOpen: false, readOnly: true, showCancel: false, showChoices: false }],
  ] as const)("단계 %s의 표시", (phase, expected) => {
    const view = directView({ ...withItems(1), phase });
    expect(view).toMatchObject(expected);
    // 확정은 편집 중에만, 요청 중 표시는 submitting에서만
    expect(view.canSubmit).toBe(phase === "editing");
    expect(view.submitting).toBe(phase === "submitting");
  });

  it("다시 확인 요청 중에는 다시 확인을 막는다", () => {
    expect(directView(unconfirmed()).canRecheck).toBe(true);
    expect(directView(must(startRecheck(unconfirmed()))).canRecheck).toBe(false);
  });
});

describe("편집 전이", () => {
  it("열기는 닫혀 있을 때만, 빈 항목 하나로 시작한다", () => {
    const opened = must(openEditor(INITIAL_DIRECT));
    expect(opened.phase).toBe("editing");
    expect(opened.items).toHaveLength(1);
    expect(openEditor(opened)).toBeNull();
    expect(openEditor({ ...INITIAL_DIRECT, phase: "saved" })?.phase).toBe("editing");
  });

  it("취소·초안 변경은 편집 중에만, 초안 변경은 실패 안내를 지운다", () => {
    const withNotice = { ...editing(), notice: "입력값을 확인하세요." };
    expect(must(cancelEditing(withNotice)).phase).toBe("closed");
    const changed = must(setDraftItems(withNotice, []));
    expect(changed.items).toEqual([]);
    expect(changed.notice).toBeNull();
    expect(cancelEditing(unconfirmed())).toBeNull();
    expect(setDraftItems(unconfirmed(), [])).toBeNull();
  });

  it("확정 요청은 칸 오류가 있으면 시트를 열지 않고 칸 오류를 켠다", () => {
    const blank = must(openEditor(INITIAL_DIRECT));
    expect(must(requestSheet(blank))).toMatchObject({ sheet: null, showErrors: true });
    expect(must(requestSheet(editing())).sheet).toBe("confirm");
    expect(requestSheet(withItems(0))).toBeNull();
  });

  it("시트 닫기는 확정 요청 중이거나 열린 시트가 없으면 하지 않는다", () => {
    const sheet = must(requestSheet(editing()));
    expect(must(closeSheet(sheet)).sheet).toBeNull();
    expect(closeSheet(editing())).toBeNull();
    expect(closeSheet(submitting().state)).toBeNull();
  });
});

describe("제출·확인 전이", () => {
  it("제출은 확정 시트가 열려 있을 때만, 묶음 번호를 올리고 보낸 ID를 예약한다", () => {
    expect(beginSubmit(editing(), "NS03")).toBeNull();
    const { state, bundle } = submitting();
    expect(state.phase).toBe("submitting");
    expect(bundle.submissionId).toBe(1);
    expect(state.reservedIds).toEqual(bundle.items.map((i) => i.item_id));
  });

  it("201은 편집기를 닫고, 거절은 안내와 함께 편집으로 돌아간다(요청 중에만)", () => {
    const { state } = submitting();
    expect(must(submitSucceeded(state))).toMatchObject({ phase: "closed", items: [] });
    expect(must(submitRejected(state, "안내"))).toMatchObject({
      phase: "editing",
      notice: "안내",
      sheet: null,
    });
    expect(submitSucceeded(editing())).toBeNull();
    expect(submitRejected(editing(), "안내")).toBeNull();
  });

  it("응답 유실은 묶음의 항목 ID로 확인 묶음을 잡는다", () => {
    const { state, bundle } = submitting();
    const checking = must(beginCheck(state, bundle, 7));
    expect(checking.phase).toBe("checking");
    expect(checking.active).toEqual({
      submissionId: 1,
      patientId: "NS03",
      itemIds: bundle.items.map((i) => i.item_id),
      baseSeq: 7,
    });
    expect(beginCheck(editing(), bundle, 7)).toBeNull();
  });

  it("확인 결과: 일치는 저장 확인, 불일치·실패는 결과 미확인, 확인 묶음이 없으면 판정하지 않는다", () => {
    const state = unconfirmed();
    expect(applyCheck(state, { status: "ok", data: matchingHistory(state), seq: 4 })?.phase).toBe(
      "saved",
    );
    expect(applyCheck(state, { status: "ok", data: [], seq: 4 })?.phase).toBe("unconfirmed");
    const failed = { status: "error", error: new ApiError("server", 500), seq: 4 } as const;
    expect(applyCheck(state, failed)?.phase).toBe("unconfirmed");
    expect(applyCheck(editing(), { status: "ok", data: [], seq: 4 })).toBeNull();
  });

  it("다시 확인은 결과 미확인에서 한 번만 시작한다", () => {
    const rechecking = must(startRecheck(unconfirmed()));
    expect(rechecking.rechecking).toBe(true);
    expect(startRecheck(rechecking)).toBeNull();
    expect(startRecheck(editing())).toBeNull();
  });

  it("다시 작성은 결과 미확인에서만: 경고 시트를 열고, 확인하면 새 ID로 복사해 편집으로 돌아간다", () => {
    const state = unconfirmed();
    expect(must(requestRewrite(state)).sheet).toBe("rewrite");
    expect(requestRewrite(editing())).toBeNull();
    const rewritten = must(rewriteDraft(state));
    expect(rewritten).toMatchObject({ phase: "editing", active: null, sheet: null });
    expect(rewritten.items.map((i) => i.title)).toEqual(state.items.map((i) => i.title));
    for (const item of rewritten.items) expect(state.reservedIds).not.toContain(item.item_id);
    expect(rewriteDraft(editing())).toBeNull();
  });
});

describe("lateMatch", () => {
  it("결과 미확인이고 기준 번호보다 새 데이터가 일치하면 저장 확인으로 바꾼다", () => {
    const state = unconfirmed();
    expect(lateMatch(state, state.active, matchingHistory(state), 4)?.phase).toBe("saved");
  });

  it("기준 번호 이하 데이터는 일치해도 판정하지 않는다", () => {
    const state = unconfirmed();
    expect(lateMatch(state, state.active, matchingHistory(state), 3)).toBeNull();
  });

  it("렌더 뒤 새 처방으로 다시 작성했으면(지금 상태가 편집) 새 초안을 닫지 않는다", () => {
    const seen = unconfirmed();
    const rewritten = must(rewriteDraft(seen));
    expect(lateMatch(rewritten, seen.active, matchingHistory(seen), 4)).toBeNull();
  });

  it("지금 상태가 다른 묶음의 결과 미확인이면 렌더 때 본 묶음으로 판정하지 않는다", () => {
    const seen = unconfirmed();
    const other: DirectState = {
      ...seen,
      active: { ...seen.active!, submissionId: seen.active!.submissionId + 1 },
    };
    expect(lateMatch(other, seen.active, matchingHistory(seen), 4)).toBeNull();
  });
});
