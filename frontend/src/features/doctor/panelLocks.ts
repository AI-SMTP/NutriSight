/**
 * 추천 카드 패널 조작 잠금 표(스펙 3.6, 계획 Story 13 리뷰 반영). 순수 함수만 둔다.
 *
 * 패널 상태를 모드 하나로 도출하고(`panelMode`, 앞 조건이 우선), 카드 조작 잠금은 아래 표 한 곳에서 정한다(`cardLocks`).
 * 확정·다시 만들기 훅은 따로 진입 조건을 검사하지 않는다. 막힌 조작은 화면에서 누를 수 없다.
 *
 * | 모드        | 조건                                  | 수정 | 다시 만들기 | 확정·체크 상자 |
 * | ----------- | ------------------------------------- | ---- | ----------- | -------------- |
 * | `locked`    | 확인 시트가 열림 또는 쓰기 요청 중    | 막음 | 막음        | 막음           |
 * | `editing`   | 편집 중                               | 막음 | 열림(안내)  | 막음           |
 * | `reloading` | 확정 409·404 뒤 카드 재조회 중        | 열림 | 열림        | 막음           |
 * | `idle`      | 그 밖                                 | 열림 | 열림        | 열림           |
 *
 * - 시트가 열린 동안 막는 것은 배경막을 우회한 조작을 막기 위해서다 (제안). 스펙은 다시 만들기 요청 중의 잠금만 적는다.
 * - 편집 중 다시 만들기를 누르면 시트 대신 "먼저 편집을 취소하세요"를 보인다(패널이 처리).
 * - 재조회 중에는 낡은 카드 기준으로 선택을 바꾸지 않도록 확정 조작만 막는다 (제안).
 * - "확정"은 이 잠금과 별도로 정리된 선택이 1~100개일 때만 열린다.
 */
type PanelMode = "locked" | "editing" | "reloading" | "idle";

interface PanelModeInput {
  /** 다시 만들기·확정 쓰기 요청 중 */
  busy: boolean;
  /** 다시 만들기·확정 확인 시트가 열림 */
  sheetOpen: boolean;
  editing: boolean;
  /** 확정 409·404 뒤 카드 재조회 중 */
  reloading: boolean;
}

export interface CardLocks {
  edit: boolean;
  regenerate: boolean;
  /** "확정" 버튼과 항목 체크 상자 */
  confirm: boolean;
}

export function panelMode({ busy, sheetOpen, editing, reloading }: PanelModeInput): PanelMode {
  if (busy || sheetOpen) return "locked";
  if (editing) return "editing";
  if (reloading) return "reloading";
  return "idle";
}

const LOCKS: Readonly<Record<PanelMode, CardLocks>> = {
  locked: { edit: true, regenerate: true, confirm: true },
  editing: { edit: true, regenerate: false, confirm: true },
  reloading: { edit: false, regenerate: false, confirm: true },
  idle: { edit: false, regenerate: false, confirm: false },
};

export function cardLocks(mode: PanelMode): CardLocks {
  return LOCKS[mode];
}
