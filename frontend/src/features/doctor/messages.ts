/**
 * 화면 ③ 문구(스펙 3.2·3.4).
 *
 * - "환자를 고르세요"·"환자를 찾을 수 없습니다"·"대화 (준비 중)"·"섭취 부족 위험"·"판정 없음"·출처 두 가지는 스펙 문구다.
 *   경고 패널은 "영양불량"이라는 말을 쓰지 않는다.
 * - "기록 없음"(값이 `null`)·빈 목록 안내·패널 제목은 구현 중 정한 제안이다.
 * - 섭취 추이의 "발주 없음"(발주가 없는 처방 날, 계획 Story 10 T10.3)·처방 표시·표 머리글·표와 차트 이름도 제안이다.
 * - 조회 상태 안내(불러오는 중·연결 실패·다시 시도·새로 고치지 못함)는 `ResourcePanel`의 공용 문구를 쓴다.
 * - 추천 카드 문구(`RECOMMENDATION_MESSAGES`)의 출처는 그 표의 주석에 적는다.
 */
export const DOCTOR_MESSAGES = {
  pickPatient: "환자를 고르세요",
  patientNotFound: "환자를 찾을 수 없습니다",
  chatPlaceholder: "대화 (준비 중)",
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
  summary: "요약",
  trend: "섭취 추이",
  alert: "섭취 부족 위험",
  prescriptions: "처방 이력",
  /** 제안 */
  recommendation: "추천 카드",
  chat: "대화",
} as const;

/**
 * 추천 카드 문구(스펙 3.6).
 * - 스펙 문구: 카드 없음·생성 실패 안내, "추천 만들기"·"다시 만들기", 다시 만들기 확인 시트 본문, 오류 안내 4종.
 * - 제안 문구: 확인 시트 제목·확인 버튼, 카드가 없을 때 "추천 만들기" 시트 본문, 항목의 "기간 N일"·"재평가일"·
 *   "근거" 머리말, "마지막 수정" 머리말, 항목·주의 문구 목록 이름.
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
  durationPrefix: "기간",
  reviewDatePrefix: "재평가일",
  evidencePrefix: "근거",
  lastModified: "마지막 수정",
  notFound: "환자 또는 카드를 찾을 수 없습니다.",
  invalid: "입력값을 확인하세요.",
  unreachable: "서버에 연결할 수 없습니다. 다시 시도하세요.",
} as const;
