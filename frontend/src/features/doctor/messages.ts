import type { ApiErrorKind } from "../../api/provisional";

/**
 * 화면 ③ 문구(`docs/specs/frontend-doctor-status.md` '라우트와 레이아웃'·'조회 규칙').
 *
 * - "환자를 고르세요"·"환자를 찾을 수 없습니다"·"섭취 부족 위험"·"판정 없음"·출처 두 가지는 참조 문서의 문구다.
 *   경고 패널은 "영양불량"이라는 말을 쓰지 않는다.
 * - "기록 없음"(값이 `null`)·빈 목록 안내·패널 제목은 구현 중 정한 제안이다.
 * - 섭취 추이의 "발주 없음"(발주가 없는 처방 날)·처방 표시·표 머리글·표와 차트 이름도 제안이다.
 * - 조회 상태 안내(불러오는 중·연결 실패·다시 시도·새로 고치지 못함)는 `ResourcePanel`의 공용 문구를 쓴다.
 * - 추천 카드 문구(`RECOMMENDATION_MESSAGES`)의 출처는 그 표의 주석에 적는다.
 */
export const DOCTOR_MESSAGES = {
  pickPatient: "환자를 고르세요",
  patientNotFound: "환자를 찾을 수 없습니다",
  noRecord: "기록 없음",
  none: "없음",
  noPatients: "환자가 없습니다",
  noPrescriptions: "처방 이력이 없습니다",
  fromRecommendation: "추천에서 확정",
  directPrescription: "직접 작성",
  noOrders: "발주 없음",
  noTrend: "기간 안에 섭취 기록이 없습니다",
  prescriptionMark: "처방 확정",
  trendTable: "날짜별 섭취 추이 표",
} as const;

/** 섭취 추이 표 머리글. 열량·단백질은 `labels.ts`의 `NUTRIENT_LABELS`를 쓴다 */
export const TREND_COLUMNS = {
  date: "날짜",
  recorded: "기록",
  unrecorded: "미기록",
  npo: "금식",
  prescription: "처방",
} as const;

/** 패널 제목(영역 이름) */
export const PANEL_TITLES = {
  patients: "환자 목록",
  /** 본문(환자별 패널 묶음) 영역 이름. 제안 */
  main: "환자 정보",
  summary: "요약",
  trend: "섭취 추이",
  alert: "섭취 부족 위험",
  prescriptions: "처방 이력",
  /** 제안 */
  recommendation: "추천 카드",
  chat: "대화",
} as const;

/**
 * 추천 카드 문구(참조 문서 '추천 카드 조작').
 * - 참조 문서의 문구: 카드 없음·생성 실패 안내, "추천 만들기"·"다시 만들기", 다시 만들기 확인 시트 본문, 오류 안내 4종.
 * - 제안 문구: 확인 시트 제목·확인 버튼, 카드가 없을 때 "추천 만들기" 시트 본문, 항목의 "기간 N일"·"재평가일"·
 *   "근거" 머리말, "마지막 수정" 머리말, 항목·주의 문구 목록 이름, 주의 문구 카드 제목 "확인할 점".
 */
export const RECOMMENDATION_MESSAGES = {
  noCard: "추천 카드가 없습니다",
  failed: "추천 생성에 실패했습니다",
  create: "추천 만들기",
  regenerate: "다시 만들기",
  regenerateSheetTitle: "추천 카드를 다시 만들까요?",
  regenerateSheetMessage: "현재 카드는 이전 카드로 바뀌고 새 카드를 만듭니다",
  createSheetTitle: "추천 카드를 만들까요?",
  createSheetMessage: "새 추천 카드를 만듭니다",
  itemList: "추천 항목",
  cautionList: "주의 문구",
  /** 주의 문구 카드 제목(최종안 Notion, 제안). 목록 이름 `cautionList`와 따로 둔다 */
  cautionTitle: "확인할 점",
  durationPrefix: "기간",
  reviewDatePrefix: "재평가일",
  evidencePrefix: "근거",
  lastModified: "마지막 수정",
  notFound: "환자 또는 카드를 찾을 수 없습니다.",
  invalid: "입력값을 확인하세요.",
  unreachable: "서버에 연결할 수 없습니다. 다시 시도하세요.",
} as const;

/**
 * 추천 카드 쓰기(다시 만들기·PATCH) 실패 안내(참조 문서 '오류' 표). 404 → 찾을 수 없음, 422 → 입력값, 그 밖 → 연결 실패.
 * PATCH 409(`stale`·`not_editable`)는 편집기가 따로 고른다.
 */
export function writeErrorMessage(kind: ApiErrorKind): string {
  if (kind === "not_found") return RECOMMENDATION_MESSAGES.notFound;
  if (kind === "invalid") return RECOMMENDATION_MESSAGES.invalid;
  return RECOMMENDATION_MESSAGES.unreachable;
}

/**
 * 추천 카드 편집 문구(참조 문서 '수정 (PATCH)'·'오류'·'stale 뒤 다시 저장').
 * - 참조 문서의 문구: "수정", "내 수정으로 다시 저장", "내 수정 버리기", PATCH 409 안내 2종, 고정 버전 위 안내,
 *   "최신 카드", 다시 읽기 실패 안내와 "다시 시도", 저장 닫힘 안내, "먼저 편집을 취소하세요".
 * - 제안 문구: "저장", 편집기 이름 "카드 편집", 다시 읽는 중 안내, "항목 추가"·"삭제", 새 항목 이름 "새 항목",
 *   항목 묶음 이름 "항목 N".
 * - 참조 문서의 "최신 카드를 읽지 못했습니다 · 다시 시도"는 안내 글(`reloadFailed`)과 공용 "다시 시도" 버튼
 *   (`RetryMessage`, `VIEW_MESSAGES.retry`)으로 나눠 보인다 (제안).
 */
export const EDIT_MESSAGES = {
  edit: "수정",
  save: "저장",
  resave: "내 수정으로 다시 저장",
  discard: "내 수정 버리기",
  editor: "카드 편집",
  stale: "다른 곳에서 카드가 바뀌었습니다. 최신 카드를 확인하고 다시 저장하세요.",
  notEditable: "이 카드는 더 이상 고칠 수 없습니다.",
  pinnedTitle: "최신 카드",
  pinnedNotice:
    "저장하면 최신 카드의 항목 목록이 내 초안으로 바뀝니다. 초안에 없는 항목은 지워집니다.",
  reloading: "최신 카드를 다시 읽는 중입니다",
  reloadFailed: "최신 카드를 읽지 못했습니다",
  closed:
    "카드가 새로 만들어졌거나 확정되어 이 초안은 저장할 수 없습니다. 초안을 참고해 새 카드에서 다시 수정하세요.",
  cancelEditFirst: "먼저 편집을 취소하세요",
  addItem: "항목 추가",
  removeItem: "삭제",
  newItem: "새 항목",
  itemGroup: "항목",
} as const;

/**
 * 항목 편집기 칸 이름과 입력 검사 문구(참조 문서 '수정 (PATCH)').
 * - "존재하지 않는 날짜입니다"·"YYYY-MM-DD로 입력하세요"는 제안이다.
 * - 제안 문구: 칸 이름 5개, 나머지 검사 문구.
 */
export const DRAFT_MESSAGES = {
  typeField: "유형",
  titleField: "제목",
  detailField: "내용",
  durationField: "기간(일)",
  reviewDateField: "재평가일",
  type: "유형을 고르세요",
  title: "제목은 1~100자로 입력하세요",
  detail: "내용은 1000자 이하로 입력하세요",
  duration: "기간은 1~365 사이의 정수로 입력하세요",
  dateMissing: "존재하지 않는 날짜입니다",
  dateFormat: "YYYY-MM-DD로 입력하세요",
} as const;

/**
 * 추천 항목 확정 문구(참조 문서 '확정'·'오류').
 * - 참조 문서의 문구: "확정", 100개 상한 안내, 확정 409 안내. 404·422·연결 실패는 `RECOMMENDATION_MESSAGES`의 문구를 쓴다.
 * - 제안 문구: 체크 상자 이름 머리말 "확정 선택", 확인 시트 제목·본문, 시트 항목 목록 이름 "확정할 항목".
 */
export const CONFIRM_MESSAGES = {
  confirm: "확정",
  limit: "한 번에 100개까지 확정할 수 있습니다",
  conflict: "카드가 바뀌어 확정하지 못했습니다. 최신 카드를 확인하세요.",
  selectPrefix: "확정 선택",
  sheetTitle: "선택한 항목을 확정할까요?",
  sheetMessage: "아래 항목으로 처방을 확정합니다. 확정하면 이 추천 카드는 닫힙니다.",
  sheetItems: "확정할 항목",
  /** 버튼 줄 "확정" 옆 선택 개수(제안, 시각 정리 예외). 버튼 이름에 넣지 않는다 */
  selectedCount: (n: number) => `${n}개 선택`,
} as const;

/** 확정 실패 안내(참조 문서 '오류' 표). 409(`stale`·`not_editable`)는 확정 409 안내, 그 밖은 쓰기 공통 안내 */
export function confirmErrorMessage(kind: ApiErrorKind): string {
  return kind === "conflict" ? CONFIRM_MESSAGES.conflict : writeErrorMessage(kind);
}

/**
 * 직접 처방 문구(참조 문서 '직접 처방').
 * - 참조 문서의 문구: "직접 처방", 확인 중·저장 확인·결과 미확인 안내, "다시 확인", "새 처방으로 다시 작성"과 그 경고.
 *   404·422·연결 실패 안내는 `writeErrorMessage`(오류 표)를 쓴다.
 * - 제안 문구: 편집기 이름 "직접 처방 편집", "취소", 확인 시트 제목·본문, 다시 작성 시트 제목.
 *   "확정"·100개 상한 안내·시트 항목 목록 이름은 `CONFIRM_MESSAGES`의 문구를 함께 쓴다 (제안).
 */
export const DIRECT_MESSAGES = {
  open: "직접 처방",
  editor: "직접 처방 편집",
  cancel: "취소",
  sheetTitle: "직접 처방을 확정할까요?",
  sheetMessage: "아래 항목으로 처방을 확정합니다.",
  checking: "저장되었는지 확인하는 중입니다",
  saved: "처방이 저장되어 있었습니다",
  unconfirmed: "저장 결과를 확인하지 못했습니다. 잠시 뒤 다시 확인하세요.",
  recheck: "다시 확인",
  rewrite: "새 처방으로 다시 작성",
  rewriteTitle: "새 처방으로 다시 작성할까요?",
  rewriteWarning: "앞선 요청이 늦게 저장되면 처방이 두 건이 될 수 있습니다.",
} as const;
