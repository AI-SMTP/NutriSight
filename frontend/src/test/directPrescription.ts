// 화면 ③ 직접 처방 테스트 도우미(`docs/specs/frontend-doctor-status.md` '직접 처방'). 환자는 카드와 처방 이력이 없는 NS03이다.
// - 직접 처방은 이름 있는 영역 "직접 처방" 안에 있다. 편집기는 그 안의 form("직접 처방 편집")이고, 항목은
//   묶음(group) "항목 N"으로 찾는다. 확인 시트는 대화상자(dialog)이고 `confirmItems.ts`의 `dialog`·`sheetButton`을 쓴다.
// - 처방 이력 GET과 직접 처방 POST는 같은 경로 패턴(`DIRECT_PATH`)이다. GET 보류는 `holdGet(DIRECT_PATH)`.
// - 응답 유실은 `losePrescriptionResponse`로 만든다. 기본 핸들러를 먼저 실행해 커밋할지(`commit`) 정하고, 응답은
//   연결 오류(`HttpResponse.error()`)로 끝낸다. 본문 기록(`recordDirectBodies`)은 다른 `server.use(...)`를 모두 부른
//   뒤 마지막에 부른다(`heldRequests.ts`의 핸들러 순서 전제).
// - 요청 기록은 `renderDirect`(=`renderDoctor`)가 처음에 얹은 것을 쓴다. 그래서 뒤에 얹은 덮어쓰기 핸들러(응답 유실·
//   오류 응답·`holdGet`)가 응답한 요청은 기록되지 않는다. 그런 테스트는 제출 전 기록 길이(`mark`) 뒤만 본다.
// - 다른 곳의 커밋(`commitElsewhere`)은 기록한 요청 본문 그대로 모의 상태에 처방을 저장한다. 이벤트 발행은 고른다.
import { act, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { getResponse, http, HttpResponse } from "msw";

import type { ItemInput, Prescription } from "../api/patients";
import { createPrescription } from "../mocks/clinical";
import { eventBus } from "../mocks/eventBus";
import { handlers } from "../mocks/handlers";
import { server } from "../mocks/server";
import { mockState } from "../mocks/state";
import { sheetButton } from "./confirmItems";
import { deferred, type Deferred } from "./deferred";
import { makePrescription, region, renderDoctor } from "./doctorScreen";
import { holdGet, recordBodies } from "./heldRequests";

export const PATIENT = "NS03";
export const PATH = `/doctor/${PATIENT}`;
/** 처방 이력 GET과 직접 처방 POST의 경로 패턴 */
export const DIRECT_PATH = "/api/patients/:id/prescriptions";
export const DIRECT_POST = `POST /api/patients/${PATIENT}/prescriptions`;
export const GET_HISTORY = `GET /api/patients/${PATIENT}/prescriptions`;
export const GET_TREND = `GET /api/patients/${PATIENT}/intake`;
export const TITLE = "죽 식사 강화";

export const CHECKING = "저장되었는지 확인하는 중입니다";
export const SAVED = "처방이 저장되어 있었습니다";
export const UNCONFIRMED = "저장 결과를 확인하지 못했습니다. 잠시 뒤 다시 확인하세요.";
export const RECHECK = "다시 확인";
export const REWRITE = "새 처방으로 다시 작성";
export const REWRITE_WARNING = "앞선 요청이 늦게 저장되면 처방이 두 건이 될 수 있습니다.";

export interface DirectBody {
  items: ItemInput[];
}

export const directRegion = () => region("직접 처방");

/** 직접 처방 편집기. 없으면 `null` */
export const queryDirectEditor = () =>
  within(directRegion()).queryByRole("form", { name: "직접 처방 편집" });

export function directEditor(): HTMLElement {
  const found = queryDirectEditor();
  if (found === null) throw new Error("직접 처방 편집기가 없다");
  return found;
}

/** 직접 처방 영역의 버튼 */
export const directButton = (name: string) => within(directRegion()).getByRole("button", { name });

/** 직접 처방 영역의 버튼. 없으면 `null` */
export const queryDirectButton = (name: string) =>
  within(directRegion()).queryByRole("button", { name });

/** 편집기의 "확정" */
export const confirmButton = () => within(directEditor()).getByRole("button", { name: "확정" });

/** 편집기 항목 `n`(1부터)의 칸 `label` */
export const directField = (n: number, label: string) =>
  within(within(directEditor()).getByRole("group", { name: `항목 ${n}` })).getByLabelText(label);

/** 직접 처방 영역 안의 글자가 있는지 */
export const shows = (text: string) => within(directRegion()).queryByText(text) !== null;

/** NS03 화면을 첫 `open` 재조회까지 준비한다. `sse: false`면 그 뒤 SSE를 끊는다(재연결하지 않는다) */
export async function renderDirect({ sse }: { sse: boolean }) {
  const rendered = await renderDoctor(PATH, PATIENT);
  if (!sse) rendered.mock.disconnect();
  return rendered;
}

/** "직접 처방"을 열고 항목 1의 제목을 `title`로 채운다 */
export async function writeDraft(user: UserEvent, title = TITLE): Promise<void> {
  await user.click(directButton("직접 처방"));
  await user.type(directField(1, "제목"), title);
}

/** 편집기의 "확정"을 누르고 확인 시트의 "확정"을 누른다 */
export async function confirmDraft(user: UserEvent): Promise<void> {
  await user.click(confirmButton());
  await user.click(sheetButton("확정"));
}

/** 직접 처방을 작성해 확정한다 */
export async function submitDirect(user: UserEvent, title = TITLE): Promise<void> {
  await writeDraft(user, title);
  await confirmDraft(user);
}

/**
 * 이후 직접 처방 POST 한 건의 응답을 유실시킨다(연결 오류). `commit`이면 기본 핸들러를 먼저 실행해 모의 상태에
 * 저장하고 `prescription.confirmed`를 발행한다. `committed`는 그 뒤(커밋하지 않으면 요청 도착 때) 풀린다.
 * `gate`를 주면 그것이 풀릴 때까지 응답(연결 오류)을 늦춘다.
 */
export function losePrescriptionResponse({
  commit,
  gate,
}: {
  commit: boolean;
  gate?: Deferred<void>;
}): { committed: Deferred<void> } {
  const committed = deferred<void>();
  server.use(
    http.post(
      DIRECT_PATH,
      async ({ request }) => {
        if (commit) await getResponse(handlers, request);
        committed.resolve();
        await gate?.promise;
        return HttpResponse.error();
      },
      { once: true },
    ),
  );
  return { committed };
}

/** 직접 처방 본문 기록을 얹는다(다른 `server.use`를 모두 부른 뒤 부른다) */
export function recordDirectBodies(): { bodies: readonly DirectBody[] } {
  return recordBodies<DirectBody>("post", DIRECT_PATH);
}

/** 응답 유실(커밋 없음) 뒤 첫 자동 확인 GET이 보류될 때까지 진행한다 */
export async function reachChecking(user: UserEvent) {
  losePrescriptionResponse({ commit: false });
  const { held } = holdGet(DIRECT_PATH);
  const { bodies } = recordDirectBodies();
  await submitDirect(user);
  await waitFor(() => expect(held).toHaveLength(1));
  return { held, bodies };
}

/** 응답 유실(커밋 없음) → 첫 자동 확인이 불일치로 끝나 결과 미확인이 될 때까지 진행한다 */
export async function reachUnconfirmed(user: UserEvent) {
  losePrescriptionResponse({ commit: false });
  const { bodies } = recordDirectBodies();
  await submitDirect(user);
  await waitUnconfirmed();
  return { bodies };
}

/** 모의 상태에 본문 `body` 그대로 직접 처방을 저장한다. `publish`면 `prescription.confirmed`를 발행한다 */
export function commitElsewhere(body: DirectBody, publish: boolean): void {
  act(() => {
    const outcome = createPrescription(mockState.get(), PATIENT, body);
    if (!outcome.ok) throw new Error("다른 곳의 직접 처방 저장이 실패했다");
    mockState.update(() => outcome.state);
    if (publish) outcome.events?.forEach((event) => eventBus.publishSystem(event));
  });
}

/** 모의 상태의 NS03 직접 처방 수 */
export function directCount(): number {
  return mockState
    .get()
    .clinical.prescriptions.filter((p) => p.patient_id === PATIENT && p.recommendation_id === null)
    .length;
}

/** 항목 ID가 `itemIds`인 직접 처방(기본 환자 NS03) */
export function makeDirectPrescription(
  prescriptionId: string,
  itemIds: readonly string[],
  patientId = PATIENT,
): Prescription {
  const base = makePrescription({ prescription_id: prescriptionId, patient_id: patientId });
  return { ...base, items: itemIds.map((itemId) => ({ ...base.items[0]!, item_id: itemId })) };
}

/** 결과 미확인 상태가 될 때까지 기다린다 */
export async function waitUnconfirmed(): Promise<void> {
  await waitFor(() => expect(shows(UNCONFIRMED)).toBe(true));
}

/** 처방 이력에 `title` 항목이 보일 때까지 기다린다 */
export async function waitHistoryShows(title = TITLE): Promise<void> {
  await waitFor(() =>
    expect(within(region("처방 이력")).getByText(new RegExp(title))).toBeInTheDocument(),
  );
}
