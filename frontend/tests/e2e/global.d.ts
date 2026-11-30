// 앱의 개발 전용 전역(`src/mocks/devGlobal.ts`)을 E2E에서 쓰는 만큼만 선언한다.
// 앱 소스를 E2E 타입 검사에 끌어오지 않으려고 따로 둔다.
export {};

declare global {
  interface Window {
    __nutrisightMock?: {
      reset(): void;
      finishAll(): void;
      /** 그 환자의 다음 식후 사진 처리 한 번을 `intake` 단계 실패로 끝낸다(`reset()`이 지운다) */
      failNext(patientId: string): void;
      /** 그 환자의 `active` 카드를 다른 곳에서 고친 것처럼 바꾸고 `recommendation.updated`를 발행한다 */
      editCardExternally(patientId: string): void;
      chat: {
        /** 다음 대화 턴을 첫 토큰 뒤 `error{code, 고정 문장}`으로 끝낸다(`reset()`이 지운다) */
        failNextTurn(code: string): void;
        /**
         * 다음 대화 턴의 응답 스트림을 첫 토큰 뒤 종료 이벤트 없이 닫는다(`reset()`이 지운다). 턴은 약 1.5초 뒤
         * 기록을 마치고, `hold: true`면 `releaseDroppedTurn()`까지 기록하지 않는다(그동안 `running = true`)
         */
        dropNextStream(options?: { hold?: boolean }): void;
        /** 기록을 보류한 끊김 턴의 기록을 마친다. 보류된 턴이 없으면 던진다 */
        releaseDroppedTurn(): void;
      };
    };
  }
}
