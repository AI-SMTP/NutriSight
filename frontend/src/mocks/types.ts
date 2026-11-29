// 모의 API 메모리 상태의 레코드 타입. 필드 이름·값은 data-model.md의 테이블을 따른다.
import type {
  Meal,
  OrderStatus,
  PhotoKind,
  PhotoOutcome,
  PhotoStage,
  PhotoStatus,
  RecordStatus,
  Slot,
  StaffZeroReason,
} from "../api/provisional";
import type {
  Alert,
  AlertLevel,
  DailyIntake,
  PatientDetail,
  Prescription,
  Recommendation,
} from "../api/patients";
import type { Thread, ThreadMessage } from "../api/threads";

/** `patients` 중 화면 ①②가 쓰는 필드 */
export interface MockPatient {
  readonly patient_id: string;
  readonly display_name: string;
  readonly room: string;
}

/** `meal_plans` + `meal_plan_slots` */
export interface MockPlan {
  readonly meal_plan_id: string;
  readonly date: string;
  readonly meal: Meal;
  readonly slots: readonly Slot[];
  readonly baseline_photo_id: string | null;
}

/** `meal_orders` 중 화면 ①②가 쓰는 필드 */
export interface MockOrder {
  readonly meal_order_id: string;
  readonly patient_id: string;
  readonly meal_plan_id: string;
  readonly order_status: OrderStatus;
  readonly record_status: RecordStatus;
  readonly staff_zero_reason: StaffZeroReason | null;
  readonly post_photo_id: string | null;
}

/** `photos` 중 화면 ①②④가 쓰는 필드 */
export interface MockPhoto {
  readonly photo_id: string;
  readonly kind: PhotoKind;
  readonly meal_plan_id: string;
  /** 식후 사진만 */
  readonly meal_order_id: string | null;
  readonly status: PhotoStatus;
  readonly stage: PhotoStage | null;
  /** 처리 결과. `done`일 때만 값이 있다 */
  readonly outcome: PhotoOutcome | null;
  /** 실패 사유(`"<단계>: <사유>"`). `failed`일 때만 값이 있다 */
  readonly error: string | null;
  readonly uploaded_at: string;
  /** 마지막 상태 변경 시각(처음에는 `uploaded_at`) */
  readonly updated_at: string;
}

/** 끼니 기록 한 건의 섭취량(`meal_orders.energy_kcal_est`·`protein_g_est`) */
export interface MealIntake {
  readonly energy_kcal: number;
  readonly protein_g: number;
}

/**
 * 화면 ③④의 환자·추천·처방 모의 상태. 값 모양은 생성 타입(`src/api/patients.ts`)을 그대로 쓴다.
 * 시연일 추이 행은 저장하지 않고 발주(`MockState.orders`)와 `mealRecords`에서 계산한다.
 */
export interface MockClinical {
  /** 환자별 요약 */
  readonly details: Readonly<Record<string, PatientDetail>>;
  /** 환자별 시연일 이전 일별 섭취(오래된 날부터) */
  readonly history: Readonly<Record<string, readonly DailyIntake[]>>;
  /** 발주 ID → 끼니 섭취량 */
  readonly mealRecords: Readonly<Record<string, MealIntake>>;
  /** 환자별 최신 판정. 판정이 없으면 `null` */
  readonly alerts: Readonly<Record<string, Alert | null>>;
  /** 모든 상태의 추천 카드 */
  readonly recommendations: readonly Recommendation[];
  /** 확정 처방 */
  readonly prescriptions: readonly Prescription[];
  /** 다음 추천 생성이 실패할 환자 ID 목록(한 번 쓰면 하나 소모) */
  readonly failGeneration: readonly string[];
  /** 모의 시계가 지금까지 낸 시각 수 */
  readonly clockSeq: number;
  /** 다음에 만들 카드·처방 ID 번호 */
  readonly idSeq: number;
}

/**
 * 화면 ③ 대화 패널의 모의 상태. 스레드는 `chat_threads` 행, 메시지는 체크포인트에서 보이는 질문·본문 있는 답변이다.
 * 값 모양은 생성 타입(`src/api/threads.ts`)을 그대로 쓴다.
 */
export interface MockChat {
  /** 모든 환자의 스레드(만든 순서) */
  readonly threads: readonly Thread[];
  /** 스레드 ID → 질문·답변 기록(오래된 것부터). 질문이 없는 스레드는 키가 없다 */
  readonly messages: Readonly<Record<string, readonly ThreadMessage[]>>;
  /** 실행 중인 턴이 있는 스레드 ID 목록 */
  readonly running: readonly string[];
  /** 다음에 만들 스레드 ID 번호 */
  readonly threadSeq: number;
  /** 다음 턴을 첫 토큰 뒤 끝낼 `error.code`. 없으면 `null` */
  readonly failNextTurn: string | null;
  /** 다음 턴의 응답 스트림을 첫 토큰 뒤 종료 이벤트 없이 닫을지 */
  readonly dropNextStream: boolean;
  /** 끊김 턴의 기록을 `chat.releaseDroppedTurn()`까지 보류할지(`dropNextStream`과 함께 소비한다) */
  readonly holdDroppedTurn: boolean;
}

/** 모의 API 전체 상태. 갱신은 항상 새 객체로 한다 */
export interface MockState {
  readonly demoDate: string;
  readonly patients: readonly MockPatient[];
  readonly plans: readonly MockPlan[];
  readonly orders: readonly MockOrder[];
  readonly photos: readonly MockPhoto[];
  /** 다음에 만들 사진 ID 번호 */
  readonly nextPhotoSeq: number;
  /** 환자·추천·처방 상태 */
  readonly clinical: MockClinical;
  /** 경고 시나리오(모의 전용): 그 환자의 끼니가 기록되면 옮겨 갈 판정 수준. 없는 환자는 수준 유지 */
  readonly alertScenarios: Readonly<Record<string, AlertLevel>>;
  /** 다음 섭취 추정을 실패시킬 환자 ID 목록(한 번 쓰면 하나 소모) */
  readonly failNext: readonly string[];
  /** 대화 스레드·메시지·실행 중 상태 */
  readonly chat: MockChat;
}
