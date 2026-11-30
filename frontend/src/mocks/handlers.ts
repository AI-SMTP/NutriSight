/**
 * 모의 API 기본 REST 핸들러. 브라우저 워커와 Vitest node 서버가 함께 쓴다.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` '임시 API 계약' 표와 404·409 구분, 'MSW 픽스처'의 모의 규칙,
 *   '제출과 잠금 규칙'의 업로드·전량 기록 임시 규칙.
 * - 상태는 `mockState`(메모리)에 두고, 상태 전이는 `operations.ts`의 순수 함수가 만든다.
 * - 환자·추천·처방 엔드포인트 10개(`docs/specs/patient-recommendation-api.md` 'HTTP API' 표)는 `clinical.ts`의
 *   순수 함수로 조회·전이하고, 쓰기가 성공하면 결과 이벤트를 `eventBus.publishSystem`으로 차례로 발행한다.
 * - 식후 사진·기준 사진 저장이 성공하면 처리 단계 런타임(`runtime.ts`)에 넘긴다. 단계 진행과
 *   `photo.status_changed` 발행, 기준 사진 재처리 규칙은 런타임이 맡는다.
 * - 대화 API 4개(스레드 목록·생성, 메시지 조회, 질문 SSE)는 `chatHandlers.ts`가 맡는다.
 * - 사진 목록·재시도(`docs/specs/photo-pipeline.md` 'HTTP API')와 전량 기록의 끼니 기록 반영은 `mealActions.ts`의
 *   순수 함수로 계산한다. 재시도는 `queued` 커밋 → 상태 이벤트 발행 → 작업 등록 → 202 순서이고, 전량 기록은
 *   저장 → `intake.updated` → (`alert.changed`) → (상승이면) 상승 훅 → 200 순서다(응답은 훅을 기다리지 않는다).
 */
import {
  http,
  HttpResponse,
  type DefaultBodyType,
  type HttpHandler,
  type HttpResponseResolver,
} from "msw";

import type { PatientDetail } from "../api/patients";
import type { StaffZeroReason } from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";
import { chatHandlers } from "./chatHandlers";
import {
  confirmRecommendation,
  createPrescription,
  patchRecommendation,
  regenerateRecommendation,
  type ClinicalResult,
} from "./clinical";
import {
  currentRecommendation,
  intakeTrend,
  listPatientItems,
  patientDetail,
  patientPrescriptions,
} from "./clinicalQueries";
import { validateTrendDays } from "./clinicalValidation";
import { listPhotoViews, recordStaffZeroOutcome, retryPhoto } from "./mealActions";
import { acceptPostPhoto, findPlan, registerBaseline, toMealDetail } from "./operations";
import { validatePathId, validatePhotoQuery } from "./photoValidation";
import {
  CONFLICT_DETAIL,
  INVALID_DETAIL,
  NOT_FOUND_DETAIL,
  PLAN_NOT_FOUND_DETAIL,
  detailResponse as detail,
} from "./errorHandlers";
import { readJson } from "./requestBody";
import { currentMockRuntime } from "./runtime";
import { mockState } from "./state";
import type { MockState } from "./types";
import { saveAndPublish, type WriteFailure } from "./writeResult";

export { errorHandlers } from "./errorHandlers";

const STAFF_ZERO_REASONS: ReadonlySet<unknown> = new Set<StaffZeroReason>(["refused", "not_eaten"]);

function isStaffZeroReason(value: unknown): value is StaffZeroReason {
  return STAFF_ZERO_REASONS.has(value);
}

const invalid = () => detail(422, INVALID_DETAIL);

/**
 * 쓰기 결과. `Outcome`(상태 전이)과 `WriteOutcome`(이벤트를 싣는 쓰기)이 모두 이 모양에 맞는다.
 * 성공은 `events`가 선택이고, 실패는 `WriteFailure`다.
 */
type HandlerOutcome<T> =
  { ok: true; state: MockState; value: T; events?: readonly SystemEvent[] } | WriteFailure;

/**
 * 상태 전이를 적용하고 결과를 응답으로 바꾼다. 실패면 상태를 바꾸지 않고 `detail`(없으면 상태 코드별 기본 문구)로 답한다.
 * 성공이면 상태를 저장한 뒤 `events`를 차례로 발행하고 `after`를 부른다(응답 값, 바뀌기 전 상태, 성공 결과 전체를 받는다).
 */
function commit<R extends HandlerOutcome<object>>(
  run: (state: MockState) => R,
  successStatus: number,
  after?: (
    value: Extract<R, { ok: true }>["value"],
    before: MockState,
    success: Extract<R, { ok: true }>,
  ) => void,
): Response {
  const before = mockState.get();
  const outcome = run(before);
  if (!outcome.ok) {
    const fallback = outcome.status === 404 ? NOT_FOUND_DETAIL : CONFLICT_DETAIL;
    return detail(outcome.status, outcome.detail ?? fallback);
  }
  saveAndPublish(outcome.state, outcome.events ?? []);
  after?.(outcome.value, before, outcome as Extract<R, { ok: true }>);
  return HttpResponse.json(outcome.value, { status: successStatus });
}

/**
 * multipart 본문을 읽는다. 본문을 multipart로 해석할 수 없으면 `null`(→ 422).
 * `Request.formData()`는 Content-Type이 multipart·urlencoded가 아니거나 본문이 깨졌을 때
 * `TypeError`를 던진다(Fetch 표준). 그 밖의 예외는 핸들러 자체의 결함이므로 422로 숨기지 않고 다시 던진다.
 */
async function readForm(request: Request): Promise<FormData | null> {
  try {
    return await request.formData();
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

/** 파일 항목이 있는지. 문자열 필드는 파일이 아니다 */
function hasFile(form: FormData): boolean {
  const file = form.get("file");
  return file !== null && typeof file !== "string";
}

/** 문자열 필드 값. 없거나 파일이면 `null` */
function textField(form: FormData, name: string): string | null {
  const value = form.get(name);
  return typeof value === "string" && value !== "" ? value : null;
}

function now(): string {
  return new Date().toISOString();
}

/** 환자가 있으면 `read` 결과를, 없으면 404를 돌려준다 */
function readPatient(
  patientId: string,
  read: (state: MockState, patient: PatientDetail) => object | null,
): Response {
  const state = mockState.get();
  const patient = patientDetail(state, patientId);
  if (patient === undefined) return detail(404, NOT_FOUND_DETAIL);
  return HttpResponse.json(read(state, patient));
}

/** `GET /api/patients/:id{suffix}` 조회 핸들러 */
function patientGet(
  suffix: string,
  read: (state: MockState, patient: PatientDetail) => object | null,
) {
  return http.get<{ id: string }>(`/api/patients/:id${suffix}`, ({ params }) =>
    readPatient(params.id, read),
  );
}

/** JSON 본문을 받는 임상 쓰기 핸들러 본체. 대상 ID는 경로의 `:id`다 */
function jsonWrite(
  op: (state: MockState, id: string, body: unknown) => ClinicalResult<object>,
  status: number,
): HttpResponseResolver<{ id: string }, DefaultBodyType, undefined> {
  return async ({ params, request }) => {
    const body = await readJson(request);
    return commit((state) => op(state, params.id, body), status);
  };
}

/** 화면 ④ 사진 목록·재시도 */
const photoHandlers: HttpHandler[] = [
  http.get("/api/photos", ({ request }) => {
    const query = validatePhotoQuery(new URL(request.url).searchParams);
    if (!query.ok) return detail(422, query.detail);
    const state = mockState.get();
    const plan = findPlan(state, query.value.date, query.value.meal);
    if (!plan) return detail(404, PLAN_NOT_FOUND_DETAIL);
    return HttpResponse.json(listPhotoViews(state, plan));
  }),

  http.post<{ id: string }>("/api/photos/:id/retry", ({ params }) => {
    const photoId = validatePathId("photo_id", params.id);
    if (!photoId.ok) return detail(422, photoId.detail);
    return commit(
      (state) => retryPhoto(state, photoId.value, now()),
      202,
      (value) => currentMockRuntime().photoRetried(value.photo_id),
    );
  }),
];

/** 환자·추천·처방 엔드포인트 10개 */
const clinicalHandlers: HttpHandler[] = [
  http.get("/api/patients", () => HttpResponse.json(listPatientItems(mockState.get()))),

  patientGet("", (_state, patient) => patient),

  http.get<{ id: string }>("/api/patients/:id/intake", ({ params, request }) => {
    const days = validateTrendDays(new URL(request.url).searchParams.get("days"));
    if (!days.ok) return detail(422, days.detail);
    return readPatient(params.id, (state) => intakeTrend(state, params.id, days.value));
  }),

  patientGet("/alert", (state, { patient_id }) => state.clinical.alerts[patient_id] ?? null),

  patientGet("/recommendation", (state, { patient_id }) =>
    currentRecommendation(state, patient_id),
  ),

  patientGet("/prescriptions", (state, { patient_id }) => patientPrescriptions(state, patient_id)),

  http.patch<{ id: string }>("/api/recommendations/:id", jsonWrite(patchRecommendation, 200)),

  http.post<{ id: string }>(
    "/api/recommendations/:id/confirm",
    jsonWrite(confirmRecommendation, 201),
  ),

  http.post<{ id: string }>("/api/patients/:id/recommendation/regenerate", ({ params }) =>
    commit((state) => regenerateRecommendation(state, params.id), 201),
  ),

  http.post<{ id: string }>("/api/patients/:id/prescriptions", jsonWrite(createPrescription, 201)),
];

export const handlers: HttpHandler[] = [
  http.get("/api/meta", () => HttpResponse.json({ demo_date: mockState.get().demoDate })),

  http.get<{ date: string; meal: string }>("/api/meals/:date/:meal", ({ params }) => {
    const state = mockState.get();
    const plan = findPlan(state, params.date, params.meal);
    if (!plan) return detail(404, PLAN_NOT_FOUND_DETAIL);
    return HttpResponse.json(toMealDetail(state, plan));
  }),

  http.post<{ date: string; meal: string }>(
    "/api/meals/:date/:meal/baseline",
    async ({ params, request }) => {
      const form = await readForm(request);
      if (!form || !hasFile(form)) return invalid();
      return commit(
        (state) => registerBaseline(state, { date: params.date, meal: params.meal, now: now() }),
        201,
        (value, before) => {
          const previous = findPlan(before, params.date, params.meal)?.baseline_photo_id ?? null;
          currentMockRuntime().baselineRegistered({
            photoId: value.photo_id,
            replaced: previous !== null,
          });
        },
      );
    },
  ),

  http.post("/api/photos", async ({ request }) => {
    const form = await readForm(request);
    if (!form || !hasFile(form)) return invalid();
    const patientId = textField(form, "patient_id");
    const date = textField(form, "date");
    const meal = textField(form, "meal");
    if (!patientId || !date || !meal) return invalid();
    return commit(
      (state) => acceptPostPhoto(state, { patientId, date, meal, now: now() }),
      202,
      (value) => currentMockRuntime().photoAccepted(value.photo_id),
    );
  }),

  http.post<{ id: string }>("/api/meal-orders/:id/staff-zero", async ({ params, request }) => {
    const body = await readJson(request);
    const reason =
      typeof body === "object" && body !== null && "reason" in body ? body.reason : null;
    if (!isStaffZeroReason(reason)) return invalid();
    return commit(
      (state) => recordStaffZeroOutcome(state, { mealOrderId: params.id, reason }),
      200,
      (_value, _before, success) => {
        if (success.levelChange === "rose") currentMockRuntime().riseHook(success.patientId);
      },
    );
  }),

  ...photoHandlers,
  ...clinicalHandlers,
  ...chatHandlers,
];
