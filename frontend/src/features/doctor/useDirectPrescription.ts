/**
 * 직접 처방 편집기 훅(`docs/specs/frontend-doctor-status.md` '직접 처방'). `PatientPanels`(키 = 환자 ID) 안의 `DirectPrescription`이
 * 보유한다. 환자를 바꾸거나 화면을 떠나면 확인 상태도 함께 사라진다. 상태 기계는 `directPrescriptionState.ts`이고, 이 훅은
 * 전이 함수를 부르고 요청을 보내는 일만 한다.
 *
 * 상태 원본: 편집기 상태 전체를 `stateRef` 하나에 두고 `commit`이 ref와 화면 상태를 함께 바꾼다. `apply(change)`는 지금
 * 상태로 전이를 계산해 `null`이 아니면 반영한다. 확인 결과의 묶음 귀속은 늘 `stateRef`로 비교한다(응답이 다음 렌더 전에
 * 와도 최신 묶음으로 판정한다).
 *
 * 제출:
 * - 201: 편집기를 닫고 SSE를 기다리지 않고 처방 이력·섭취 추이를 직접 다시 읽는다. 응답 본문으로 화면을 바꾸지 않는다.
 * - 서버가 거절한 실패(404·422와 그 밖의 4xx): 오류 표 안내를 보이고 입력을 유지한다(4xx 확장은 제안).
 * - 결과를 모르는 실패(`isOutcomeUnknown`: 연결 오류·5xx 등): 실패를 받은 시점의 처방 자원 `lastSentSeq()`를 기준 번호로
 *   잡고 `checking`으로 둔 뒤 처방 자원 `refetch()`로 확인한다(처방 조회 함수를 따로 부르지 않는다).
 *
 * 확인(첫 자동 확인·"다시 확인"):
 * - 보낼 때 그 시점의 확인 묶음 번호를 잡는다. 결과가 왔을 때 현재 묶음 번호와 다르면(저장 확인으로 끝남, 새 초안으로 바꿈)
 *   판정에 쓰지 않는다. 처방 이력 패널 갱신은 자원이 그대로 한다.
 * - 판정은 돌려받은 `FetchResult`로만 한다. `discarded`는 판정하지 않는다.
 * - 결과 미확인에서 처방 자원이 다시 읽히면(`prescription.confirmed` 등) 기준 번호보다 큰 `dataSeq`의 데이터일 때만
 *   현재 묶음과 대조한다. 화면에 이미 있던 이력(기준 번호 이하)으로는 판정하지 않는다.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { createPrescription, type Prescription } from "../../api/patients";
import { isOutcomeUnknown, toApiError } from "../../api/provisional";
import type { Resource } from "../shared/useResource";
import { useSubmission } from "../shared/useSubmission";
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
  type DirectBundle,
  type DirectState,
  type DirectView,
} from "./directPrescriptionState";
import type { DraftItem } from "./itemDraft";
import { writeErrorMessage } from "./messages";

export interface DirectPrescriptionOptions {
  patientId: string;
  prescriptions: Resource<Prescription[]>;
  /** 201 뒤 섭취 추이를 다시 읽는다 */
  refetchTrend: () => void;
}

export interface DirectPrescription {
  state: DirectState;
  view: DirectView;
  open: () => void;
  cancel: () => void;
  setItems: (items: readonly DraftItem[]) => void;
  /** 칸 오류가 없으면 확인 시트를 연다 */
  requestConfirm: () => void;
  closeSheet: () => void;
  submit: () => void;
  recheck: () => void;
  requestRewrite: () => void;
  rewrite: () => void;
}

/** 상태 원본(`stateRef`)과 화면 상태를 함께 둔다 */
function useDirectStore() {
  const [state, setState] = useState<DirectState>(INITIAL_DIRECT);
  const stateRef = useRef<DirectState>(INITIAL_DIRECT);
  const read = useCallback(() => stateRef.current, []);
  const commit = useCallback((next: DirectState) => {
    stateRef.current = next;
    setState(next);
  }, []);
  const apply = useCallback(
    (change: (current: DirectState) => DirectState | null) => {
      const next = change(stateRef.current);
      if (next !== null) commit(next);
    },
    [commit],
  );
  return { state, read, commit, apply };
}

type Store = ReturnType<typeof useDirectStore>;

/**
 * 결과 미확인인 동안 처방 자원 데이터가 기준 번호보다 큰 `dataSeq`이면 현재 묶음과 대조한다. 일치하면 저장 확인이다.
 * 데이터가 바뀔 때(`prescription.confirmed` 재조회 등)와 결과 미확인에 들어설 때 모두 검사한다. 그래서 화면에 남아 있던
 * 이력(확인 조회가 실패해 기준 번호 이하 데이터가 그대로인 경우)으로 판정하지 않으려면 기준 번호 검사가 필요하다.
 * 판정은 이펙트 안에서 지금 상태(`read()`)를 다시 읽어 렌더 때 본 묶음과 같을 때만 한다(`lateMatch`).
 */
function useLateMatch(prescriptions: Resource<Prescription[]>, { state, apply }: Store) {
  const { phase, active } = state;
  const { data, dataSeq } = prescriptions;
  useEffect(() => {
    if (phase !== "unconfirmed") return;
    apply((current) => lateMatch(current, active, data, dataSeq));
  }, [phase, active, data, dataSeq, apply]);
}

/** 확인 조회를 보낸다. 결과가 왔을 때 확인 묶음 번호가 보낼 때(`submissionId`)와 같을 때만 그 결과로 판정한다 */
function sendCheck(
  refetch: Resource<Prescription[]>["refetch"],
  apply: Store["apply"],
  submissionId: number,
): void {
  void refetch().then((result) => {
    if (result.status === "discarded") return;
    apply((current) =>
      current.active?.submissionId === submissionId ? applyCheck(current, result) : null,
    );
  });
}

/** 확정 요청과 응답 처리, "다시 확인" */
function useSubmitFlow(
  { patientId, prescriptions, refetchTrend }: DirectPrescriptionOptions,
  { read, commit, apply }: Store,
) {
  // 중복 제출 방지와 언마운트 뒤 응답 무시에만 쓴다(요청 중 표시는 단계 `submitting`이 맡는다)
  const submission = useSubmission();
  const { refetch, lastSentSeq } = prescriptions;

  const onSuccess = () => {
    apply(submitSucceeded);
    // SSE가 붙어 있으면 `prescription.confirmed` 재조회와 겹친다. 참조 문서 '직접 처방'(SSE와 무관하게 직접 재조회)대로 둔 중복이다
    void refetch();
    refetchTrend();
  };
  const onError = (error: unknown, bundle: Readonly<DirectBundle>) => {
    const apiError = toApiError(error);
    if (!isOutcomeUnknown(apiError)) {
      apply((current) => submitRejected(current, writeErrorMessage(apiError.kind)));
      return;
    }
    // 기준 번호는 실패를 받은 시점의 마지막 처방 조회 번호다. 바로 다음 확인 조회가 그보다 큰 번호를 받는다
    apply((current) => beginCheck(current, bundle, lastSentSeq()));
    if (read().active?.submissionId === bundle.submissionId) {
      sendCheck(refetch, apply, bundle.submissionId);
    }
  };
  const submit = () => {
    const started = beginSubmit(read(), patientId);
    if (started === null) return;
    const run = (bundle: Readonly<DirectBundle>) =>
      createPrescription(bundle.patientId, bundle.items);
    if (submission.submit(started.bundle, run, { onSuccess, onError })) commit(started.state);
  };
  const recheck = () => {
    const next = startRecheck(read());
    if (next === null || next.active === null) return;
    commit(next);
    sendCheck(refetch, apply, next.active.submissionId);
  };
  return { submit, recheck };
}

export function useDirectPrescription(options: DirectPrescriptionOptions): DirectPrescription {
  const store = useDirectStore();
  const { state, apply } = store;
  useLateMatch(options.prescriptions, store);
  const flow = useSubmitFlow(options, store);

  return {
    state,
    view: directView(state),
    open: () => apply(openEditor),
    cancel: () => apply(cancelEditing),
    setItems: (items) => apply((current) => setDraftItems(current, items)),
    requestConfirm: () => apply(requestSheet),
    closeSheet: () => apply(closeSheet),
    submit: flow.submit,
    recheck: flow.recheck,
    requestRewrite: () => apply(requestRewrite),
    rewrite: () => apply((current) => rewriteDraft(current)),
  };
}
