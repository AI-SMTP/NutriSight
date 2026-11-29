/**
 * 개발 전용 전역 `window.__nutrisightMock`(MSW 모드에서만 만든다)의 타입과 런타임 연결.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` 'finishAll과 reset'(E2E 단계 제어·E2E 시작 데이터 고정).
 * - `reset()`: 모의 상태를 픽스처 초기값으로 되돌린다(런타임 타이머도 취소된다).
 * - `finishAll()`: 현재 런타임의 작업 전부를 종료 상태까지 진행한다(E2E가 단계 타이머와 경쟁하지 않게 하는 계약).
 * - `failNext(patientId)`: 그 환자의 다음 섭취 추정을 한 번 실패시킨다(`reset()`이 비운다). 모르는 환자 ID면 던진다.
 * - `editCardExternally(patientId)`: 그 환자의 `active` 카드를 외부에서 고친 것처럼 바꾸고
 *   `recommendation.updated`를 발행한다(stale 시연). 카드가 없으면 아무것도 하지 않는다 (제안).
 * - `chat.failNextTurn(code)`·`chat.dropNextStream()`: 다음 대화 턴의 실패·스트림 끊기 표시를 남긴다
 *   (대화 스펙 3.8 '개발용 전역'). 질문 핸들러(`chatHandlers.ts`)가 턴을 시작할 때 소비하고 `reset()`이 지운다.
 *   `failNextTurn`은 백엔드에 없는 코드면 던진다.
 * - `chat.dropNextStream({ hold: true })`·`chat.releaseDroppedTurn()`: 끊긴 턴의 기록을 해제할 때까지 미룬다
 *   (`chatHeldTurns.ts`). E2E가 복구 중 상태를 기록 타이머와 경쟁하지 않고 보게 한다. 보류된 턴이 없는데
 *   해제하면 던진다.
 * - `chatTokenDelayFor`: `VITE_MOCK_CHAT_TOKEN_MS` 값을 대화 모의 토큰 간격(ms)으로 바꾼다(`chatConfig.ts`).
 */
import { isChatErrorCode } from "./chatConfig";
import { releaseHeldTurns } from "./chatHeldTurns";
import { editCardExternally } from "./clinicalOutcome";
import { currentMockRuntime, type MockRuntimeOptions } from "./runtime";
import { assertKnownIds } from "./fixtureUtils";
import { mockState } from "./state";
import type { MockChat } from "./types";
import { saveAndPublish } from "./writeResult";

/** `chat.dropNextStream` 선택 사항 */
export interface DropStreamOptions {
  /** 참이면 끊긴 턴의 기록을 `chat.releaseDroppedTurn()`까지 미룬다(아니면 약 1.5초 뒤 기록) */
  readonly hold?: boolean;
}

export interface NutrisightMockControls {
  reset(): void;
  finishAll(): void;
  failNext(patientId: string): void;
  editCardExternally(patientId: string): void;
  chat: {
    failNextTurn(code: string): void;
    dropNextStream(options?: DropStreamOptions): void;
    releaseDroppedTurn(): void;
  };
}

declare global {
  interface Window {
    /** MSW 모드에서만 있는 개발 전용 모의 제어 */
    __nutrisightMock?: NutrisightMockControls;
  }
}

/** 호출할 때마다 현재 런타임을 찾는다(나중에 런타임을 다시 설치해도 따라간다) */
export function createMockControls(): NutrisightMockControls {
  return {
    reset: () => mockState.reset(),
    finishAll: () => currentMockRuntime().finishAll(),
    failNext: (patientId) => {
      assertKnownIds(
        "환자",
        [patientId],
        mockState.get().patients.map((p) => p.patient_id),
      );
      mockState.update((s) => ({ ...s, failNext: [...s.failNext, patientId] }));
    },
    editCardExternally: (patientId) => {
      const result = editCardExternally(mockState.get(), patientId);
      if (result?.ok) saveAndPublish(result.state, result.events);
    },
    chat: {
      failNextTurn: (code) => {
        if (!isChatErrorCode(code)) throw new Error(`백엔드에 없는 대화 오류 코드: ${code}`);
        updateChat({ failNextTurn: code });
      },
      dropNextStream: (options) =>
        updateChat({ dropNextStream: true, holdDroppedTurn: options?.hold === true }),
      releaseDroppedTurn: () => releaseHeldTurns(),
    },
  };
}

function updateChat(patch: Partial<MockChat>): void {
  mockState.update((s) => ({ ...s, chat: { ...s.chat, ...patch } }));
}

/** `VITE_MOCK_STEPS` 값으로 런타임 옵션을 정한다. `manual`이면 첫 analyzing에서 멈춘다 */
export function runtimeOptionsFor(steps: string | undefined): MockRuntimeOptions {
  return steps === "manual" ? { manualSteps: true } : {};
}

export { chatTokenDelayFor } from "./chatConfig";
