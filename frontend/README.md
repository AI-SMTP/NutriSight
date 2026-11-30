# NutriSight 프론트엔드

화면 ①(기준 식전 사진 업로드)·②(식후 사진 업로드)와 역할 선택, 촬영 확인(`/camera-check`), PC 화면 ③(의사, `/doctor`)·④(처리 상태, `/status`)를 담은 Vite + React + TypeScript(strict) 앱이다. 실제 업로드 API와 SSE는 T3이 만든다. 그 전까지는 임시 계약(`src/api/provisional.ts`)과 MSW 모의로 동작한다. 모든 설계는 팀 제안안이다.

- 참조 문서: `docs/specs/frontend-shell-upload.md`

## 1. 실행 환경과 명령

- Node 24(`.nvmrc`, `engines.node >=24`), pnpm 12.15.0(`package.json`의 `packageManager`).
- 설치: `cd frontend && pnpm install --frozen-lockfile`
- E2E용 브라우저 설치(네트워크 필요, 한 번만): `pnpm exec playwright install chromium`

### 실행 모드

| 명령            | 동작                                                                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`      | Vite 개발 서버. `/api`를 `http://127.0.0.1:8000`(`VITE_API_TARGET`로 변경)으로 프록시한다. 실제 백엔드가 필요하다                                                                       |
| `pnpm dev:mock` | `VITE_API_MOCK=1`. MSW 워커가 임시 계약을 모의한다. 백엔드 없이 동작한다                                                                                                                |
| `pnpm build`    | `tsc -b && vite build`. `frontend/dist`에 빌드한다. `VITE_API_MOCK`이 없으면 MSW 코드는 번들에 들어가지 않는다                                                                          |
| `pnpm gen:api`  | 백엔드 OpenAPI를 `src/api/generated/openapi.json`으로 내보내고(`uv run --frozen --directory ../backend python -m scripts.export_openapi`) `openapi-typescript`로 `schema.d.ts`를 만든다 |
| `pnpm test`     | Vitest(jsdom, MSW node 서버) 한 번 실행. 커버리지는 `pnpm test --coverage`                                                                                                              |
| `pnpm e2e`      | Playwright. `pnpm dev:mock`을 웹 서버로 띄운다                                                                                                                                          |

### 화면 ③④와 개발 전역

- `pnpm dev:mock`으로 백엔드 없이 화면 ③(`/doctor`, `/doctor/:patientId`)과 ④(`/status`)를 쓴다. 역할 선택(`/`)에서 "의사"·"처리 상태"를 고른다. 두 화면은 PC 너비 레이아웃이다. `pnpm dev`(프록시 모드)에서는 실제 백엔드가 필요하다.
- 개발 전역 `window.__nutrisightMock`은 MSW 모드에서 워커 시작에 성공한 뒤에만 생긴다. `reset()`·`finishAll()`에 더해 다음 둘이 있다.
  - `failNext(patientId)`: 그 환자의 다음 섭취 추정을 한 번 실패시킨다. 화면 ④의 실패 사진과 "재시도"를 시연한다. 모르는 환자 ID면 던지고 `reset()`이 비운다.
  - `editCardExternally(patientId)`: 그 환자의 `active` 추천 카드를 다른 곳에서 고친 것처럼 바꾸고 `recommendation.updated`를 발행한다. 카드를 편집 중인 화면 ③에서 stale 충돌을 시연한다. 카드가 없으면 아무것도 하지 않는다.
- 화면 ③의 대화 패널도 `pnpm dev:mock`에서 백엔드 없이 동작한다. 모의 답변은 앞에 "[모의 응답]"이 붙고 질문 문구로 세 분기를 고른다: "수정"·"추가"가 들면 섭취 요약 조회 → 추천 카드 수정(카드에 항목을 더하고 `card_updated`), "근거"·"가이드라인"이 들면 가이드라인 검색, 그 밖에는 섭취 요약 조회.
- 같은 전역의 `chat`에 대화 시연용 표시가 있다. 다음 대화 턴을 시작할 때 소비하고 `reset()`이 지운다.
  - `chat.failNextTurn(code)`: 다음 턴을 첫 토큰 뒤 `error` 이벤트로 끝낸다. 백엔드에 없는 코드면 던진다.
  - `chat.dropNextStream()`: 다음 턴의 스트림을 첫 토큰 뒤 끊고, 약 1.5초 뒤 답변 전체를 기록한다. 화면의 끊김 복구를 시연한다. `chat.dropNextStream({ hold: true })`이면 `chat.releaseDroppedTurn()`을 부를 때까지 기록을 미룬다.
- `VITE_MOCK_CHAT_TOKEN_MS`: 모의 대화 이벤트 사이 간격(ms). 기본 20ms이고 Vitest는 0ms다. 예: `VITE_MOCK_CHAT_TOKEN_MS=100 pnpm dev:mock`.
- `pnpm e2e:real`은 `playwright.real.config.ts`로 실제 백엔드(포트 8791, Fake 구현)와 프록시 모드 Vite(포트 5181)를 띄워 `tests/e2e-real/`을 한 워커로 차례로 실행한다. 백엔드는 `uv run --frozen --directory ../backend uvicorn`으로 뜨므로 `uv`가 필요하다. 저장소의 `var/` 대신 OS 임시 디렉토리의 `VAR_DIR`을 쓰고, 이미 쓰이는 포트의 서버를 재사용하지 않는다.

### 검사 명령

| 명령                | 동작                                  |
| ------------------- | ------------------------------------- |
| `pnpm typecheck`    | `tsc -b --noEmit`                     |
| `pnpm lint`         | `eslint .`                            |
| `pnpm format`       | `prettier --write .`                  |
| `pnpm format:check` | `prettier --check .`                  |
| `pnpm preview`      | 빌드 결과를 Vite 미리보기 서버로 연다 |

- `pnpm test:scripts`는 `node --test scripts/*.test.mjs`다. 번들 검사 스크립트의 테스트이며 지금은 `scripts/check-chunk-graph.test.mjs` 하나이므로 `node --test scripts/check-chunk-graph.test.mjs`로 그 파일만 돌릴 수도 있다.
- E2E 파일: 모의 `tests/e2e/`(`baseline.spec.ts`, `postMeal.spec.ts`, `doctorFlow.spec.ts`, `doctorChat.spec.ts`)는 `pnpm e2e`, 실제 백엔드 `tests/e2e-real/`(`photoUpload.spec.ts`, `doctorFlow.spec.ts`, `doctorChat.spec.ts`)는 `pnpm e2e:real`로 돈다. 화면 ③의 `doctorFlow.spec.ts`·`doctorChat.spec.ts`는 PC 화면이라 `test.use`로 뷰포트를 1280×800으로 바꾼다. 실제 백엔드 `doctorChat.spec.ts`는 같은 DB를 쓰는 다른 파일과 겹치지 않도록 `NS05`만 쓴다.
- `pnpm test -t "<이름>"`의 `-t`는 정규식이다. 테스트 이름에 괄호가 있으면(예: "(가)", "성공(SSE 없이)") `\(`로 이스케이프해야 한다. 예: `pnpm test -t "성공\(SSE 없이\)"`.

### 번들 검사

기본 빌드에 MSW와 `src/mocks/`가 없고 모의 빌드에는 있음을 확인하고, 화면 ③④ 코드가 첫 화면 청크에 들어가지 않았음을 확인한다. 아래 순서로 실행한다.

1. `pnpm check:bundle` — 기본 빌드를 `frontend/dist`에 만들고 `.build-report/modules.default.json`을 검사한 뒤, `.build-report/graph.default.json`으로 청크 그래프를 검사한다.
2. `pnpm check:bundle:mock` — `dist`의 해시를 기록하고, 모의 빌드를 `frontend/.build-report/dist-mock/`에 만들어 검사한 뒤, `dist`가 바뀌지 않았는지 비교한다.

`check:bundle:mock`은 1번이 만든 `dist`와 `.build-report/`를 전제로 하므로 1번 뒤에 실행한다. `.build-report/`는 git이 무시한다.

`vite.config.ts`의 `bundleModuleReport` 플러그인이 빌드마다 `.build-report/`에 두 보고서를 쓴다. `<mode>`는 기본 빌드면 `default`, `VITE_API_MOCK`이 있으면 `mock`이다.

- `modules.<mode>.json`: 청크별 모듈 ID. `scripts/check-bundle.mjs`가 읽는다.
- `graph.<mode>.json`: 청크별 `isEntry`·`imports`·`dynamicImports`·`modules`. `scripts/check-chunk-graph.mjs`가 읽는다.

`check-chunk-graph.mjs`는 엔트리 청크에서 `imports`만 따라 닿는 청크(정적 폐포)를 기준으로 다음을 확인한다. `pnpm check:bundle`이 `graph.default.json`에 두 검사를 모두 건다. `check:bundle:mock`은 `graph.mock.json`을 쓰지만 이 검사는 하지 않는다.

- `--lazy src/features/doctor/DoctorPage.tsx --lazy src/features/status/StatusPage.tsx --lazy src/features/chat/ChatPanel.tsx`: 화면 ③④ 모듈과 대화 패널이 정적 폐포에는 없고 동적 `import()`로 닿는 청크에만 있어야 한다. ①②를 여는 휴대전화가 ③④ 코드를 내려받지 않는다.
- `--forbid-eager /node_modules/recharts/ --forbid-eager /node_modules/eventsource-parser/`: 정적 폐포의 어느 모듈 ID에도 `recharts`·`eventsource-parser`가 없어야 한다. 차트 라이브러리와 대화 스트림 파서는 화면 ③ 청크에서만 불러온다.

### 청크 크기 (2026-11-30 측정)

`vite build` 출력 기준이다. 이후 변경으로 크기가 바뀌었을 수 있으므로 현재 값은 `pnpm build` 출력으로 다시 확인한다.

| 청크                | 크기      | gzip      | 비고                                                                   |
| ------------------- | --------- | --------- | ---------------------------------------------------------------------- |
| `DoctorPage-*.js`   | 494.78 kB | 142.70 kB | recharts·대화 패널·eventsource-parser 포함                             |
| `DoctorPage-*.css`  | 5.64 kB   | 1.51 kB   | 대화 패널 스타일 포함                                                  |
| `StatusPage-*.js`   | 6.31 kB   | 2.69 kB   |                                                                        |
| `StatusPage-*.css`  | 1.68 kB   | 0.62 kB   |                                                                        |
| `eventRouting-*.js` | 2.89 kB   | 1.19 kB   | 화면 ③④ 공용 청크. 이전 측정의 `useResource-*.js`가 이름만 바뀐 것이다 |
| `index-*.js`        | 302.46 kB | 97.24 kB  | recharts·eventsource-parser 없음                                       |

### E2E 설정

`playwright.config.ts` 기준이다.

- 웹 서버: `VITE_MOCK_STEPS=manual pnpm dev:mock --port 5180 --strictPort`. 포트 5180, 기존 서버를 재사용하지 않는다.
- `VITE_MOCK_STEPS=manual`이면 모의 처리가 첫 `analyzing`에서 멈춘다. 테스트가 `window.__nutrisightMock.finishAll()`로 남은 단계를 끝낸다. 각 테스트는 `window.__nutrisightMock.reset()`으로 시작한다. 이 전역은 MSW 모드에서만 생긴다.
- 뷰포트 390×844, Chromium 프로젝트 하나. 화면 ③④를 다루는 `tests/e2e/doctorFlow.spec.ts`는 `test.use`로 1280×800을 쓴다.
- 모의 상태는 페이지 메모리에 있어 문서를 다시 불러오면 초기화된다. 그래서 `doctorFlow.spec.ts`의 각 테스트는 처음 한 번만 `reset()`하고, 이후 화면 이동은 링크로 한다. 실제 백엔드용 `tests/e2e-real/doctorFlow.spec.ts`는 같은 DB를 쓰는 `photoUpload.spec.ts`와 겹치지 않도록 사진 업로드를 시연일 저녁과 `NS02`로 한정한다.

### 백엔드가 빌드 결과를 제공하는 방법

`pnpm build`가 만든 `frontend/dist`를 FastAPI가 `/`에서 제공한다.

- `backend/app/config.py`: `Settings.frontend_dist`(환경 변수 `FRONTEND_DIST`)의 기본값이 `<저장소 루트>/frontend/dist`이다. 상대 경로는 저장소 루트 기준으로 해석한다.
- `backend/app/main.py`: `create_app()`이 `/api` 라우트를 모두 등록한 뒤, `frontend_dist/index.html`이 있을 때만 정적 파일을 등록한다. 없으면 정적 제공 없이 시작한다(INFO 로그).
- SPA 대체 응답(`index.html`)은 라우팅 결과가 404이고, 경로가 `/api`로 시작하지 않으며, GET·HEAD 요청이고, `Accept`에 `text/html`이 있을 때만 준다. API의 JSON 404와 405는 그대로 둔다.

## 2. 임시 API 계약과 T3 인계

정본은 참조 문서 '임시 API 계약'이다. 아래는 요약이고, 어긋나면 참조 문서를 따른다. 필드 이름과 상태 값은 `docs/data-model.md`를 따른다. 굵게 쓴 항목은 이 토픽이 제안하는 확장이다.

| 메서드 · 경로                            | 요청                                           | 응답                                                                             | 오류                  |
| ---------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------- | --------------------- |
| **`GET /api/meta`**                      | —                                              | `{demo_date}`                                                                    | —                     |
| `GET /api/meals/{date}/{meal}`           | `meal`: `breakfast`·`lunch`·`dinner`           | `{meal_plan_id, date, meal, slots[6], baseline_photo \| null, `**`orders[]`**`}` | 404                   |
| `POST /api/meals/{date}/{meal}/baseline` | multipart `file`                               | 201 `{photo_id, uploaded_at}`                                                    | 404 · 413 · 422       |
| `POST /api/photos`                       | multipart `file`, `patient_id`, `date`, `meal` | 202 `{photo_id, meal_order_id, status}`                                          | 404 · 409 · 413 · 422 |
| `POST /api/meal-orders/{id}/staff-zero`  | JSON `{reason: "refused" \| "not_eaten"}`      | 200 `{meal_order_id, record_status, staff_zero_reason}`                          | 404 · 409             |
| `GET /api/events`                        | —                                              | SSE. 화면 ①②는 `photo.status_changed`만 쓴다                                     | —                     |

- `orders[]`의 각 항목(`MealOrderSummary`)은 `{meal_order_id, patient_id, display_name, room, order_status, record_status, staff_zero_reason, post_photo: {photo_id, status, stage} | null}`이다. 화면 ②는 환자 목록과 업로드 현황을 이 배열 하나로 그린다.
- 화면은 오류 본문의 `detail`이 아니라 상태 코드로 안내 문구를 고른다.
- `photo.status_changed`의 `kind`(`post`·`baseline`)와 기준 사진 이벤트(환자·발주 `null`)는 제안 확장이다. 화면은 `meal_plan_id`만 보고 그 끼니를 다시 읽으므로 `kind`가 없어도 동작한다.

### `provisional.ts`를 T3 API로 교체하는 절차

`src/api/provisional.ts` 머리 주석의 절차를 따른다.

1. T3 라우터가 생기면 `pnpm gen:api`로 `src/api/generated/schema.d.ts`를 다시 만든다.
2. `provisional.ts`의 함수 본문을 `src/api/client.ts`의 `apiClient`(openapi-fetch) 호출로 바꾼다. 함수 이름·인자·반환 타입과 `ApiError` 분류는 그대로 둔다.
3. `provisional.ts`의 타입을 생성 타입의 별칭으로 교체한다.

화면 코드는 바꾸지 않는 것을 목표로 한다. 화면과 훅은 `fetch`를 직접 부르지 않고 이 파일의 함수만 부른다.

### T3 인계 목록

1. 임시 계약 표(특히 확장 두 가지)를 그대로 받을지, 다르게 정할지.
2. 업로드 크기 상한과 413 처리.
3. 실제 API 연결 뒤 `provisional.ts` 교체와 E2E를 실제 백엔드로 돌리는 일, 실기기 업로드 확인.
4. 업로드·전량 기록 임시 규칙(배지가 "미기록"·"재촬영 필요"인 환자만 가능)을 서버도 지킬지. 처리 중·완료 끼니에 요청이 오면 409로 거절할지. 지금은 화면에서 막는다.
5. ②의 SSE 필터를 끼니(`meal_plan_id`) 단위로 바꾼 점을 `docs/system-architecture.md` 8-1절에 반영하는 문서 수정.
6. 이벤트 데이터 확장(`kind` 필드, 기준 사진 이벤트의 환자·발주 `null`)을 실제 SSE에서도 쓸지. 쓰지 않더라도 기준 사진 저장 직후 그 끼니의 `meal_plan_id`가 담긴 `photo.status_changed`는 보내야 화면 ②의 안내가 갱신된다.
7. 기기 간 갱신(한 기기의 업로드·기준 사진 등록이 다른 기기의 화면 ②에 반영되는지)의 실연동 확인. MSW 모의는 탭 하나 안에서만 상태를 공유한다.
8. 실기기 확인에서 원본(디코딩 실패, 예: HEIC)이 그대로 업로드될 수 있는 경우, 서버가 그 형식을 받아 변환할지(pillow-heif 등) 422로 거절할지. iPhone HEIC가 원본 반환이면 아래 결과 표의 기기·OS·브라우저와 함께 여기에 적는다: 해당 없음(iPhone · iOS Chrome에서 HEIC가 JPEG로 변환됨)
9. 기준 사진 교체 때 분석 중이던 식후 사진을 끝난 뒤 새 기준으로 다시 분석하는 규칙(재분석 예약)을 실제 작업 실행기에서도 같게 할지. 화면 ①의 교체 안내 문구는 이 규칙을 전제로 한다.
10. 재촬영 필요 상태에서 전량 기록할 때 기존 식후 사진의 연결을 끊고 재분석 대상에서 빼는 규칙을 서버에서도 지킬지.

## 3. 실기기 확인

실기기에서 확인하는 범위는 업로드 전 단계(촬영·앨범·미리보기·변환)다. 휴대폰이 PC 주소(HTTP)로 접속하면 보안 컨텍스트가 아니어서 MSW 서비스 워커가 등록되지 않는다. 앱은 "모의 API를 쓸 수 없습니다(보안 컨텍스트 아님)" 배너와 "촬영 확인" 링크를 띄우고, 확인은 API를 쓰지 않는 `/camera-check`에서 한다. 실기기 업로드는 T3 연결 뒤 실제 API로 확인한다.

### 접속 확인 단계

1. PC에서 `cd frontend && pnpm dev:mock --host`를 실행하고, Vite가 출력한 `Network:` LAN 주소(`http://<PC의 LAN IP>:<포트>`)를 확인한다.
2. 같은 와이파이에 연결한 휴대폰 브라우저에서 그 LAN 주소를 연다.
3. 화면 상단에 워커 실패 배너 "모의 API를 쓸 수 없습니다(보안 컨텍스트 아님)"와 "촬영 확인" 링크가 보이는지 확인한다.
4. "촬영 확인" 링크를 눌러 `/camera-check`에 들어간다.

주의: `pnpm dev:mock -- --host`는 `--host`가 Vite에 옵션으로 전달되지 않는다. 항상 `pnpm dev:mock --host`를 쓴다.

### 기기별 확인 항목

- (a) "촬영하기"가 카메라(후면 우선)를 열고, "앨범에서 선택"이 사진 보관함을 연다.
- (b) 그 기기 카메라로 바로 찍은 세로 사진 하나 이상: 미리보기가 바로 서고(세로 방향), "변환됨 · JPEG · 원본 W×H → 변환 W×H · 용량"이 보이며 변환 크기의 긴 변이 2048 이하이고 세로(높이 > 너비)로 표시된다.
- (c) 디코딩되지 않는 입력을 만났을 때: "이 사진은 변환하지 못해 원본 그대로 보냅니다"와 원본 형식·용량이 보이고 화면이 멈추지 않는다(다른 사진을 다시 고를 수 있음). 이런 입력이 생기지 않았으면 "발생 안 함"으로 적는다.
- iPhone HEIC: 앨범의 HEIC 사진 하나로 (b)(변환됨)·(c)(원본 반환) 중 어느 쪽인지 기록한다. (c)이면 T3 인계 목록 8번에 적는다.

합격 기준: 접속 확인 단계 1~4, (a), (b)가 통과해야 "합격"이다. (c)는 발생한 경우에만 통과 여부를 적는다.

### 결과 표

| 기기    | OS               | 브라우저    | 입력 형식                   | 접속   | (a)    | (b)    | (c)        | HEIC 결과 | 합격 여부 | 비고                                                          |
| ------- | ---------------- | ----------- | --------------------------- | ------ | ------ | ------ | ---------- | --------- | --------- | ------------------------------------------------------------- |
| iPhone  | iOS(버전 미기록) | Chrome(iOS) | 카메라 촬영 사진, 앨범 HEIC | 통과   | 통과   | 통과   | 발생 안 함 | 변환됨    | 합격      | 배너 "모의 API를 쓸 수 없습니다" 확인 뒤 "촬영 확인"에서 확인 |
| Android | 미수행           | 미수행      | 미수행                      | 미수행 | 미수행 | 미수행 | 미수행     | 해당 없음 | 미수행    | 확인할 기기가 없어 이번 확인에서 제외                         |

접속 칸에는 배너·링크·`/camera-check` 진입 결과를 적는다.

실기기 확인과 별도로, PC 브라우저의 `pnpm dev:mock`에서 화면 ①②의 페이지 로딩, 사진 업로드, 업로드 뒤 상태 표시가 바뀌는 것을 확인했다.

## 4. 구현 중 정한 사항(제안)과 팀 확인 목록

모두 제안이며 팀 확정 전이다. 구현 중에 정한 사항과 판단이 필요한 점을 모았다. 정리된 설계는 참조 문서에 있다.

### 화면 문구와 해석

| 화면 | 제안                                                                                                                                                                                                          | 비고                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ①    | 업로드 404 "대상을 찾을 수 없습니다. 목록을 새로 고칩니다", 413 "사진이 너무 큽니다", 422 "사진을 확인할 수 없습니다. 다른 사진을 골라 주세요", 네트워크 오류 "서버에 연결할 수 없습니다. 다시 시도해 주세요" | 422·네트워크 문구는 구현 중 추가한 제안                                           |
| ①    | 409·500 "기준 사진을 올리지 못했습니다. 다시 시도해 주세요"                                                                                                                                                   |                                                                                   |
| ①    | 다시 올리기 시트 제목 "기준 사진을 다시 올릴까요?", 버튼 "다시 올리기"                                                                                                                                        | 본문은 설계 단계에서 정한 문구                                                    |
| ①    | 등록 상태 "기준 사진 등록됨 (HH:MM, 기기 로컬 시각)", 로딩 "불러오는 중…"                                                                                                                                     |                                                                                   |
| ①    | 촬영 안내 두 줄                                                                                                                                                                                               | "식판 바로 위에서 수직으로 찍어 주세요", "수저나 손이 칸을 가리지 않게 해 주세요" |
| ①    | 미배식 칸은 "미배식"만 표시                                                                                                                                                                                   |                                                                                   |
| ②    | 성공 "<display_name> 식후 사진을 올렸습니다", 실패 "식후 사진을 올리지 못했습니다. 다시 시도해 주세요"                                                                                                        |                                                                                   |
| ②    | 목록 머리글 "업로드 현황", 업로드 영역 "식후 사진 업로드", 환자 미선택 "환자를 고르세요"                                                                                                                      |                                                                                   |
| ②    | 환자 목록과 업로드 현황을 한 목록으로 표시                                                                                                                                                                    | 발주 요약 "배열 하나로" 그리는 설계를 따름. 목록과 현황의 통합 여부는 팀 확인     |
| ②    | 배지 색: 금식·취소 회색, 완료 primary, 재촬영 danger, 나머지 accent                                                                                                                                           | 미기록 구분은 팀 확인                                                             |
| ②    | 처리 중·완료 발주는 사진 입력까지 막음(①은 업로드 버튼만 막음)                                                                                                                                                |                                                                                   |
| ②    | 시트 제목 "사진 없이 기록할까요?", 확인 "기록하기"                                                                                                                                                            |                                                                                   |
| ②    | 전량 기록 성공 "<환자> <끼니>을 전량 거부로 기록했습니다"(전량 미섭취도 같은 형식), 실패 "전량 기록을 하지 못했습니다. 다시 시도해 주세요"                                                                    | 413·422는 500과 같은 실패 문구                                                    |
| ②    | 현황 머리글 "완료 x / (ordered 수) · 금식 n". 취소는 분모에서 빼고 따로 적지 않음                                                                                                                             | " · 취소 m"을 붙일지는 팀 확인                                                    |

### 화면 ③④ 구현 중 정한 사항

화면 ③(의사)·④(처리 상태)를 구현하며 정한 사항이다. 근거 파일은 `frontend/` 기준 경로다.

| 항목                      | 제안                                                                                                                                                             | 근거 파일                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 처방 유형 이름            | 처방 유형 7종의 한국어 이름(식사 강화, 경구영양보충, 식형태 조정, 간식 추가, 영양사 의뢰, 모니터링·재평가, 기타)                                                 | `src/features/doctor/labels.ts`                                                          |
| 모의 경고 시나리오        | NS03은 `warning`(오름), NS10은 `caution`(내림), 나머지는 수준 유지. 사진 기록의 섭취량은 배식 계획의 60%, 전량 기록은 0                                          | `src/mocks/fixtures.ts`, `src/mocks/pipeline.ts`                                         |
| 초기 판정 분포            | NS03 `caution`, NS10 `warning`, NS01 판정 없음, 나머지 `none`                                                                                                    | `src/mocks/clinicalFixtures.ts`                                                          |
| 시연일 추이 계산          | 시연일 행은 저장하지 않고 발주와 끼니 기록에서 계산한다. 이전 13일은 환자별 고정 수준에 날마다 고정 흔들림을 더한다                                              | `src/mocks/clinicalQueries.ts`, `src/mocks/clinicalFixtures.ts`                          |
| 목표 적용 시작일          | 모의 환자 목표의 `effective_from`은 시연일 D-13(추이 첫날)이다. 추이 기간 전체에 같은 목표를 쓰려는 제안이며 시드는 D-7이다                                      | `src/mocks/clinicalPatients.ts`, `src/mocks/clinicalFixtures.ts`                         |
| 모의 시계                 | 시연일 09:00:00에서 시작해 호출마다 1초씩 늘어난다. 54000회를 넘으면 시각 형식이 깨진다(시연에서 닿지 않는 양)                                                   | `src/mocks/clinical.ts`                                                                  |
| 두 시계                   | 사진 행·사진 이벤트는 런타임 `now`(시스템 ISO 시각), 판정·카드·처방은 모의 시계를 쓴다                                                                           | `src/mocks/runtime.ts`, `src/mocks/clinical.ts`                                          |
| `editCardExternally` 동작 | `active` 카드 첫 항목 제목에 "(외부 수정)"을 붙이고 `updated_at`을 바꿔 `recommendation.updated`를 발행한다. 카드·항목이 없으면 아무것도 하지 않는다             | `src/mocks/clinicalOutcome.ts`, `src/mocks/devGlobal.ts`                                 |
| `eventRouting.ts` 위치    | 이벤트 → 재조회 대상 표를 의사·처리 상태 화면이 함께 쓰므로 `features/shared/`에 둔다                                                                            | `src/features/shared/eventRouting.ts`                                                    |
| 조회 결과 계약            | `refetch()`가 반영된 결과(`ok`·`error`·`discarded`)로 끝난다. 보여 주던 데이터가 있는 중의 404도 데이터를 지우고 `not_found`로 바꾼다                            | `src/features/shared/useResource.ts`                                                     |
| 추가된 항목 선택          | 같은 ID 카드에 새로 추가된 항목은 확정 선택에 자동으로 넣지 않는다                                                                                               | `src/features/doctor/confirmSelection.ts`                                                |
| 편집 세션·제출 묶음 순번  | 수정을 시작할 때마다 편집 세션 번호를 1 올리고, 직접 처방은 제출마다 묶음 번호를 1 올린다. 새 초안은 빈 항목 하나로 시작한다                                     | `src/features/doctor/useCardEditor.ts`, `src/features/doctor/directPrescriptionState.ts` |
| 모의 상승 훅 타이머       | 전량 기록으로 수준이 오르면 응답 뒤 단계 간격(기본 800ms) 타이머로 카드를 만든다. `finishAll()`이 걸린 훅도 실행하고 `reset()`이 취소한다                        | `src/mocks/runtime.ts`                                                                   |
| 추이 표 "발주 없음"       | 발주가 없는 처방 날은 섭취 %·끼니 수 칸에 "발주 없음"을 보이고 처방 칸에 처방 표시를 둔다                                                                        | `src/features/doctor/IntakeTrend.tsx`                                                    |
| 추천 생성 실패 주입       | `clinical.failGeneration`에 환자 ID를 넣으면 그 환자의 다음 추천 생성이 `failed` 카드(빈 항목)로 끝난다. 응답은 성공이고 주입은 하나씩 소모된다                  | `src/mocks/clinical.ts`, `src/mocks/clinicalFixtures.ts`                                 |
| 대체된 카드의 시각        | 다시 만들기로 대체된(`superseded`) 카드는 상태만 바꾸고 `updated_at`을 그대로 둔다                                                                               | `src/mocks/clinical.ts`                                                                  |
| 모의 쓰기 실패            | 테스트가 오류 핸들러(`errorHandlers`)를 얹으면 기본 핸들러가 실행되지 않아 상태와 이벤트가 그대로다.                                                             | `src/mocks/errorHandlers.ts`, `src/mocks/handlers.ts`                                    |
| 카드 패널 잠금            | 확인 시트가 열려 있거나 쓰기 요청 중이면 수정·다시 만들기·확정을 막는다. 확정 409·404 뒤 카드를 다시 읽는 동안은 확정과 항목 체크 상자를 막는다                  | `src/features/doctor/panelLocks.ts`                                                      |
| 포커스 이동               | 카드가 사라져 패널 안에서 포커스를 받던 요소가 빠지면 포커스를 패널 제목으로 옮긴다. 직접 처방 영역도 같다                                                       | `src/features/doctor/usePanelFocusFallback.ts`                                           |
| 직접 처방 오류            | 그 밖의 4xx 응답은 안내를 보이고 입력을 유지한다. 응답 유실(네트워크·5xx·2xx인데 본문 오류)은 저장 여부를 확인한다. 초안을 고치면 안내를 지운다                  | `src/api/provisional.ts`, `src/features/doctor/directPrescriptionState.ts`               |
| 대화 도구 이름            | 도구 이름을 한국어로 보인다: `get_intake_summary` 섭취 요약 조회, `search_guidelines` 가이드라인 검색, `draft_prescription` 추천 카드 수정. 모르는 이름은 그대로 | `src/features/chat/labels.ts`                                                            |
| 대화 복구 폴링            | 스트림이 끊기면 메시지를 1초마다 다시 읽고, 시작부터 150초가 지나면 멈춘다. 그때 대기 중인 조회도 취소하고 늦은 응답은 버린다                                    | `src/features/chat/useChatRecovery.ts`                                                   |
| 모의 스레드 ID·제목       | 스레드 ID는 `thr_` + 순번 16진수 32자리. 제목은 첫 질문의 공백을 하나로 줄여 앞 40자, 빈 질문이면 없음                                                           | `src/mocks/chat.ts`                                                                      |
| 대화 카드 수정            | 대화로 고친 카드는 `last_modified_by`와 함께 그 스레드의 `thread_id`를 남기고 `recommendation.updated`를 발행한다                                                | `src/mocks/clinical.ts`, `src/mocks/chatHandlers.ts`                                     |
| 대화 패널 표시 조건       | 환자 확인 상태가 `available`일 때만 대화 영역에 패널을 둔다. 환자가 바뀌면 패널을 새로 만든다                                                                    | `src/features/doctor/DoctorPage.tsx`                                                     |
| `eventsource-parser` 추가 | 질문 응답(POST 본문 SSE)은 `EventSource`로 읽을 수 없어 파서 패키지를 더했다. 화면 ③ 청크에만 들어간다                                                           | `src/api/chatEvents.ts`, `package.json`                                                  |
| 첫 질문용 스레드          | 첫 질문으로 만든 스레드의 메시지 조회 결과는 화면에 반영하지 않는다(진행 중 턴이 화면의 기준이다)                                                                | `src/features/chat/chatPanelState.ts`                                                    |
| 보내기 판정               | 보내기 가능 여부는 누르는 순간 패널의 서버 스냅샷(메시지·실행 상태)을 읽어 정한다                                                                                | `src/features/chat/useChatSend.ts`                                                       |
| 404 뒤 후속 선택          | 대화를 찾지 못해 목록을 다시 읽은 뒤에는 선택이 그대로일 때만 실패한 스레드를 뺀 첫 스레드(없으면 빈 대화)로 옮긴다                                              | `src/features/chat/useChatSend.ts`                                                       |
| 수신 기준·실행 확인·409   | 수신 기준 수, 실행 상태 확인, 409 뒤 반영은 대화 스펙 3.4·3.6을 따른다                                                                                           | `docs/specs/frontend-agent-chat.md`                                                      |
| 개발 프록시와 SSE         | 개발 프록시가 SSE 응답 헤더를 바로 넘겨 `open`이 백엔드 첫 ping(15초)까지 늦어지지 않게 한다. 근본 해결은 백엔드가 스트림 시작 때 바이트를 보내는 것이다         | `vite.config.ts`                                                                         |

### 모의 동작과 환경

| 항목                          | 제안                                                                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 기본 끼니                     | 10:30 전 아침, 15:30 전 점심, 그 뒤 저녁(경계값은 상수)                                                                                                                          |
| 모의 픽스처                   | 시연일 `2026-11-27`. `NS01`은 세 끼 모두 `npo`(시드는 점심만 `npo`). 아침은 기준 사진 등록·`NS03` 미기록, 점심은 기준 사진 등록·`NS03` 미기록 + 상태 혼합, 저녁은 기준 사진 없음 |
| 취소 발주                     | 기본 픽스처에 두지 않고 테스트에서만 주입                                                                                                                                        |
| 모의 처리 단계                | `uploaded → queued → analyzing(intake → nutrition → alert)` 뒤: 오름 `analyzing(recommendation)` 뒤 `done(warning_raised)`, 바뀜 `done(alert_changed)`, 같음 `done(no_change)`   |
| `finishAll()` 범위            | `uploaded`·`queued`·`analyzing` 어느 시점에 불러도 남은 단계를 끝낸다. 개발 전용 전역                                                                                            |
| 개발 모드의 처리 중 사진      | 점심 `NS04`·`NS09`는 기준 사진을 교체하기 전에는 "처리 중"에 머문다                                                                                                              |
| 실기기 접속 명령              | `pnpm dev:mock -- --host`는 `--host`가 Vite에 전달되지 않아 쓰지 않고 `pnpm dev:mock --host`를 쓴다(참조 문서 '실행 모드')                                                       |
| 웹 폰트                       | Google Fonts `<link>`(`referrerpolicy="no-referrer"`). 오프라인 시연을 위한 자체 호스팅은 팀 확인                                                                                |
| `public/mockServiceWorker.js` | 정적 파일이라 `dist/`에도 복사된다. 동작에는 영향이 없고, 빼려면 빌드 후 처리가 필요하다                                                                                         |
