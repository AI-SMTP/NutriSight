# 사진 업로드·분석·상태 이벤트 흐름

> 기준·식후 사진 업로드와 전량 기록, 분석 작업 실행기, 끼니 기록 반영, 경고 상승 훅 호출, 재기동 복구, `GET /api/events` SSE의 백엔드 동작과 화면 ①② 연결 (팀 제안안 기준).

## 개요

식후 사진이 올라오면 사진 상태가 `queued → analyzing → done`으로 바뀌고, 그 변화가 SSE로 화면에 전달된다. 분석이 끝나면 끼니 기록(칸별 섭취·끼니 영양소)이 저장되고, 그날 일별 섭취와 경고 판정이 갱신된다. 경고 수준이 오르면 추천 훅(`on_alert_evaluated`)이 불려 추천 카드가 생긴다.

- 기준 사진이 없으면 식후 사진은 `waiting_baseline`으로 기다리고, 기준 사진이 올라오면 자동으로 분석된다.
- 실패한 사진은 재시도 API로 다시 분석한다. 분석 실패 때 자동 재시도는 설정 횟수(기본 1회)다.
- 기준 사진을 바꾸면 그 끼니의 현재 식후 사진을 모두 다시 분석한다.
- 서버를 다시 켜면 처리 중이던 사진을 복구하고, 처리되지 않은 상승 판정의 훅을 다시 부른다.
- 화면 ①②는 생성 클라이언트로 실제 API를 부른다.

선행 문서: 백엔드 계약·Fake는 `docs/specs/backend-contracts.md`, 저장소·시드는 `docs/specs/storage-seed.md`, 환자·추천·처방 API와 쓰기 실행기·이벤트 버스·훅은 `docs/specs/patient-recommendation-api.md`, 화면 ①②는 `docs/specs/frontend-shell-upload.md`. 이름·상태 값은 `docs/data-model.md`를 정본으로 따른다.

## 구조 / 스키마

### 파일 구성

```
backend/app/
  api/
    meals.py            GET /meta, GET /meals/{date}/{meal}, POST …/baseline
    photos.py           POST /photos, GET /photos, POST /photos/{id}/retry
    meal_orders.py      POST /meal-orders/{id}/staff-zero
    events.py           GET /events (SSE)
    uploads.py          read_upload_bytes: 업로드 파트 크기 상한 읽기
    write_flows.py      WriteContext, read_image, save_then_write, spawn_rise_hook
    deps.py             read_db(request, fn, mode="read"|"snapshot")
    errors.py           http_errors: 서비스·업로드 예외 → 404·409·413·422
    pipeline_schemas.py 요청·응답 Pydantic 모델
  intake/
    image.py            normalize_image
    validation.py       validate_estimation
    log.py              append_intake_log
  jobs/
    runner.py           IntakeJobRunner, recover_photos
    recovery.py         recover_pending_rises
    pipeline.py         process_photo: 처리 단계 순서
    pipeline_writes.py  claim_photo, record_estimate, record_failure, finish_recommendation
  nutrition/types.py    alert_rank, is_rise
  services/
    meals.py            끼니 조회, register_baseline, register_post_photo, requeue_photo, 서비스 예외
    meal_actions.py     record_staff_zero, retry_photo, list_photos
    meal_outcome.py     apply_meal_outcome
  storage/
    pipeline.py         사진·발주·칸별 섭취·일별 섭취·판정 SQL
    queries.py          list_plan_slots
    codec.py            daily_intake_columns, alert_columns (시드 적재와 공용)
backend/tests/          api/ · services/ · jobs/ · intake/ · storage/ · test_intake_restart.py
frontend/src/api/       provisional.ts, generated/
frontend/               playwright.real.config.ts, tests/e2e-real/
```

계층은 라우터 → 서비스(열린 연결을 받는 동기 함수, 쓰기는 `WriteResult`) → 저장소(SQL)다. 모든 쓰기는 `runtime.writer.run_write`로 쓰기 실행기 스레드에서 실행하고, 커밋 직후 같은 작업이 `WriteResult.events`를 발행한다. 조회 라우트(`/meta`, 끼니 조회, 사진 목록)는 `def` + `read_db`이며 끼니 조회와 사진 목록은 `mode="snapshot"`으로 읽는다. 쓰기 라우트(업로드 2개, 재시도, 전량 기록)는 `async def`다.

### 사진 상태와 끼니 기록 상태

현재 식후 사진은 `meal_orders.post_photo_id`가 가리키는 사진이다. 재촬영으로 바뀐 이전 사진과 전량 기록으로 연결이 끊긴 사진은 현재 사진이 아니며 다시 분석하지 않는다. 기준 사진 행은 `status = done`이고 `stage`·`outcome`·`error`는 `NULL`이다. `uploaded`는 쓰지 않고 복구에서만 읽는다.

| 전이 | 일어나는 곳 | 조건 |
| --- | --- | --- |
| (없음) → `queued` / `waiting_baseline` | 식후 사진 등록 | 끼니에 기준 사진이 있으면 `queued`, 없으면 `waiting_baseline` |
| `waiting_baseline` → `queued` | 기준 사진 등록 | 그 끼니의 현재 식후 사진 |
| `done`·`not_determinable`·`failed`·`queued`·`analyzing` → `queued` | 기준 사진 교체 | 그 끼니의 현재 식후 사진 |
| `queued` → `analyzing`(`stage = intake`) | 워커 claim | 조건부 갱신으로 한 워커만 잡는다 |
| `queued` → `waiting_baseline` | 워커 claim | claim 시점에 기준 사진이 없음 |
| `analyzing` → `done` / `not_determinable` / `failed` | 처리 단계 | 동작 절 |
| `failed` → `queued` | 재시도 API | 현재 식후 사진이고 시연일 끼니 |

| 사진 상태 | `meal_orders.record_status` |
| --- | --- |
| `queued`, `waiting_baseline`, `analyzing`(`stage = intake`) | `pending` |
| `analyzing`(`stage = recommendation`), `done` | `recorded` |
| `not_determinable` | `not_determinable` |
| `failed` | `failed` |

`analyzing`에서 쓰는 `stage`는 `intake`와 `recommendation`이다. `nutrition`·`alert`는 실패 단계와 `done` 사진의 마지막 단계 표시에만 쓴다. 모든 사진 상태 변경은 `photos.updated_at`을 앱 시각으로 바꾸되 기존 값보다 크게 보정하며(`next_timestamp`), 이 값이 작업 토큰이다.

### HTTP API

모든 경로는 `/api` 아래이고 오류 본문은 `{"detail": …}`다. 404·409·413·422의 `detail`은 예외 메시지 문자열이며 화면은 상태 코드로만 구분한다. 요청 모델은 `extra="forbid"`다.

| 메서드 · 경로 | 요청 | 성공 | 오류 |
| --- | --- | --- | --- |
| `GET /meta` | — | 200 `{demo_date}` | — |
| `GET /meals/{date}/{meal}` | — | 200 `MealDetail` | 404, 422 |
| `POST /meals/{date}/{meal}/baseline` | multipart `file` | 201 `{photo_id, uploaded_at}` | 404, 409, 413, 422 |
| `POST /photos` | multipart `file`, `patient_id`, `date`, `meal` | 202 `{photo_id, meal_order_id, status}` | 404, 409, 413, 422 |
| `GET /photos` | `date`, `meal` | 200 `PhotoStatusView[]` | 404, 422 |
| `POST /photos/{id}/retry` | — | 202 `{photo_id, status}` | 404, 409 |
| `POST /meal-orders/{id}/staff-zero` | `{reason: refused \| not_eaten}` | 200 `{meal_order_id, record_status, staff_zero_reason}` | 404, 409, 422 |
| `GET /events` | — | 200 `text/event-stream` | — |

- `MealDetail`·`Slot`·`MealOrderSummary`·`BaselinePhoto`의 필드는 `docs/specs/frontend-shell-upload.md` '데이터 형식'과 같다. `MealDetail`은 칸 6개(`slot_id` 순), 현재 기준 사진, 발주 전체(`patient_id` 순)와 각 발주의 현재 식후 사진 `{photo_id, status, stage}`를 담는다.
- `PhotoStatusView`는 `{photo_id, meal_order_id, patient_id, display_name, status, stage, outcome, error, uploaded_at, updated_at}`다.
- 시각은 앱 시각 문자열이다. `patients.room`이 NULL이면 `room`은 빈 문자열이다.
- 폼 `patient_id`, 경로 `photo_id`·`meal_order_id`는 64자를 넘으면 422다. 형식은 검사하지 않으므로 형식이 맞지 않아도 없는 ID는 404다.
- `date`는 `YYYY-MM-DD` 실제 날짜, `meal`은 `breakfast`·`lunch`·`dinner`여야 하며 아니면 422다.
- `GET /events`는 `include_in_schema=False`라 OpenAPI에 없다. 화면은 이벤트 이름·타입을 손으로 둔다.

### 이벤트

`at`은 앱 시각 문자열이다. 이벤트는 "무엇이 바뀌었는지"만 알린다.

| 이벤트 | 데이터 | 발행 |
| --- | --- | --- |
| `photo.status_changed` | `{photo_id, kind, patient_id, meal_plan_id, meal_order_id, status, stage, outcome, at}`. 기준 사진은 `patient_id`·`meal_order_id`·`stage`·`outcome`이 `null` | 사진 상태·단계가 바뀐 커밋 뒤 |
| `intake.updated` | `{patient_id, meal_order_id, date, at}` | `apply_meal_outcome` 커밋 뒤 |
| `alert.changed` | `{patient_id, alert_id, level, previous_level, at}` | 판정 수준이 바뀐 커밋 뒤 |

### 설정과 저장 경로

| 설정(환경 변수) | 기본값 | 의미 |
| --- | --- | --- |
| `INTAKE_WORKERS` | 2 (1 이상) | 워커 수 = 동시 섭취 추정 호출 수 |
| `INTAKE_TIMEOUT_S` | 60 (0 초과) | 섭취 추정 한 번의 시간 제한 |
| `INTAKE_AUTO_RETRIES` | 1 (0 이상) | 섭취 추정 실패 때 자동 재시도 횟수 |
| `INTAKE_RETRY_DELAY_S` | 2.0 (0 이상) | 자동 재시도 전 대기(초). 0이면 바로 다시 부른다 |
| `INTAKE_MODEL` | `claude-sonnet-5-5` (빈 문자열 불가) | `INTAKE_ADAPTER=claude`의 모델 ID. SDK timeout은 `INTAKE_TIMEOUT_S`와 같다 |
| `UPLOAD_MAX_BYTES` | 10485760 (0 초과) | 업로드 파일 크기 상한 |
| `FAKE_INTAKE_SCENARIOS` | `{}` | `FakeEstimator`의 `meal_order_id → 시나리오`(JSON). 모르는 값은 `ConfigError` |

- `StoragePaths.intake_log`는 `<VAR_DIR>/logs/intake.jsonl`이다. 리셋은 이 로그를 지우지 않는다.
- 사진 파일은 `<VAR_DIR>/photos/<photo_id>.jpg`이고 `photos.file_path`는 `VAR_DIR` 기준 상대 경로 `photos/<photo_id>.jpg`다.
- `app.state`에는 `settings`, `intake_runner`, `normalize_slots`(정규화 동시 실행 세마포어)가 있다.

## 동작

### 공통 검사

| 검사 | 결과 |
| --- | --- |
| `date`·`meal` 형식 오류, ID 길이 초과 | 422 |
| 그 날짜·끼니의 배식 계획(`general`) 없음 | 404 |
| 쓰기 대상 끼니의 날짜가 시연일(`seed_meta.demo_date`)이 아님 | 409 |
| 발주의 `order_status`가 `ordered`가 아님 | 409 |
| 발주의 `record_status`가 `not_recorded`·`not_determinable`이 아님 | 409 |

시연일 검사는 쓰기에만 적용하고 조회는 모든 날짜를 허용한다. 식후 사진 등록은 그 끼니에 환자 발주가 없으면 409, 환자가 없으면 404다.

### 업로드 처리

1. `read_upload_bytes`가 `file` 파트를 64 KiB 단위로 읽으며 누적 크기가 `UPLOAD_MAX_BYTES`를 넘으면 413으로 멈춘다. 빈 파일은 422다.
2. `normalize_image`를 `asyncio.to_thread`로 실행한다. 동시에 정규화하는 업로드는 앱 하나에서 2개(`MAX_CONCURRENT_NORMALIZATIONS`)로 제한하며, 요청이 취소돼도 스레드는 끝날 때까지 자리를 쥔다.
   - `Image.open`(형식 `JPEG`·`PNG`·`WEBP`만) → 픽셀 수 확인 → `verify()` → 다시 열어 픽셀 읽기. HEIC·GIF·텍스트는 거부한다.
   - `Image.MAX_IMAGE_PIXELS`(Pillow 기본값)를 유지하고 `DecompressionBombWarning`도 오류로 바꿔 거부한다.
   - `ImageOps.exif_transpose`로 방향을 적용하고 RGB로 바꿔 JPEG(품질 90)로 다시 인코딩한다. 메타데이터는 남기지 않는다.
   - 방향을 적용한 뒤 긴 변이 `STORED_MAX_SIDE`(3072px)를 넘으면 비율을 유지해 LANCZOS로 줄인다. 작은 사진은 키우지 않는다. 다시 인코딩한 결과가 어댑터 파일 크기 상한(10 MiB)을 넘으면 거부한다.
   - 상한 값은 `app/intake/image_limits.py`에 모아 Claude 어댑터 전처리와 함께 쓴다. 저장 상한(긴 변 3072px, 정사각형이어도 약 940만 픽셀)이 어댑터 상한(긴 변 8192px, 2,400만 픽셀, 10 MiB) 안에 들기 때문에, 업로드를 통과한 사진은 분석 단계에서 크기 때문에 거부되지 않는다(#35).
   - 실패는 `InvalidImageError`이며 422다.
3. `new_photo_id()`를 만들어 `save_photo_bytes`로 `<photo_id>.jpg`를 먼저 쓰고, `run_write`로 서비스 검사와 행 삽입을 한 트랜잭션에서 실행한다.
4. `run_write`가 예외로 끝나면(검사 실패든 커밋 실패든 롤백됐다) `save_then_write`가 그 파일을 지운다. 없으면 무시하고 삭제 실패는 WARNING 로그다. 성공하면 지우지 않는다.

### 쓰기 흐름의 실행 경계

업로드 2개, 재시도, 전량 기록 라우트는 "쓰기 → 커밋 → 후속 작업(대기열 등록, 훅 띄우기)"을 한 코루틴으로 묶어 `runtime.tasks.run_shielded`로 실행한다. 요청이 취소돼도 그 코루틴은 앱 소유 태스크로 끝까지 돌아, 커밋된 `queued` 사진은 대기열에 들어가고 상승 판정의 훅은 띄워진다. 이미지 읽기·검증(업로드 1·2단계)은 코루틴 밖, 요청 안에서 하며 취소되면 아무것도 쓰지 않는다.

앱 종료는 이 코루틴도 취소한다. 커밋 뒤 대기열 등록 전에 취소되면 사진은 `queued`로 남아 다음 시작의 사진 복구가 처리하고, 훅을 띄우기 전에 취소되면 추천 누락 복구가 다시 부른다.

### 쓰기 서비스

**기준 사진 등록** (`register_baseline`)

1. 계획 없음 404, 시연일 아님 409.
2. 먼저 쓴 파일의 `photos` 행(`kind = baseline`, `uploader_role = dietitian`, `status = done`, `data_source = upload`)을 넣고 `meal_plans.baseline_photo_id`를 바꾼다. 이전 기준 사진 행은 남긴다.
3. 그 계획의 발주 중 현재 식후 사진이 `waiting_baseline`·`queued`·`analyzing`·`done`·`not_determinable`·`failed`인 것을 모두 `queued`로 바꾸고 `stage`·`outcome`·`error`를 비우고 `record_status = pending`으로 둔다.
4. 기준 사진의 `photo.status_changed`(`kind = baseline`)와 다시 대기열에 넣은 사진마다 `photo.status_changed`를 발행한다. 커밋 뒤 3단계 사진들을 대기열에 넣는다.

기준 사진 교체는 `daily_intakes`·`alerts`를 다시 계산하지 않는다. 다시 분석이 끝나기 전에 같은 날 다른 끼니가 기록되면 교체로 `pending`이 된 끼니는 그 계산에서 빠지고, 다시 분석이 끝나면 다시 포함된다.

**식후 사진 등록** (`register_post_photo`): 검사 뒤 `photos` 행(`kind = post`, `uploader_role = caregiver`, `data_source = upload`)을 넣는다. 상태는 기준 사진이 있으면 `queued`, 없으면 `waiting_baseline`이다. `meal_orders.post_photo_id`를 새 사진으로, `record_status = pending`으로 바꾼다. 재촬영이면 이전 사진 행은 남는다. 응답은 202이고 `queued`면 커밋 뒤 대기열에 넣는다.

**전량 기록** (`record_staff_zero`)

1. 발주 없음 404, 시연일 아님·`ordered` 아님·기록 상태 부적합 409.
2. 그 발주의 칸별 섭취를 지우고, 배식 칸(`served_g > 0`)마다 `intake_fraction_est = 0`, `status = estimated`, `quality_issues = []`, `estimate_basis = staff` 행을 넣는다.
3. `engine.meal_nutrients`로 끼니 합계를 계산해 넣고 `record_status = recorded`, `staff_zero_reason`을 저장한다.
4. 재촬영 필요 상태(`not_determinable`)에서 기록하면 `post_photo_id`를 `NULL`로 끊는다. 그 사진은 `not_determinable`로 남고 기준 사진 교체 때 다시 분석하지 않는다.
5. 같은 트랜잭션에서 `apply_meal_outcome`을 실행한다. 사진 이벤트는 만들지 않고 `intake.updated`와(수준이 바뀌면) `alert.changed`를 발행한다. 수준이 올랐으면 커밋 뒤 훅을 앱 소유 태스크로 띄우며 응답은 훅을 기다리지 않는다.

**재시도** (`retry_photo`): 사진 없음 404. 기준 사진, 현재 식후 사진이 아님, `failed`가 아님, 시연일 끼니가 아님은 409다. `queued`로 바꾸고 `stage`·`outcome`·`error`를 비우고 `record_status = pending`으로 둔다. 응답은 202이고 커밋 뒤 대기열에 넣는다.

**사진 목록** (`list_photos`): 그 계획의 현재 식후 사진만 `patient_id` 순으로 돌려준다. `date`·`meal` 쿼리는 모두 필수다.

### 끼니 기록 반영 (`apply_meal_outcome`)

끼니가 기록 상태(`recorded`·`not_determinable`·`failed`)로 바뀐 같은 트랜잭션에서 부른다.

1. 발주의 환자와 날짜 `day`(배식 계획 날짜)를 읽는다. 발주가 없으면 `LookupError`다.
2. 그날 그 환자의 발주 전체를 그 시점의 `record_status` 그대로 `engine.daily_intake`로 계산해 `daily_intakes`에 upsert한다. `pending` 끼니는 엔진 규칙대로 집계하지 않는다.
3. `daily_rows`로 만든 판정 이력(첫 발주 날짜부터 `day`까지)에 `engine.evaluate_alert(history, AlertRules(), on=day)`를 적용한다.
4. `previous_level`은 새 판정을 넣기 전 `get_latest_alert(conn, patient_id, day)`의 수준이다. 없으면 `None`이다.
5. 새 판정 행을 넣는다. 인코딩은 시드 적재와 같은 `codec` 함수를 쓴다.
   - `alert_id = "alert_<patient_id>_<day>_<seq>"`. `seq`는 그 환자의 그날 앱이 만든 판정 수 + 1을 6자리로 0을 채운 값이다.
   - `evaluated_at`은 `day`의 날짜와 앱 시계 현재 시각의 시:분:초.마이크로초를 합친 값이다. 그 환자의 판정일이 `day`인 판정(시드 판정 포함)의 최대 `evaluated_at` + 1µs 이상으로 보정하고, `day`T23:59:59.999999를 넘으면 그 값으로 고정한다. 같은 시각이면 `alert_id`의 `seq`가 순서를 정하므로 새 판정이 최신이다. 그래서 판정일은 항상 끼니 날짜(시연일)다.
6. 판정은 수준이 같아도 매번 넣는다. `alert.changed`는 수준이 바뀔 때만 발행한다.
7. `MealOutcome = {patient_id, day, alert_id, level, previous_level, rose}`를 돌려준다. `rose`는 `none < caution < warning`(`None`은 `none`) 순서로 `level`이 `previous_level`보다 높을 때 참이다(`nutrition/types.py`의 `is_rise`). 발행: `intake.updated`, (수준이 바뀌면) `alert.changed`.

### 분석 작업 실행기

**대기열과 워커** (`IntakeJobRunner`): `asyncio.Queue[str]`(사진 ID)과 `INTAKE_WORKERS`개의 워커를 둔다. `enqueue`는 이벤트 루프 스레드에서만 부르며 같은 ID가 여러 번 들어가도 claim이 한 번만 성공한다. 워커는 `runtime.tasks.spawn`으로 띄운 앱 소유 태스크이고, `process_photo`가 취소 외 예외로 끝나도 ERROR 로그를 남기고 다음 사진을 처리한다.

**작업 토큰**: 작업이 마지막으로 쓴 `photos.updated_at` 값이다. claim 뒤의 모든 쓰기는 `WHERE photo_id = ? AND status = 'analyzing' AND updated_at = <토큰>` 조건부 갱신이고 성공하면 새 토큰을 받는다. 영향 행이 0이면(기준 사진 교체로 다시 `queued`가 됨 등) 그 작업은 아무것도 쓰지 않고 끝난다.

**처리 단계** (`process_photo`)

1. **claim** (쓰기): 현재 식후 사진이고 `queued`일 때만 `analyzing`, `stage = intake`, `error = NULL`로 바꾸고 토큰과 작업 맥락(발주·환자·날짜, 사진 경로, 배식 칸 `SlotSpec`)을 돌려준다. 기준 사진이 없으면 `waiting_baseline`으로 바꾸고 끝낸다.
2. **섭취 추정**: 먼저 사진 경로를 `VAR_DIR`에 붙여 `resolve()`한 값이 `photos_dir` 안인지와 파일 존재를 확인하며, 어긋나면 파일을 열지 않고 `intake` 실패다. 배식 칸(`served_g > 0`)이 하나도 없으면 추정기를 부르지 않고 `failed`(`error = "intake: invalid input: no served slots"`)다. 그다음 `asyncio.wait_for(estimator.estimate(request), INTAKE_TIMEOUT_S)`. `EstimationError`·시간 초과면 `INTAKE_RETRY_DELAY_S`초 기다렸다가 `INTAKE_AUTO_RETRIES`회까지 다시 부른다(마지막 실패 뒤에는 기다리지 않는다). 그래도 실패하면 `failed`(`stage = intake`, `error = "intake: <사유>"`). 형식 오류(`EstimationResponseError`)는 남은 재시도를 쓰지 않고 바로 분석 로그(3단계)에 남긴 뒤 `failed`(`error = "intake: invalid response: <사유>"`)가 된다. 입력 오류(`EstimationInputError`)도 재시도 없이 `failed`(`error = "intake: invalid input: <사유>"`)이며 분석 로그에 남기지 않는다.
3. **분석 로그**: 추정기가 결과를 돌려주면 검증 전에 `<VAR_DIR>/logs/intake.jsonl`에 `{photo_id, meal_order_id, estimator, model_id, latency_ms, image_status, image_issues, slots(note 포함), raw_response, error, at}` 한 줄을 `to_thread`로 덧붙인다. 검증에 실패할 응답도 남는다. `EstimationResponseError`는 예외의 `model_id`·`latency_ms`·`raw_response`와 사유(`error`), 작업 맥락의 `meal_order_id`를 남기고 칸·사진 상태 필드는 `null`이다. 결과를 돌려받은 줄의 `error`는 `null`이다. 응답이 없는 외부 실패·시간 초과는 남기지 않는다. 로그 쓰기가 실패해도 WARNING 로그만 남기고 진행한다.
4. **결과 검증** (`validate_estimation`): 위반이면 `failed`(`stage = intake`, `error = "intake: invalid response: <사유>"`).
   - 결과가 `EstimationResult`이고 `meal_order_id`가 요청과 같다.
   - `estimate_basis`가 `vlm:<estimator.name>`과 같다.
   - `image_status`가 `SlotStatus`, `image_issues`의 값이 모두 `QualityIssue`다.
   - `image_status = not_determinable`이면 칸 목록을 검사하지도 저장하지도 않는다.
   - `image_status = estimated`이면 요청한 칸이 빠짐없이 한 번씩 있고 다른 칸은 없다. 칸의 `status`·`quality_issues` 타입을 검사한다. `estimated` 칸의 비율은 `bool`이 아닌 수이고 0~1이며 0.1 단위(`abs(x * 10 - round(x * 10)) <= 1e-9`)이고 저장은 `round(x, 1)`이다. `not_determinable` 칸의 비율은 `None`이다.
5. **기록 반영** (쓰기, 토큰 조건):
   - 사진 전체 판단 불가: 칸별 섭취를 지우고 끼니 합계를 `NULL`·`incomplete = 0`으로 두고 사진 `not_determinable`(`stage = intake`), 기록 `not_determinable`로 바꾼 뒤 `apply_meal_outcome`.
   - 판단 가능: 칸별 섭취를 지우고 결과로 다시 넣고(`estimate_basis`는 결과 값) `engine.meal_nutrients`로 끼니 합계를 넣고 기록 `recorded`, `apply_meal_outcome`. 수준이 오르지 않았으면 사진 `done`(`stage = alert`, `outcome`은 수준이 바뀌었으면 `alert_changed`, 아니면 `no_change`). 올랐으면 사진은 `analyzing`, `stage = recommendation`.
   - 이 트랜잭션 안의 단계 오류는 `nutrition`(칸별 섭취 저장·끼니 합계) 또는 `alert`(일별 섭취·판정) 이름을 붙이고, 예외면 롤백해 실패 처리로 간다.
6. **추천** (수준이 오른 판단 가능 사진): `on_alert_evaluated(patient_id, previous_level, alert_id, deps=recommendation_deps)`를 기다린다. 결과(카드·건너뜀·`failed` 카드)와 무관하게, 그리고 훅이 다른 예외를 내도(ERROR 로그) 사진을 `done`(`stage = recommendation`, `outcome = warning_raised`)으로 바꾼다. 추천 생성 실패는 사진을 `failed`로 만들지 않는다.

**경고 상승 훅 호출 위치**: `apply_meal_outcome`이 `rose`를 돌려준 모든 커밋 뒤에 훅을 부른다. 판단 가능 사진은 6단계에서 기다리고, 판단 불가·실패·전량 기록은 `runtime.tasks.spawn`으로 띄우고 기다리지 않는다. 훅을 부르기 전이나 생성 중에 수준이 내려간 판정이 저장돼도 취소하지 않는다.

**실패 처리**: 사진 `failed`, `stage`는 실패한 단계, `error`는 `"<stage>: <사유>"`(최대 300자), 기록 `failed`를 토큰 조건으로 쓰고 같은 트랜잭션에서 `apply_meal_outcome`을 실행한다. `apply_meal_outcome`이 예외면 그것 없이 상태만 다시 쓰고 WARNING 로그를 남긴다. 그날 `daily_intakes`·`alerts`는 마지막 성공 시점 값으로 남고, 같은 환자·날짜의 기록 반영이 다음에 한 번이라도 성공하면(같은 날 다른 끼니의 기록, 재시도, 전량 기록) 누락분이 함께 반영된다.

**예상 밖 예외**: claim 뒤 이름 붙은 실패 말고 다른 예외가 나도 `process_photo`가 그 시점 단계 이름으로 실패 처리한다. `error`는 `"<stage>: <예외 이름>: <메시지>"`이고 사진 경로·파일 문제는 `intake` 단계다. 6단계의 훅 예외는 실패가 아니라 `done`으로 끝낸다. 실패 처리 쓰기까지 실패하면 ERROR 로그를 남기고 사진은 `analyzing`으로 남아 다음 시작의 사진 복구가 처리한다. `CancelledError`는 잡지 않는다.

### 재기동 복구

lifespan이 시계 고정 뒤 요청을 받기 전에 다음 순서로 실행한다: `IntakeJobRunner.recover()` → `recover_pending_rises()` → `runner.start()`. 복구는 이벤트를 발행하지 않는다.

**사진 복구** (`recover_photos`, 한 트랜잭션): 현재 식후 사진만 대상이다.
- `analyzing`이고 `stage = recommendation`: 기록 반영이 이미 커밋됐으므로 다시 분석하지 않고 `done`(`stage = recommendation`, `outcome = warning_raised`)으로 바꾼다. 칸별 섭취·끼니 합계·`record_status`·일별 섭취·판정은 그대로 둔다.
- `uploaded`·`queued`·`analyzing`(`stage`가 `intake` 또는 `NULL`): 기준 사진이 있으면 `queued`, 없으면 `waiting_baseline`으로 바꾸고 `stage`·`outcome`·`error`를 비우고 `record_status = pending`.
- `queued`가 된 사진을 `uploaded_at` 순으로 대기열에 넣는다.

**추천 누락 복구** (`recover_pending_rises`): 판정 커밋과 훅 호출 사이에 서버가 꺼지거나 훅이 예외로 끝나면 다음 판정의 `previous_level`이 이미 올라간 수준이라 훅이 다시 불리지 않는다. 판정·추천 행으로 이 상태를 찾아 다시 부른다. 판정 순서는 `(evaluated_at, alert_id)` 오름차순이고, 복구 대상은 앱이 끼니 기록 반영으로 저장한 판정(`alert_id`가 `alert_<patient_id>_<YYYY-MM-DD>_<6자리>` 형식)이고, 시드 판정은 제외한다.

1. 환자마다 시연일 이하 판정을 순서대로 읽어 가장 최근의 앱이 만든 상승 판정 `R`과 그 바로 앞 판정 `P`를 찾는다. `R`이 없으면 끝이다. 시드 판정의 상승은 대상이 아니다.
2. `recommendations`에 상태와 무관하게 `alert_id`가 `R` 또는 `R`보다 뒤인 그 환자의 판정을 가리키는 행이 있으면(`has_card_since_alert`) 처리된 것이다.
3. 처리되지 않았으면 `on_alert_evaluated(patient_id, P.level(없으면 None), R.alert_id, deps=…)`를 앱 소유 태스크로 띄운다. `R` 뒤에 수준이 내려간 판정이 있어도 다시 부른다.

훅 태스크가 다시 실패하면 다음 앱 시작 때 같은 규칙으로 다시 시도한다. 실행 중 자동 재시도는 없다.

### SSE (`GET /api/events`)

- `sse-starlette`의 `EventSourceResponse`를 쓴다. 연결이 열려 있어도 서버 종료 신호에 스트림이 끝난다.
- 연결마다 `async with bus.subscribe()`로 구독하고 이벤트마다 `{"event": name, "data": JSON 문자열(ensure_ascii=False)}`을 보낸다. `id`는 보내지 않는다(재전송 없음).
- 15초마다 주석 `: ping`을 보낸다.
- `SubscriptionOverflowError`를 받으면 스트림을 끝낸다. 브라우저 `EventSource`가 다시 연결하고 화면이 `open`마다 다시 읽는다.
- 클라이언트가 끊으면 생성기가 취소되고 구독이 풀린다.

### 화면 연결

`frontend/src/api/provisional.ts`의 다섯 함수(`getMeta`, `getMeal`, `uploadBaseline`, `uploadPostPhoto`, `recordStaffZero`)는 `apiClient` 호출로 구현되고 타입은 `pnpm gen:api`가 만든 생성 타입의 별칭이다. `EVENTS_PATH`·`PHOTO_STATUS_CHANGED_EVENT` 상수와 `PhotoStatusChangedEvent` 타입은 SSE가 OpenAPI에 없으므로 손으로 둔다. MSW 모의(`src/mocks/`)와 기존 Vitest·E2E는 그대로 동작한다.

실제 백엔드 E2E(`pnpm e2e:real`)는 `playwright.real.config.ts`가 임시 `VAR_DIR`·고정 `DEMO_DATE`·`FAKE_INTAKE_DELAY_S=0.5`로 백엔드를, 프록시 모드로 Vite 개발 서버를 띄운다. `tests/e2e-real/`의 한 흐름이 화면 ①에서 기준 사진을, 화면 ②에서 식후 사진을 올려 배지가 "처리 중"을 거쳐 "완료"가 되는지 확인한다.

## 제약사항

- 쓰기는 시연일(`seed_meta.demo_date`) 끼니만 받는다. 과거 날짜 기록·수정과 이후 날짜 판정 재계산은 하지 않는다.
- 완료된 끼니를 고치거나 기록을 취소하는 API는 없다. 식후 사진·전량 기록은 기록 상태가 `not_recorded`·`not_determinable`일 때만 받고, `failed`는 재시도 API로만 다시 분석한다.
- 업로드 본문 전체는 python-multipart가 큰 파트를 디스크에 임시 저장하므로 상한을 넘는 요청도 수신은 끝난 뒤 413이 난다. 수신 전 차단(역방향 프록시 설정 등)은 하지 않는다.
- HEIC는 422로 거부한다(변환 없음). 허용 형식은 JPEG·PNG·WEBP다.
- 파일 쓰기와 커밋 사이에 프로세스가 강제 종료되면 행 없는 고아 파일이 남는다. 동작에 영향이 없고 다음 리셋(`clear_photos`)이 지우며, 시작 때 고아 정리는 하지 않는다.
- 분석 로그(`intake.jsonl`)는 리셋이 지우지 않는다. `image_issues`는 로그에만 남고 사진 단위 품질 열은 없다.
- 판단 가능 사진의 추천 생성 동안 워커 하나가 묶인다(제안 기본 워커 2개).
- 끼니 기록마다 판정 행이 하나씩 쌓여 시연일 판정이 여러 개가 된다. 같은 수준이어도 근거 수치가 바뀌므로 매번 넣는다.
- 기준 사진 교체 직후에는 저장된 그날 일별 섭취가 이전 값으로 남고, 다시 분석이 끝나기 전에 같은 날 다른 끼니가 기록되면 교체된 끼니가 빠진 값으로 바뀐다.
- 훅이 실행 중 예외로 끝나면(생성 실패는 `failed` 카드라 해당 없음) 다음 앱 시작 때만 다시 시도한다. 실패 상태 쓰기까지 실패한 사진도 다음 시작 때만 다시 분석된다.
- 추천 누락 복구는 가장 최근 앱이 만든 상승 하나만 본다. 상승 뒤 수준이 내려가도 카드를 만든다(실행 중 경로와 같은 규칙).
- 판정 시각은 `day` 안으로 고정되므로 앱 시계가 자정을 넘겨도 시연일 판정이 최신 판정에서 빠지지 않는다.
- 접근 제어와 실제 VLM·영양 엔진·에이전트 연결은 이 문서 범위 밖이다. 이 문서의 기본값(워커 수, 크기 상한, 자동 재시도 횟수)은 팀 제안안이다.
