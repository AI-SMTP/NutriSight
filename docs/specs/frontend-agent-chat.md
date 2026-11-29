# 의사 화면 대화 패널

> 화면 ③(`/doctor/:patientId`) 오른쪽 대화 패널: 환자별 스레드 선택과 새 대화, 질문 전송과 답변 스트림 표시(토큰·도구 줄·오류), 종료 이벤트 없는 끊김의 복구, `card_updated`의 추천 카드 재조회, 대화 API의 MSW 모의와 테스트·E2E (팀 제안안 기준).

## 개요

대화 패널은 화면 ③의 오른쪽 열(`<aside aria-label="대화">`)에 들어간다. 환자를 고르고 환자 확인 상태가 `available`이면 `<ChatPanel key={patientId}>`가 그려지고, 환자가 바뀌면 패널이 새로 만들어진다. `/doctor`(환자 미선택), 환자 목록 확인 전(`pending`), 목록에 없는 ID(`unknown`)에서는 패널이 없고 스레드 요청도 나가지 않는다. 1024px 이상에서는 환자 목록 / 대시보드(`<section aria-label="환자 정보">`) / 대화의 3열이고, 그 미만은 대시보드 아래로 쌓인다.

패널은 위에서 아래로 스레드 고르기와 "새 대화" 버튼, 메시지 목록, 안내 문장, 복구 상한 안내, 입력칸 순으로 구성된다. 질문은 `POST /api/threads/{id}/messages`의 SSE 응답으로 읽고, 답변은 말풍선(text 부분)과 도구 줄(tool 부분)로 그린다. 스트림이 종료 이벤트 없이 끝나면 `GET .../messages`로 기록을 다시 읽어 `running` 동안 폴링한다. 서버가 대화로 추천 카드를 고쳐 `card_updated`를 보내면 패널은 `onCardUpdated`를 불러 DoctorPage가 추천 카드를 다시 읽게 한다.

화면 코드는 `fetch`를 직접 부르지 않고 `src/api/threads.ts`의 함수만 부른다. 백엔드 없이 개발할 때는 MSW가 같은 계약을 메모리 상태로 모의한다. 백엔드 코드와 생성 타입은 이 패널을 위해 바뀌지 않았다.

API 경로·요청·응답·이벤트·오류의 정본은 `docs/specs/agent-chat.md`다. 이 문서는 그 계약을 복사하지 않고 화면이 계약을 어떻게 쓰는지만 적는다. 화면 ③의 레이아웃, `useResource`, 추천 카드 조작, 시스템 SSE는 `docs/specs/frontend-doctor-status.md`가 다룬다. 이 문서의 설계 결정은 모두 팀 확정이 아니라 제안이다.

## 구조 / 스키마

### 파일 구성

```
frontend/
  scripts/check-chunk-graph.mjs           --lazy · --forbid-eager 검사
  src/
    api/
      threads.ts                          listThreads · createThread · getThreadMessages · postMessage + 타입 별칭
      chatEvents.ts                       이벤트 6종 타입, parseChatEvent, readChatStream (OpenAPI에 없어 손으로 둠)
      provisional.ts                      ApiError.reason에 thread_busy · shutting_down 추가
      abort.ts                            isAbortError
    features/
      chat/
        ChatPanel.tsx                     패널 조립(스레드·메시지·안내·복구 상한·입력칸·상태 영역)
        ThreadPicker.tsx                  스레드 고르기와 "새 대화"
        MessageList.tsx · MessageBubble.tsx · ToolStatus.tsx
        Composer.tsx                      입력칸과 보내기 버튼
        useChatPanel.ts                   자원 2개, 화면 상태, 파생 값(보내기 가능·안내·상태 문구)
        useChatSend.ts                    질문 전송, 스레드 생성, 복구·확인 연결, 404 처리
        useChatRecovery.ts                복구·실행 상태 확인 폴링
        chatPanelState.ts                 화면 상태와 전환(순수 함수)
        turns.ts                          서버 기록·로컬 턴·수신 기준 수 전환, 질문 수신 판별(순수 함수)
        chatReducer.ts                    이벤트 → 턴 부분 변환(순수 함수)
        sendSlots.ts                      진행 중 요청 칸, 프레임 묶음 버퍼
        useStickToBottom.ts               맨 아래 따라가기
        labels.ts · messages.ts           이름표·문구
        ChatPanel.module.css
      doctor/DoctorPage.tsx               대화 영역 배치, onCardUpdated → 추천 카드 refetch
    lib/format.ts                         formatStamp (스레드 이름 보조 시각 · 처방 이력 · 추천 카드 공용)
    styles/global.css                     전역 .visually-hidden
    styles/tokens.css                     --chat-panel-height(640px), --chat-bubble-max-width(88%), --color-chat-* 변수
    mocks/
      chat.ts                             스레드·메시지·실행 중 상태, 질문 검증, 모의 답변 계획(순수 함수)
      chatHandlers.ts                     대화 API 4개 핸들러, 응답 스트림, 턴 실행기
      chatConfig.ts                       토큰 간격 기본값, error 코드별 고정 문장
      chatHeldTurns.ts                    기록을 보류한 끊김 턴의 마무리 보관소
      devGlobal.ts                        개발용 전역 chat.*
      clinicalOutcome.ts                  editByChat · chatEditableCard · CHAT_FOLLOWUP_ITEM_ID
  tests/e2e/doctorChat.spec.ts            모의 E2E
  tests/e2e-real/doctorChat.spec.ts       실제 백엔드 E2E
```

단위 테스트는 `src/**/*.test.{ts,tsx}`에 대상 옆에 둔다. `package.json`의 `eventsource-parser`는 `4.1.3`으로 버전을 고정한다.

### API 함수 (`api/threads.ts`)

실패는 `ApiError(kind)`로 던진다. 모든 함수는 `signal`을 요청과 본문 읽기에 넘기고, 취소되면 `ApiError`로 바꾸지 않고 `AbortError`를 그대로 올린다. 판별은 `isAbortError`(`name === "AbortError"`)로 한다. 스레드·메시지 ID는 `segment()`로 경로 한 칸에 넣는다.

| 함수 | 호출 | 비고 |
| --- | --- | --- |
| `listThreads(patientId)` | `GET /api/patients/{id}/threads` | 서버 순서(`created_at` 내림차순) 그대로 |
| `createThread(patientId)` | `POST /api/patients/{id}/threads` | 201, 제목 `null` |
| `getThreadMessages(threadId)` | `GET /api/threads/{id}/messages` | `{thread_id, patient_id, running, messages}` |
| `postMessage(threadId, text, { signal, onEvent })` | `POST /api/threads/{id}/messages` | 아래 |

타입 별칭은 `Thread`, `ThreadMessages`, `ThreadMessage`로 생성 타입에서 온다. 응답 본문은 필드(배열 필드 포함)가 있는지 검사하고, 어긋나면 `server`로 분류한다.

`postMessage`:

- `apiClient.POST(..., { parseAs: "stream", signal })`로 보내 경로·본문 타입을 생성 타입에 묶는다.
- 2xx가 아니면 스트림을 읽지 않고 `ApiError`를 던진다. 409 본문 `detail`이 `thread_busy`면 `kind = "conflict"`, `reason = "thread_busy"`이고, 503 본문 `detail`이 `shutting_down`이면 `kind = "server"`, `reason = "shutting_down"`이다.
- 2xx면 `readChatStream(body, onEvent, signal)`의 결과를 돌려준다. 본문이 없으면 `{ end: "dropped" }`다.

### 이벤트 (`api/chatEvents.ts`)

이벤트 6종의 이름과 데이터 모양은 `docs/specs/agent-chat.md`를 따른다. 이 파일은 이름별 필드 타입 표(`EVENT_FIELDS`)로 `ChatEvent` 유니온(`token`, `tool_start`, `tool_end`, `card_updated`, `done`, `error`)을 만든다.

- `parseChatEvent(name, data)`: 이름을 `Object.hasOwn`으로 거르고, JSON을 파싱해 배열 아닌 객체인지, 이벤트별 필드 타입(문자열·불리언)이 맞는지 본다. 맞는 필드만 새 객체로 복사한다. 모르는 이름·JSON 오류·필드 불일치는 `null`이고 경고 없이 버린다. 이름 없는 이벤트(SSE 기본값 `message`)도 버린다.
- `readChatStream(body, onEvent, signal?)`: 본문을 `TextDecoderStream`으로 문자열로 바꿔 `eventsource-parser`의 `createParser`에 넣는다. 청크 경계·CRLF·주석(ping)·여러 `data:` 줄은 파서가 처리한다. 진행 이벤트는 `onEvent`로 넘기고, 첫 종료 이벤트(`done`·`error`)가 결과가 되어 읽기를 멈추며 종료 이벤트는 `onEvent`로 넘기지 않는다. 그 뒤 이벤트는 읽지 않는다.
- `ChatStreamResult`: `{ end: "done" }`, `{ end: "error", code, message }`, `{ end: "dropped" }`. `dropped`는 종료 이벤트 없이 본문이 끝났거나 읽는 중 취소 아닌 오류가 난 경우다.
- `signal`이 취소되면(또는 본문이 `AbortError`로 끝나면) `AbortError`를 던진다. 같은 청크에서 취소 뒤 종료 이벤트가 와도 취소가 우선이다. 어느 경로든 `finally`에서 리더를 취소하고 취소 리스너를 뗀다.

### 화면 상태

`PanelState`(`chatPanelState.ts`)는 아래 값을 담는다. 비동기 흐름은 `PanelStore`(`read`·`commit`)로 마지막 상태를 읽고 바꾸며, 보내기 판정·서버 기록 렌더·질문 수신 판별은 이 상태만 읽는다.

| 필드 | 뜻 |
| --- | --- |
| `selection` | `none`(목록 읽기 전) / `empty`(빈 대화) / `thread`(`threadId`, `firstQuestion`) |
| `selectionSeq` | 선택이 바뀔 때마다 1 오르는 번호. 404 뒤 목록 재조회 결과는 시작 때 번호와 같을 때만 선택을 바꾼다 |
| `turns` | `snapshot`(서버 기록 `messages`·`running`), `localTurns`, `receiptBase` |
| `composer` · `notice` | 입력칸 값, 안내 키 |
| `creatingThread` | "새 대화" 요청 중 |
| `recoveryReason` · `runningSeen` | 지금 복구·확인 회차의 까닭, 확인에서 `running = true` 응답을 받았는가 |
| `appliedDataSeq` · `recoverOnOpenSeq` · `notFoundSeq` | 열기 반영·열 때 복구·메시지 404 처리 표시 |

`LocalTurn`은 `question`, `parts`, `phase`, `errorMessage?`다. `parts`는 `{ kind: "text", text }` 또는 `{ kind: "tool", call_id, tool, status: "running" | "ok" | "failed", summary?, cardUpdated }`이고, `phase`는 `sending` → `streaming` → `done` / `error` / `recovering`이다. 수신 기준 수 `receiptBase`는 그 스레드에서 서버에 기록된 `user` 질문 수(`known`, `userCount`) 또는 `unknown`이다.

### 문구와 상수

| 이름 | 값 |
| --- | --- |
| `RECOVERY_LIMIT_MS` | 150,000 (서버 턴 시간 제한 120초 + 여유) |
| `RECOVERY_INTERVAL_MS` | 1,000 |
| `QUESTION_MAX_CHARS` | 2,000 |
| `STICK_THRESHOLD_PX` | 4 |

| 도구 이름 | 화면 이름(제안) |
| --- | --- |
| `get_intake_summary` | 섭취 요약 조회 |
| `search_guidelines` | 가이드라인 검색 |
| `draft_prescription` | 추천 카드 수정 |

모르는 도구 이름은 원래 이름을 그대로 보인다. 도구 상태 이름은 실행 중·성공·실패이고, `cardUpdated`인 줄에는 "추천 카드를 고쳤습니다"가 함께 붙는다.

상태 영역(`CHAT_STATUS`)은 "답변을 만드는 중입니다", "답변이 끝났습니다", "답변 중 오류가 났습니다", "연결이 끊겨 기록을 다시 읽는 중입니다" 4종이다.

## 동작

### 패널 상태와 스레드 선택

- **자원**: 스레드 목록(키 = 환자 ID)과 메시지(키 = 고른 스레드 ID)를 `useResource`로 읽는다. 최신 응답만 반영하고 키가 바뀌면 같은 렌더에서 지운다.
- **자동 선택**: 스레드 목록을 처음 읽었을 때 선택이 없으면 첫 항목(가장 최근)을 고른다. 목록이 비면 `empty`(빈 대화)다. 고른 스레드는 화면 상태에만 있고 URL·저장소에 두지 않는다.
- **환자 전환**: `useLayoutEffect` 정리와 `key={patientId}`로 이전 환자의 상태를 같은 렌더에서 지우고, 진행 중 생성·질문·복구를 멈춘다.
- **스레드 고르기**: `<select>`(이름 "대화 목록")에 응답 순서대로 `제목 · YYYY-MM-DD HH:MM`을 보인다. 제목이 `null`이면 "새 대화"다. 시각은 `formatStamp`로 서버 문자열의 앞 16자를 시간대 변환 없이 보인다. 고른 스레드가 목록에 없으면(첫 질문 때 만든 스레드가 목록 재조회 전, 목록이 있는데 빈 대화) 맨 앞에 "새 대화" 항목을 더한다. 목록이 비면 고르기 없이 "새 대화" 버튼만 보인다. 이미 고른 스레드를 다시 고르면 아무 일도 하지 않는다.
- **열기**: 스레드를 열면 메시지 응답이 서버 기록이 되고 로컬 턴이 비며 수신 기준 수는 응답의 `user` 수가 된다. 응답이 `running = true`이면 기준 수는 `unknown`이고 로컬 턴이 없을 때 `running_on_open` 복구를 시작한다.
- **빈 대화의 첫 질문**: `createThread` → 그 스레드를 첫 질문용 선택(`firstQuestion`)으로 고름 → `postMessage` 순서다. 첫 질문용 선택은 빈 기록·기준 수 0으로 곧바로 열리며, 선택이 머무는 동안 메시지 자원의 결과(성공·404·실패)는 열기 반영·404 처리·조회 실패 표시에 쓰지 않는다. `createThread`가 실패하면 질문을 보내지 않고 입력칸에 되돌린다(404는 "환자를 찾을 수 없습니다.", 그 밖은 "서버에 연결할 수 없습니다.").
- **"새 대화"**: `createThread` 성공 → 스레드 목록 재조회 → 진행 중 질문·복구를 멈추고 새 스레드를 연다. 요청 중에는 버튼이 비활성이다.
- **제목 반영**: 첫 질문(기대 위치 0)의 턴이 `done`·`error`로 끝나면 스레드 목록을 다시 읽는다. `dropped`이면 복구 완료 뒤에 읽는다.
- **구독 해제**: 환자·스레드를 바꾸거나 화면을 떠나면 진행 중 요청을 `abort()`하고 그 응답·이벤트를 반영하지 않는다. 서버 실행은 계속되며 그 스레드를 다시 열면 `running`으로 이어서 보인다.

### 서버 기록과 로컬 턴

메시지 목록은 서버 기록(`snapshot.messages`)의 말풍선을 그린 뒤 로컬 턴을 차례로 이어 그린다. 서버 메시지에 ID가 없어 둘을 짝짓지 않고, 서버 기록으로 바꿀 때는 로컬 턴을 통째로 비운다.

| 시점 | 서버 기록 | 로컬 턴 | 수신 기준 수 |
| --- | --- | --- | --- |
| 스레드 열기 | 응답으로 바꿈 | 비움 | 응답의 `user` 수(`running`이면 `unknown`) |
| 첫 질문용 스레드 | 빈 기록 | 비움 | 0 |
| 질문을 보냄 | 그대로 | `sending` 턴을 끝에 더함 | 그대로(그 질문의 기대 위치) |
| `done` | 그대로 | 마지막 턴 `done` | +1 |
| `error` | 그대로 | 마지막 턴 `error`(부분 답변과 오류 문장 유지) | `unknown` |
| `dropped`·응답 전 네트워크 오류·5xx | 그대로 | 마지막 턴 `recovering` | 그대로 |
| 409 `thread_busy` | 그대로 | 마지막 턴을 빼고 질문을 입력칸에 되돌림 | `unknown` |
| 422·404·503 | 그대로 | 마지막 턴을 뺌 | 그대로 |
| 복구 완료 | 다시 읽은 응답 | 비움 | 응답의 `user` 수 |

- `done`·`error` 턴 뒤 같은 스레드에서 다음 질문을 보내면 이전 턴은 그대로 두고 새 턴만 더한다. 앞 질문·답변·도구 줄·오류 문장이 화면에 남는다.
- 마지막 턴이 이미 `done`·`error`이면 진행 이벤트와 턴 끝이 반영되지 않아 `done`이 기준 수를 두 번 올리지 않고 복구가 오류 턴의 `phase`를 바꾸지 않는다.
- 기준 수가 `unknown`이면 보내기가 막힌다. `error` 턴의 질문은 서버에 저장되지 않았을 수 있어 `error`가 기준 수를 올리지 않는다.

### 스트림 표시 규칙 (`chatReducer.ts`)

| 이벤트 | 처리 |
| --- | --- |
| `token` | 마지막 부분이 text면 이어 붙이고, 아니면 새 text 부분을 연다 |
| `tool_start` | 열린 text를 닫고 tool 부분(`running`)을 더한다. 이후 `token`은 새 말풍선이다 |
| `tool_end` | 같은 `call_id`의 마지막 tool 부분을 `ok`·`failed`와 `summary`로 바꾼다. 짝이 없으면 무시한다 |
| `card_updated` | 마지막 tool 부분의 `cardUpdated`를 `true`로 둔다. tool 부분이 없으면 표시 없이 알림만 한다 |
| `done` | `phase = done` |
| `error` | `phase = error`, `errorMessage`에 서버의 고정 문장을 둔다 |
| 종료 이벤트 없는 끝 | `phase = recovering` |

- text 부분 하나가 말풍선 하나이고, tool 부분은 말풍선 사이의 한 줄이다. 도구 줄은 `이름 상태 · summary · 추천 카드를 고쳤습니다` 순이다.
- 답변 본문은 텍스트 노드로만 그린다. `white-space: pre-wrap`으로 줄바꿈을 유지하고 HTML·마크다운으로 해석하지 않는다. 질문 말풍선은 앞뒤 공백을 떼어 보인다(보낸 값은 그대로).
- 진행 이벤트는 프레임 버퍼(`sendSlots.ts`)에 쌓았다가 애니메이션 프레임마다 한 번 반영한다. 턴이 끝나면 남은 버퍼를 바로 반영한다. `card_updated`의 `onCardUpdated`는 프레임을 기다리지 않고 받을 때 바로 부른다.
- 바뀌지 않은 부분·턴 객체는 참조를 그대로 둔다. 목록·턴·말풍선·도구 줄이 `memo`라 마지막 말풍선만 다시 그려진다.
- 메시지 목록은 `role="log"`(이름 "대화 기록"), `aria-live="off"`다. 보이지 않는 `<p role="status" class="visually-hidden">`이 상태 영역 4종만 알린다.
- 맨 아래에 붙어 있으면 새 내용·목록 크기 변화(`ResizeObserver`)에 맞춰 따라 내려간다. 사용자가 위로 스크롤해 맨 아래와 4px보다 멀어지면 멈추고, 다시 가까워지면 재개한다.

### 입력과 오류

**입력**

- 여러 줄 입력칸(3행, 숨김 이름 "질문"). Enter는 보내기, Shift+Enter는 줄바꿈이다. 한글 조합 중(`isComposing` 또는 `keyCode 229`)의 Enter는 보내지도 막지도 않는다.
- 앞뒤 공백을 뗀 길이(UTF-16 코드 단위)가 1~2,000자일 때만 보내기가 열린다. 2,000자를 넘으면 `N / 2,000자`와 "2,000자까지 보낼 수 있습니다"를 보이고 입력칸이 `aria-invalid`가 된다.
- 보내면 입력칸이 비고 안내가 지워진다. 스트림 전 실패이면 질문이 입력칸에 되돌아온다. 사용자가 그사이 입력칸에 쓴 값이 있으면 건드리지 않는다.
- 보내기 판정은 누르는 순간 저장소의 상태로 한다. 진행 중 턴·생성이 없고, 선택이 열렸고, 스레드 목록을 읽었고, 마지막 턴이 `sending`·`streaming`·`recovering`이 아니고, 서버 `running`이 아니고, 복구 상태가 `idle`이고, 기준 수가 `known`일 때 통과한다.

**막기 안내**

| 상태 | 입력칸 아래 안내 |
| --- | --- |
| 마지막 턴이 `sending`·`streaming` | 없음(상태 영역만 "답변을 만드는 중입니다") |
| 서버 `running = true`, 복구 폴링 중 | "이전 질문에 답하는 중입니다" |
| 메시지·스레드 목록을 읽는 중 | 없음(보내기만 막음) |
| `error`·409 뒤 실행 상태 확인의 첫 응답 전 | 없음(보내기만 막음). `running = true` 응답을 받으면 "이전 질문에 답하는 중입니다" |
| 복구 상한 뒤(`timed_out`) | 막기 안내 없음. 아래 "다시 확인" |

**스트림 전 실패와 안내** (분류 순서: `shutting_down` → 결과 모름(네트워크·5xx) → 409 → 404 → 그 밖)

| 상황 | 안내 | 처리 |
| --- | --- | --- |
| 409 `thread_busy` | "이 대화에서 이전 질문에 답하는 중입니다. 답변이 끝나면 다시 보내세요." | 마지막 턴을 빼고 질문을 되돌림, 실행 상태 확인(409 모드) |
| 422 | "질문은 1~2,000자로 입력하세요." | 입력 유지 |
| 404(질문·메시지 조회) | "대화를 찾을 수 없습니다." | 입력 유지, 아래 "404 처리" |
| 404(스레드 목록·생성) | "환자를 찾을 수 없습니다." | 안내만 |
| 503 `shutting_down` | "서버가 종료 중입니다. 잠시 뒤 다시 질문하세요." | 입력 유지 |
| 응답 전 네트워크 오류·5xx | "서버에 연결할 수 없습니다." | 입력 유지, 복구 후 질문 수신 판별 |
| `error` 이벤트 | 오류 턴 아래 서버의 고정 문장 | 실행 상태 확인(기준 수 모드) |

`error` 문장은 코드별 고정 문장을 서버가 보낸다. 모의가 쓰는 문장은 다음과 같다.

| code | message |
| --- | --- |
| `timeout` | 응답 시간이 초과되었습니다. 다시 질문해 주세요. |
| `tool_limit` | 도구 호출 횟수 상한에 도달해 답변을 마치지 못했습니다. |
| `model_error` | 모델 호출 중 오류가 발생했습니다. 잠시 뒤 다시 질문해 주세요. |
| `internal_error` | 서버 내부 오류로 답변을 마치지 못했습니다. |

스레드 목록·메시지 조회 실패는 공용 `ResourcePanel`·`RetryMessage`가 "불러오지 못했습니다 · 다시 시도"로 그린다. 자동 재전송은 하지 않는다. 질문 POST를 다시 보내면 질문이 두 번 들어갈 수 있기 때문이다.

**404 처리**: 메시지 자원이 404이거나(첫 질문용 선택 제외), 질문·복구·확인 조회가 404이면 "대화를 찾을 수 없습니다."를 보이고 스레드 목록을 다시 읽는다. 시작 때의 `selectionSeq`가 그대로이고 재조회가 성공했을 때만, 404가 난 스레드를 뺀 첫 항목(없으면 빈 대화)을 고른다. 그사이 선택이 바뀌었으면 선택·기록·안내를 건드리지 않는다. 재조회가 실패하면 보던 서버 기록을 `running = false`로 두고 로컬 턴을 비워 보내기를 푼다.

### 끊김 복구와 실행 상태 확인

복구는 `useChatRecovery`가 맡는다. 회차마다 번호를 올리고, 메시지를 읽어 `running = false` 응답이면 끝낸다. `running = true`이면 `RECOVERY_INTERVAL_MS` 뒤 다시 읽는다.

| `reason` | 시작 | `running = false` 응답의 반영 |
| --- | --- | --- |
| `dropped` | 스트림이 종료 이벤트 없이 끝남, 응답 전 네트워크 오류·5xx | 서버 기록으로 통째로 바꾸고 로컬 턴을 비움. 수신 판별이 걸려 있으면 이어서 판별 |
| `running_on_open` | 스레드를 열었는데 `running = true` | 서버 기록으로 바꿈 |
| `after_conflict` | 409 뒤 | 서버 기록으로 바꾸고 로컬 턴을 비움, 409 안내를 지움. 입력칸은 그대로 |
| `after_error` | `error` 이벤트 뒤 | 수신 기준 수만 응답의 `user` 수로 정함. 화면 기록과 오류 턴·부분 답변은 그대로 |

- 시작 시각 + `RECOVERY_LIMIT_MS`에 상한 타이머가 걸린다. 응답을 기다리는 중에 상한에 닿으면 진행 중 조회를 취소하고 `timed_out`이 된다. 다음 조회를 예약할 때와 보내기 직전에도 `now()`로 상한을 본다.
- 상태는 `idle` / `polling` / `retrying` / `timed_out`이다. 조회가 500·네트워크로 실패하면 같은 간격으로 다시 시도하고(`retrying`) 같은 상한을 쓴다. 404이면 폴링을 멈추고 위 404 처리로 간다.
- `timed_out`이면 "응답 상태를 확인하지 못했습니다"와 "다시 확인" 버튼(`RetryMessage`의 `actionLabel`)을 보인다. "다시 확인"은 마지막 `reason`으로 처음부터 다시 시작한다.
- 상태 영역 문구는 `dropped` 복구 중에 "연결이 끊겨 기록을 다시 읽는 중입니다", 마지막 턴이 `recovering`이어도 같다. 그 밖의 복구는 마지막 턴의 `phase`를 따른다.
- 모든 `reason`에서 복구가 끝나면 `onCardUpdated()`를 한 번 불러 놓친 `card_updated`와 시스템 SSE 끊김을 덮는다. 첫 질문의 턴이 복구로 끝났으면 목록도 다시 읽는다.
- 환자·스레드를 바꾸거나 화면을 떠나면 폴링을 멈춘다. 이펙트 정리(StrictMode 재실행)로 끊긴 회차는 같은 `reason`으로 처음부터 이어 시작한다.
- 조회 결과는 회차 번호와 취소 여부를 확인한 뒤에만 반영한다. 이전 회차·상한 뒤·`stop()` 뒤의 늦은 결과는 버린다.
- 실행 상태 확인은 메시지 자원의 재조회가 아니라 이 훅의 전용 조회로 한다. 데이터가 있는 자원의 재조회 실패는 `running`을 알려 주지 않기 때문이다. 확인 조회의 `running = false` 응답만 보내기를 연다.

**질문 수신 판별** (응답 전 네트워크 오류·5xx 뒤): 보낼 때의 수신 기준 수를 `expectedIndex`로 잡는다. 복구가 끝나 다시 읽은 기록의 `expectedIndex`번째(0부터) `user` 메시지가 있고 그 `text`가 보낸 질문의 앞뒤 공백을 뗀 값과 같으면 수신됨이다.

- 수신됨이고 입력칸이 되돌린 질문 그대로이면 입력칸을 비우고 "서버에 연결할 수 없습니다." 안내를 지운다. 사용자가 입력칸을 고쳤으면 그대로 둔다.
- 수신되지 않았으면 입력칸을 그대로 두고 "질문이 전달되지 않았습니다. 다시 보내세요."를 보인다.

### 카드 반영

- `card_updated`를 받으면 `onCardUpdated`가 DoctorPage의 `screen.recommendation.refetch()`를 부른다. 시스템 SSE의 `recommendation.updated` 재조회와 겹쳐도 `useResource`의 최신 응답 규칙으로 결과가 같다.
- 의사가 카드를 편집 중이면 `frontend-doctor-status.md`의 규칙대로 초안은 그대로 두고 원본만 바뀌며, 의사의 저장은 409 `stale` 흐름을 탄다.
- 대화로 고친 카드는 `last_modified_by = chat`이고 새 항목은 `added_by = agent`다.

### MSW 모의와 개발 전역

대화 핸들러 4개(`chatHandlers.ts`)는 `handlers.ts`에 등록되며 화면 ①②·T7 모의 동작은 바뀌지 않는다.

- **스레드**: ID는 `thr_` + 순번의 16진수 32자리다. 목록은 `created_at` 내림차순(같으면 ID 내림차순)이다. 제목은 첫 질문의 연속 공백을 한 칸으로 줄이고 앞뒤를 뗀 앞 40자이고, 비면 `null`이다.
- **메시지 조회**: 질문과 본문 있는 답변만 있고, `running`을 기록보다 먼저 읽는다.
- **질문**: 판정 순서는 본문 422(공백 제거 후 1~2,000자, 모르는 필드) → 404 → 409 `thread_busy`다. 통과하면 `ReadableStream` 본문의 `text/event-stream` 응답을 열고, 먼저 주석 `: open`을 보낸다. 프레임 줄 끝은 CRLF다. msw `sse()`는 쓰지 않는다.
- **턴 실행기**: 응답 스트림과 따로 돌고, 소비자가 끊겨도 끝까지 돌아 기록된다. 이벤트 사이 간격은 `VITE_MOCK_CHAT_TOKEN_MS`(0 이상 정수, 그 밖은 기본 20ms)이고 첫 이벤트는 바로 보낸다. Vitest는 0ms로 설정한다. 종료 이벤트는 기록(`finishMockTurn`)을 쓴 뒤 보낸다. `mockState.reset()`이 진행 중 턴의 타이머를 취소하고 스트림을 닫는다.
- **카드 수정**: 수정 분기는 턴 시작 때 `editByChat`의 결과를 저장·발행한다. `active` 카드에 `chat_followup`(`monitoring_review`, `added_by = agent`) 항목을 끝에 더하거나 이미 있으면 설명만 바꾸고, `last_modified_by = chat`, `thread_id`, `updated_at`을 바꿔 `recommendation.updated`를 낸다. 그래서 `card_updated` 이벤트 전에 카드가 이미 고쳐져 있다.

모의 답변은 모든 답변 앞에 `[모의 응답] `이 붙고 질문 문구로 분기한다. 답변은 어절 단위 `token`으로 나뉜다. 도구 호출 ID는 `mock_call_<기록 길이>_<순번>`이다.

| 질문 | 이벤트 |
| --- | --- |
| `수정` 또는 `추가` 포함 | `get_intake_summary` → (`active` 카드가 있으면) `draft_prescription` → `card_updated` → 토큰. 카드가 없거나 `active`가 아니면 요약 뒤 "고칠 수 있는 추천 카드가 없습니다." |
| `근거` 또는 `가이드라인` 포함 | `search_guidelines` → `espen_geriatrics R20, R23`을 나열하는 답변 |
| 그 밖 | `get_intake_summary` → 최근 7일 경고 수준과 섭취 기록일 수 답변 |

**개발용 전역** `window.__nutrisightMock.chat`(MSW 모드에서만 존재, `reset()`이 모두 지움):

| 함수 | 동작 |
| --- | --- |
| `failNextTurn(code)` | 다음 턴을 첫 토큰 뒤 `error{code, 고정 문장}`로 끝낸다. 답변은 기록하지 않아 질문만 남는다. 백엔드에 없는 코드면 던진다 |
| `dropNextStream({ hold? })` | 다음 턴의 스트림을 첫 토큰 뒤 종료 이벤트 없이 닫는다. 턴은 계속 돌아 `DROPPED_TURN_FINISH_MS`(1,500ms) 뒤 답변을 기록한다(그동안 `running = true`). `hold: true`이면 타이머 대신 `releaseDroppedTurn()`까지 기록을 미룬다 |
| `releaseDroppedTurn()` | 보류한 끊김 턴의 마무리를 모두 부른다. 보류된 턴이 없으면 던진다 |

`failNextTurn`과 `dropNextStream`이 함께 있으면 실패가 먼저다. 둘 다 질문 핸들러가 턴을 시작할 때 소비한다.

### 테스트와 E2E

**Vitest**(공용 설정, 커버리지 80%): MSW 핸들러를 실제로 돌린다. 대상은 다음과 같다.

- `readChatStream`·`parseChatEvent`: 같은 스트림을 모든 바이트 위치에서 둘로 나눠 넣어도 이벤트가 같음, CRLF·LF, ping 주석 무시, 모르는 이벤트·잘못된 데이터 버림, 종료 뒤 이벤트 무시, 종료 이벤트 없는 끝과 읽는 중 오류 → `dropped`.
- `postMessage`: 409·503의 `reason`, 422·404, 스트림을 읽지 않고 던짐, `abort()`의 `AbortError`.
- `chatReducer`·`turns`·`chatPanelState`: 말풍선 분할, `call_id` 짝짓기, 전환 표의 각 행, 질문 수신 판별.
- `useChatPanel`·`useChatRecovery`: 자동 선택, 첫 질문 생성, 새 대화, 오류 표 전부, 복구 폴링(가짜 타이머로 1초 간격·150초 상한·상한에서 조회 취소·404 중단), 환자·스레드 전환 시 abort와 늦은 이벤트 버림.
- `ChatPanel`·`Composer`·`MessageList`·`useStickToBottom`: 평문 렌더, 입력 규칙, `role="log"`·상태 영역, 스크롤 따라가기, 다시 그리기 범위.
- 모의: 판정 순서, 세 분기의 이벤트 순서, 카드 수정 전이, 소비자가 끊겨도 기록됨, `failNextTurn`·`dropNextStream`.

**모의 E2E**(`tests/e2e/doctorChat.spec.ts`, 1280×800과 900×900):

1. 카드 수정: `NS03`에 `active` 카드를 만들고 "카드에 추가해 줘"를 보내면 도구 줄 두 개와 "[모의 응답]" 답변이 보이고, 새로 고침 없이 카드에 새 항목이 나타나며 마지막 수정 주체가 "대화"다.
2. 스레드: 40자를 넘는 첫 질문 뒤 스레드 이름이 앞 40자로 바뀐다. "새 대화" 뒤 빈 대화가 되고, 목록에서 이전 스레드를 고르면 기록이 다시 보인다.
3. 끊김 복구: `dropNextStream({ hold: true })` 뒤 질문하면 상태 영역에 "다시 읽는 중" 문구와 막기 안내가 보이고 보내기가 비활성이며, `releaseDroppedTurn()` 뒤 답변이 기록으로 보이고 입력칸의 후속 질문이 그대로이며 보내기가 열린다.
4. 오류: `failNextTurn("timeout")` 뒤 질문하면 부분 답변 아래 고정 문장이 보이고, 이어서 보낸 질문의 답변이 그 아래에 보이며 앞 턴이 그대로 남는다.
5. 좁은 화면: 900px에서 대화 영역이 `환자 정보` 영역 아래에 같은 너비로 쌓인다.

**실제 백엔드 E2E**(`tests/e2e-real/doctorChat.spec.ts`, `AGENT=fake`, `NS05`): `NS05`에서 `active` 카드를 준비하고(없을 때만 "추천 만들기") 빈 스레드에서 "카드에 추가해 줘"를 보내 도구 줄 두 개·답변·카드의 `chat_followup` 항목을 확인한다. 새로 고침 뒤 같은 스레드가 열리고 질문·답변이 기록으로 보이며 도구 줄은 없다. 같은 컨텍스트의 둘째 페이지에서도 같은 대화가 보인다. 공용 DB를 쓰는 `doctorFlow.spec.ts`의 환자(`NS02`·`NS03`·`NS04`)를 피한다.

### 번들 분리

`pnpm check:bundle`은 기본 빌드의 청크 그래프(`graph.default.json`)에 다음을 건다.

- `--lazy src/features/chat/ChatPanel.tsx`(와 `DoctorPage.tsx`·`StatusPage.tsx`): 모듈이 엔트리 정적 폐포에는 없고 동적 `import()`로 닿는 청크에만 있어야 한다.
- `--forbid-eager /node_modules/recharts/ --forbid-eager /node_modules/eventsource-parser/`: 정적 폐포의 어느 모듈 ID에도 이 패턴이 없어야 한다.

대화 패널과 `eventsource-parser`는 `DoctorPage` 청크에 포함된다. 화면 ③④가 함께 쓰는 `eventRouting` 청크는 따로 나뉜다. `pnpm check:bundle:mock`은 이 청크 그래프 검사를 하지 않는다. 청크 크기 측정값은 `frontend/README.md`의 표를 본다.

## 제약사항

- **도구 줄 표시 위치**: `card_updated`의 "추천 카드를 고쳤습니다"는 그때까지 시작된 마지막 도구 줄에 붙는다. 한 메시지에서 도구를 병렬로 부르면 카드를 저장한 도구가 아니라 마지막 도구 줄에 붙을 수 있다.
- **스트림 시작 뒤 실패는 결과 모름으로 처리**: 2xx 응답과 토큰 몇 개를 받은 뒤 취소가 아닌 `AbortError`나 `onEvent` 예외가 나면 스트림 전 실패와 같이 분류된다. 이때 질문은 서버에 있을 수 있지만 프레임 버퍼를 버리고 질문을 입력칸에 되돌리며 "서버에 연결할 수 없습니다."를 보인다. 복구가 상한에 닿으면 수신 확인 없이 다시 보낼 수 있어 같은 질문이 중복될 수 있다.
- **열기 경로의 404와 목록 재조회 실패**: 스레드를 여는 중 메시지가 404이고 스레드 목록 재조회도 실패하면 그 스레드가 열린 것으로 처리되지 않아 보내기가 막힌 채 남는다. 같은 항목을 다시 고르거나 목록을 다시 시도해도 풀리지 않고, 다른 스레드나 "새 대화"를 골라야 빠져나온다.
- **스트림 버퍼 크기 상한 없음**: 파서 버퍼와 `token` 텍스트에 크기 상한이 없다. 서버가 끝없는 `data:` 줄이나 `token`을 보내면 탭 메모리가 소진될 때까지 자란다. 서버가 같은 PC의 자체 백엔드라 서버 결함으로만 생긴다.
- **지난 턴의 도구 표시 없음**: 서버 기록에 도구 호출이 없어 스레드를 다시 열거나 복구하면 도구 줄과 "추천 카드를 고쳤습니다"가 사라진다. 서버 기록으로 바꾸는 시점에 `error` 턴의 부분 답변·질문도 서버가 저장한 내용에 맞춰진다.
- **놓친 이벤트 재생 없음**: 끊긴 동안의 `token`·`card_updated`는 다시 받지 못한다. 복구로 보이는 것은 서버 기록의 질문·답변 본문뿐이고, 카드 변경은 `recommendation.updated`와 복구 끝의 `onCardUpdated()` 재조회로 반영된다.
- **같은 스레드를 두 탭에서 동시에 쓰는 경우**: 질문 수신 판별이 위치와 글자로 하므로, 다른 탭이 같은 자리에 같은 글자의 질문을 넣으면 "수신됨"으로 판별된다. 기록은 서버 기록 그대로 보이고 질문이 중복 저장되지는 않는다.
- **폴링 상한은 고정값**: `RECOVERY_LIMIT_MS`(150초)는 서버 기본 턴 시간 제한(120초)에 맞춘 값이다. 서버의 `AGENT_TURN_TIMEOUT_S`를 바꾸면 화면 상한도 맞춰야 하고, 서버가 설정을 노출하지 않는다.
- **글자 수는 UTF-16 코드 단위**: 입력칸의 2,000자 판정과 모의 검증은 `.length`로 센다. 서버는 코드 포인트로 세므로 이모지 등은 더 길게 세어 엄격한 쪽으로 틀린다.
- **답변은 평문**: 마크다운·HTML로 해석하지 않는다. 근거(`evidence`) 원문·링크 보기, 스레드 삭제·이름 바꾸기, 서버 쪽 실행 취소는 없다. 취소(`abort()`)는 구독만 끊는다.
- **모의 한계**: 수정 분기는 백엔드의 카드 항목 수 상한 검사를 하지 않는다. 수정 분기의 카드 수정은 턴 시작 때 저장되므로 `recommendation.updated`가 `draft_prescription`의 `tool_start`보다 먼저 나갈 수 있다. 모의 상태는 탭 하나의 메모리에 있어 문서를 다시 불러오면 초기화된다.
- **넓은 화면 전용**: 1024px 미만에서는 대시보드 아래로 쌓기만 하고 휴대폰 최적화는 하지 않는다. 실제 모델(`AGENT=real`) E2E는 없다.
- **팀 확인 전 제안**: 도구 한국어 이름, 상태 영역·안내 문구, 복구 간격·상한, 수신 기준 수 방식, 스레드 이름 표기는 제안이다.

## 관련 문서

- `docs/specs/agent-chat.md`: 대화 API·SSE 이벤트·오류·끊김 처리의 정본
- `docs/specs/frontend-doctor-status.md`: 화면 ③ 레이아웃, `useResource`, 추천 카드 조작, 시스템 SSE
- `docs/specs/frontend-shell-upload.md`: 프론트엔드 골격, MSW, 스타일·테스트 규칙
- `docs/system-architecture.md` 3-3·8-2·9·12절
- `docs/data-model.md` 6절(`chat_threads`, 대화로 카드 수정)
- `frontend/README.md`: 실행 명령, 개발 전역, 번들 검사와 청크 크기
