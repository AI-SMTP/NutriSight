/**
 * 화면 ④와 전량 기록의 모의 쓰기·조회(순수 함수): 사진 목록, 사진 재시도, 전량 기록의 끼니 기록 반영.
 * 받은 상태를 고치지 않고 새 상태와 발행할 이벤트를 돌려준다. 저장·발행은 핸들러의 `commit`이 한다.
 *
 * - 정본: `docs/specs/photo-pipeline.md` '쓰기 서비스'(전량 기록·재시도·사진 목록),
 *   `backend/app/services/meal_actions.py`의 `retry_photo`(129~149행).
 * - 전량 기록의 섭취량은 0이다(제안, 모의 전용). 판정 수준은 경고 시나리오가 정한다(`clinical.ts`).
 */
import type { PhotoStatusView, RetryAccepted } from "../api/photos";
import type { StaffZeroReason, StaffZeroResult } from "../api/provisional";
import { recordMeal, type LevelChange } from "./clinicalOutcome";
import { CONFLICT, findPhoto, NOT_FOUND, planOf, recordStaffZero } from "./operations";
import { applyStep, postPhotoEvent, QUEUED } from "./pipeline";
import type { MealIntake, MockPlan, MockState } from "./types";
import type { WriteOutcome } from "./writeResult";

/** 전량 기록의 섭취량 */
const ZERO_INTAKE: MealIntake = { energy_kcal: 0, protein_g: 0 };

/** `GET /api/photos` 본문: 그 계획의 발주에 현재 연결된 식후 사진만 `patient_id` 순 */
export function listPhotoViews(state: MockState, plan: MockPlan): PhotoStatusView[] {
  return state.orders
    .filter((o) => o.meal_plan_id === plan.meal_plan_id)
    .toSorted((a, b) => a.patient_id.localeCompare(b.patient_id))
    .flatMap((order): PhotoStatusView[] => {
      const photo = findPhoto(state, order.post_photo_id);
      if (!photo) return [];
      const patient = state.patients.find((p) => p.patient_id === order.patient_id);
      return [
        {
          photo_id: photo.photo_id,
          meal_order_id: order.meal_order_id,
          patient_id: order.patient_id,
          display_name: patient?.display_name ?? order.patient_id,
          status: photo.status,
          stage: photo.stage,
          outcome: photo.outcome,
          error: photo.error,
          uploaded_at: photo.uploaded_at,
          updated_at: photo.updated_at,
        },
      ];
    });
}

/**
 * `POST /api/photos/{id}/retry`: 사진 없음 404 → 기준 사진·현재 식후 사진 아님·`failed` 아님·시연일 끼니 아님 409.
 * 성공이면 사진을 `queued`로 바꾸고 `stage`·`outcome`·`error`를 비우며 `updated_at = now`, 발주를 `pending`으로
 * 둔 상태와 `photo.status_changed`(`queued`)를 돌려준다. 작업 등록은 핸들러가 저장·발행 뒤에 한다.
 */
export function retryPhoto(
  state: MockState,
  photoId: string,
  now: string,
): WriteOutcome<RetryAccepted> {
  const photo = findPhoto(state, photoId);
  if (!photo) return NOT_FOUND;
  const order = state.orders.find((o) => o.post_photo_id === photoId);
  if (photo.kind !== "post" || !order || photo.status !== "failed") return CONFLICT;
  if (planOf(state, order)?.date !== state.demoDate) return CONFLICT;
  const queued = applyStep(state, photoId, QUEUED, now);
  const saved = findPhoto(queued, photoId)!;
  return {
    ok: true,
    state: queued,
    value: { photo_id: photoId, status: "queued" },
    events: [{ name: "photo.status_changed", data: postPhotoEvent(queued, saved, now) }],
  };
}

/** 전량 기록 결과와 판정 수준 변화(상승이면 핸들러가 상승 훅을 띄운다) */
type StaffZeroOutcome = WriteOutcome<
  StaffZeroResult,
  { readonly patientId: string; readonly levelChange: LevelChange }
>;

/**
 * `POST /api/meal-orders/{id}/staff-zero`: 발주 갱신(`recorded`·사유·연결 끊기)과 섭취 0 끼니 기록·판정을
 * 한 번에 계산한다. 이벤트는 `intake.updated`, (수준이 바뀌었으면) `alert.changed`이고 사진 이벤트는 없다.
 */
export function recordStaffZeroOutcome(
  state: MockState,
  args: { mealOrderId: string; reason: StaffZeroReason },
): StaffZeroOutcome {
  const outcome = recordStaffZero(state, args);
  if (!outcome.ok) return outcome;
  const order = state.orders.find((o) => o.meal_order_id === args.mealOrderId)!;
  const recorded = recordMeal(outcome.state, {
    patientId: order.patient_id,
    mealOrderId: order.meal_order_id,
    date: planOf(state, order)?.date ?? state.demoDate,
    intake: ZERO_INTAKE,
  });
  return {
    ok: true,
    state: recorded.state,
    value: outcome.value,
    events: recorded.events,
    patientId: order.patient_id,
    levelChange: recorded.levelChange,
  };
}
