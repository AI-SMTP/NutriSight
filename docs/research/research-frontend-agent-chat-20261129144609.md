# 프론트엔드 에이전트 대화 패널 (POST SSE 스트리밍): Research Report
*Generated: 2026-11-29 | Sources: 22 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: [⚠️ adapter-firecrawl: rate limit exceeded (HTTP 429) — 질의 3건(2, 6, 6b)에서만 발생, 나머지 질의는 정상]*

## Executive Summary

브라우저 `EventSource`는 GET만 지원하므로 `POST /api/threads/{id}/messages`의 `text/event-stream` 응답은 `fetch` + `response.body`(ReadableStream)로 읽어야 하며, 이때 SSE 파서를 직접 소유하게 된다. 손으로 짠 파서는 청크 경계(멀티바이트 문자, CRLF의 CR/LF 분리, 미완성 줄)에서 간헐적으로 깨지는 것이 가장 흔한 실패이고, 표준을 따르는 작은 파서(`eventsource-parser`)나 스펙 알고리즘을 그대로 옮긴 50줄 내외 파서 + "모든 바이트 위치에서 자르는" 테스트가 권장된다. `@microsoft/fetch-event-source`는 2021년 이후 릴리스가 없고, 재시도·Last-Event-ID 재연결 모델이 이번 백엔드(이벤트 id 없음, 재시도 대신 GET 재조회)와 맞지 않는다. UI 쪽은 "이전 메시지는 memo, 마지막 꼬리만 실시간 렌더", "DOM 커밋은 ~20Hz로 스로틀", `role="log"` + 토큰 단위 음성 안내 억제(별도 `role="status"`로 수명주기만 안내), 사용자가 위로 스크롤하면 따라가기를 멈추는 stick-to-bottom 패턴으로 수렴한다. 종료 이벤트 없이 끊긴 스트림은 서버 이력을 단일 조정자(coordinator)가 다시 읽고 `running` 동안 제한된 폴링을 하는 방식이 업계 사례(LibreChat)와 일치한다. 테스트는 MSW의 `sse()`가 아니라 `http.post` + 테스트가 직접 제어하는 `ReadableStream` 본문이 정답이며, Playwright `route.fulfill()`은 본문을 한 번에 보내므로 점진 렌더 검증에는 한계가 있다.

## 1. POST SSE 응답 읽기: fetch + ReadableStream + 파서

### 1.1 왜 fetch인가
- `EventSource`는 GET만 가능하고, 헤더를 못 붙이며, 실패 시 HTTP 상태를 숨기고 재연결 정책이 고정돼 있다 ([server-sent-events.com — Fetch-Based SSE Clients](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/); [Safeguard — fetch-event-source guide](https://safeguard.sh/resources/blog/fetch-event-source-sse-guide)). POST 본문이 필요한 LLM 채팅은 `fetch`로 스트림을 읽는 것이 표준적 해법이다 ([Flavio Copes](https://flaviocopes.com/streaming-llm-responses-sse/); [philna.sh](https://philna.sh/blog/2024/08/22/fetch-streams-api-for-faster-ux-generative-ai-apps/)).
- `fetch`로 받으면 파싱 전에 `response.ok`와 `content-type`을 검사할 수 있다. 이 점이 409 `thread_busy` 같은 HTTP 오류를 스트림 시작 전에 JSON 오류로 처리하는 데 그대로 쓰인다 ([Safeguard](https://safeguard.sh/resources/blog/fetch-event-source-sse-guide)의 `onopen` 게이트 예시와 같은 발상).

### 1.2 WHATWG 파싱 규칙 (스펙 요약)
[server-sent-events.com — Parsing SSE from a Fetch ReadableStream](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/parsing-sse-from-a-fetch-readablestream/)이 정리한 스펙 규칙이며, [WHATWG HTML Standard](https://html.spec.whatwg.org/multipage/server-sent-events.html)와 [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)이 교차 확인한다.
- 줄 끝은 CRLF, 단독 LF, 단독 CR 셋 다 허용된다. `\n`만 인식하는 파서는 표준 위반이다 ([BYOKchat](https://byok.pro/blog/parse-server-sent-events-correctly/); [whatwg/html#4411](https://github.com/whatwg/html/issues/4411)).
- 빈 줄이 이벤트를 디스패치한다(data 버퍼가 비어 있으면 리셋만 한다).
- `:`로 시작하는 줄은 주석이며 무시한다. 15초 핑(`: ping`)이 여기에 해당한다 ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)은 주석 줄이 연결 타임아웃 방지에 쓰인다고 명시).
- 필드 이름은 첫 `:` 앞, 값은 그 뒤이며 선행 공백 **하나만** 제거한다. 여러 `data:` 줄은 `\n`으로 이어 붙이고 디스패치 시 마지막 LF 하나를 제거한다. `event`가 없으면 타입은 `message`다.
- 스트림 끝에서 빈 줄로 종료되지 않은 이벤트는 **버린다**. 즉 끊긴 스트림의 마지막 반쪽 이벤트는 처리하지 않는 것이 스펙 동작이다.

### 1.3 청크 경계 버그 세 가지
같은 출처([server-sent-events.com](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/parsing-sse-from-a-fetch-readablestream/))에 따르면 상태를 청크 사이로 넘겨야 하는 구조는 세 가지다.
1. 멀티바이트 UTF-8 문자: `TextDecoderStream`을 쓰거나, `TextDecoder` 하나를 재사용하며 매번 `{ stream: true }`를 넘긴다. 청크마다 새로 디코딩하면 한글이 `�`로 깨진다 ([ZeroExp](https://zeroexp.dev/library/javascript-fetch-streaming)는 청크별 디코딩에서 24개 청크 전부에 대체 문자가 생겼다고 보고).
2. 청크 끝의 CR: 다음 청크 첫 글자가 LF일 수 있으므로 `pendingCR` 상태가 필요하다. 이를 놓치면 가짜 빈 줄이 생겨 이벤트가 쪼개진다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)이 CRLF 수정 제거 시 `event: delta` 줄이 별도 이벤트로 닫히고 데이터가 `message`로 들어가 답변 일부가 사라지는 것을 재현).
3. 미완성 줄: 전체 버퍼를 매번 `split('\n')`하면 이차 비용이 된다. 한 번 스캔하고 꼬리만 남긴다.
- 흔한 튜토리얼 코드(`buffer.indexOf('\n\n')`로 블록 분리)는 CRLF·단독 CR을 처리하지 못한다 ([javascript-testing.com](https://www.javascript-testing.com/advanced-mocking-service-isolation-patterns/external-service-simulation/mocking-server-sent-events-and-streaming-responses/)의 예시 파서가 그런 형태). 백엔드가 LF만 보낸다는 보장이 있으면 동작은 하지만 스펙 준수는 아니다(추론).

### 1.4 직접 작성 vs 라이브러리

| 선택지 | 장점 | 단점 / 이번 계약과의 적합성 |
|---|---|---|
| 직접 작성 (스펙 알고리즘 그대로, ~60줄) | 의존성 0, 계약(이벤트 6종)에 맞춘 타입 | 위 세 버그를 직접 막고 바이트 단위 분할 테스트를 갖춰야 함 ([server-sent-events.com](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/parsing-sse-from-a-fetch-readablestream/)) |
| `eventsource-parser` (`createParser({onEvent})` 또는 `EventSourceParserStream`) | 전송 방식과 무관한 순수 파서, 주석·retry·id 처리, `maxBufferSize`로 무한 버퍼 방지, `onComment`로 핑 관찰 가능 ([GitHub README](https://github.com/rexxars/eventsource-parser/)) | 의존성 1개. 재연결 정책은 없음(이번 계약엔 오히려 적합) |
| `@microsoft/fetch-event-source` | POST·헤더·`onopen` 검증·`AbortController` 지원 ([Azure/fetch-event-source](https://github.com/Azure/fetch-event-source)) | 마지막 릴리스 2.0.1(2021-04), 이후 릴리스 없음 ([Safeguard](https://safeguard.sh/resources/blog/fetch-event-source-sse-guide)). `onerror`가 throw하지 않으면 자동 재시도, 탭이 숨겨지면 연결을 닫고 Last-Event-ID로 재연결하는 기본 동작 — 이벤트 id가 없는 이번 백엔드에서 POST 재전송은 질문 중복 전송 위험(추론) |
| `parse-sse` (sindresorhus) | `Response`를 받아 ReadableStream으로 이벤트를 돌려줌 ([GitHub](https://github.com/sindresorhus/parse-sse)) | 이번 조사에서 깊게 읽지 않음 (단일 출처) |

- `pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())` 형태로 조합하면 디코딩·파싱을 표준 스트림으로 처리할 수 있다 ([eventsource-parser README](https://github.com/rexxars/eventsource-parser/)).

### 1.5 취소 (AbortController)
- `fetch`에 `signal`을 넘기고 `controller.abort()`를 호출하면 대기 중인 `reader.read()`가 `AbortError`로 reject된다 ([MDN — Using readable streams](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams); [carlosrojas.dev](https://blog.carlosrojas.dev/streaming-data-from-the-server-e9583f5bcec6)). 컴포넌트 unmount·스레드 전환 시 abort가 필요하다 ([OpenReplay](https://blog.openreplay.com/stream-data-browser-fetch/)).
- 중지 버튼은 이미 받은 텍스트를 유지한 채 fetch를 abort하지만, 서버도 생성을 멈춰야 한다는 점은 별도 문제다 ([Frontend Patterns — Stop Generation](https://frontendpatterns.dev/stop-generation)). 이번 백엔드는 클라이언트 연결이 끊겨도 서버가 끝까지 실행하는 구조로 보이므로, "abort = 중지"가 아니라 "abort = 구독 해제"로 취급하는 것이 맞다(추론; AI SDK도 resumable 구성에서 클라이언트 abort를 disconnect로 취급 — [AI SDK Resume Streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams)).
- 오류 판별은 `err instanceof DOMException` 대신 `err.name === 'AbortError'`로 한다. Vitest jsdom 환경에서는 jsdom의 `DOMException`과 Node의 `AbortController`가 다른 realm이라 `instanceof`가 false가 된다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright), 단일 출처지만 재현 결과 포함).

## 2. 스트리밍 대화 UI 패턴

### 2.1 렌더링 성능
- 참조 구현 5개(vercel/ai, tanstack/ai, shadcn ai-elements, t3code, openai/codex)가 공통으로 수렴한 패턴: **이전 메시지 목록은 memo로 고정하고 마지막 꼬리만 토큰마다 렌더**, **스트림이 아니라 DOM을 스로틀(≤20Hz, 약 50ms)** ([Jason Laster — 15 Chat UI Best Practices](https://www.jasonlaster.com/posts/2026-04-25-chat-ui); 저자가 Claude Code로 초안 작성했다고 밝힘 — 의견 성격). [Slipstream UI](https://slipstreamui.com/docs/guides/streaming)도 requestAnimationFrame 또는 30~60ms 타이머로 setState를 묶으라고 권하고, [MUI X Chat](https://mui.com/x/react-chat/resources/performance/)도 목록과 개별 메시지 렌더 분리를 가장 중요한 패턴으로 꼽는다.
- 메시지는 평문 `content: string`이 아니라 타입이 붙은 parts 목록(`text`, `tool-*` 등, 각자 상태 머신)으로 모델링하는 것이 도구 호출 UI의 기반이 된다 ([Jason Laster](https://www.jasonlaster.com/posts/2026-04-25-chat-ui); [AI SDK Chatbot](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot)). 메시지에 `id`, `role`, `status`(`streaming`/`complete`/`stopped`/`error`)를 두는 구조도 같은 방향이다 ([Frontend Patterns — Message Thread](https://frontendpatterns.dev/message-thread)).
- 이번 계약의 "`tool_start`가 현재 답변 말풍선을 닫고 이후 토큰은 새 말풍선" 규칙은 parts 모델에서 "text part → tool part → 새 text part" 순서로 자연스럽게 표현된다(추론). `tool_start{call_id}`/`tool_end{call_id}`를 `call_id`로 짝지어 상태(`running` → `ok`/`failed` + `summary`)를 갱신하는 방식은 TanStack·Codex의 call_id 페어링과 같다 ([Jason Laster](https://www.jasonlaster.com/posts/2026-04-25-chat-ui)).
- `useTransition`으로 토큰 추가를 비긴급 업데이트로 표시해 입력 반응성을 지키는 방법도 있다 ([omr.it](https://omr.it.com/blog/token-streaming-ui-react-concurrent-rendering/), 단일 출처).

### 2.2 자동 스크롤
- 핵심 규칙은 boolean `stick` 하나: 바닥 근처면 true, 사용자가 **위로** 스크롤하면 false, 바닥 도달·"최신으로" 클릭·새 질문 전송 시 true. 내용이 커질 때 stick이면 바닥으로 이동 ([iocombats — Auto-Scroll and Screen Readers Done Right](https://iocombats.com/blogs/streaming-chat-ui-in-react-auto-scroll-and-screen-readers-done-right); [MUI X Scrolling](https://mui.com/x/react-chat/behavior/scrolling/); [TanStack Virtual Chat](https://tanstack.com/virtual/latest/docs/chat)).
- `messages` 변경 `useEffect`가 아니라 내부 콘텐츠의 `ResizeObserver`에 반응해야 마크다운·이미지로 높이가 나중에 바뀌어도 맞는다. 거리 임계값만으로 unstick하면 부드러운 스크롤 도중 스스로 풀리므로 방향을 검사한다 ([iocombats](https://iocombats.com/blogs/streaming-chat-ui-in-react-auto-scroll-and-screen-readers-done-right)).
- 라이브러리 선택지로 `use-stick-to-bottom`(StackBlitz)이 있다 ([GitHub](https://github.com/stackblitz-labs/use-stick-to-bottom)). `prefers-reduced-motion`이면 smooth 스크롤을 끈다 ([iocombats](https://iocombats.com/blogs/streaming-chat-ui-in-react-auto-scroll-and-screen-readers-done-right)).

### 2.3 접근성
- 대화 이력은 `role="log"`가 자연스럽지만 `log`는 암묵적으로 `aria-live="polite"`라 토큰마다 낭독 후보가 된다. 권장 구성: `role="log"` 유지 + `aria-live="off"`, 그리고 처음부터 DOM에 있는 시각적으로 숨긴 `role="status"`로 "답변 생성 중", "답변 완료", "중지됨" 같은 **수명주기 이벤트만** 안내 ([iocombats](https://iocombats.com/blogs/streaming-chat-ui-in-react-auto-scroll-and-screen-readers-done-right); [Providia](https://providia.app/learn/streaming-ai-interfaces/streaming-for-assistive-technology); [vocab.design](https://vocab.design/streaming-announcement)).
- 누적 텍스트 전체를 live region에 넣는 `<div aria-live="polite">{text}</div>`는 반복·조각 낭독을 일으키므로 피한다. 문장 단위 같은 의미 있는 구간만 안내하는 것이 대안이다 ([generative-a11y](https://generativea11y.com/docs/screen-readers-and-streaming-ai)). 스트리밍 중에는 off, 완료 시 polite로 바꾸는 방식도 제시된다 ([Medium — Making AI Chatbots Accessible](https://medium.com/@marketing_58999/making-ai-chatbots-accessible-for-screen-reader-users-a-developer-guide-8f77a92407d5)).
- 도구 호출은 나타나는 즉시 짧게 안내하는 사례가 있다 ([dsh-a11y-announcer](https://github.com/slohmaier/dsh-a11y-announcer), 단일 출처). 일반 스트리밍은 포커스를 옮기지 않는다 ([generative-a11y](https://generativea11y.com/docs/screen-readers-and-streaming-ai)). 스트리밍 중인 콘텐츠 래퍼에 `aria-busy`를 둘 경우 안내용 status 영역은 그 하위 트리 밖에 둔다 ([Zyeon UI](https://ui.zyeon.ai/docs/ai/streaming-text), 단일 출처).
- WCAG 2.2 SC 4.1.3(Status Messages, AA)이 이 패턴의 근거로 인용된다 ([Balázs Csorba](https://balazscsorba.com/blog/vue-ai-chat-ui-streaming-accessibility)).

### 2.4 실행 중 입력 비활성화
- 스트리밍 중 두 번째 메시지는 무시하거나 막는 상태 머신 규칙이 테스트 대상으로 다뤄진다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)). 이번 계약에서는 클라이언트 쪽 비활성화가 1차 방어, 서버 409 `thread_busy`가 다른 탭·경쟁 상황의 2차 방어가 된다(추론). 입력 필드 자체를 `disabled`로 만들면 포커스를 잃으므로 전송 버튼만 막고 입력은 유지하는 편이 접근성에 유리하다는 직접 출처는 찾지 못했다(insufficient data found — 추론으로만 제시).

## 3. 종료 이벤트 없이 끊긴 스트림 복구

- 참조 구현들의 합의: **서버는 클라이언트와 무관하게 끝까지 실행**하고 결과를 다시 읽을 수 있게 저장한다 ([Jason Laster](https://www.jasonlaster.com/posts/2026-04-25-chat-ui)). 이번 백엔드가 `GET /messages`의 `running` 플래그를 주는 구조는 이 모델의 "스냅샷 재조회" 변형이다. 토큰 재생(resumable stream, offset/Last-Event-ID)은 Redis 버퍼·이벤트 로그가 필요해 범위가 크다 ([TanStack AI Resumable Streams](https://tanstack.com/ai/latest/docs/resumable-streams/advanced); [Upstash](https://upstash.com/blog/resumable-llm-streams); [AI SDK Resume Streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams)).
- 실제 장애 사례: 서버는 응답을 완료·저장했는데 브라우저가 마지막 SSE 이벤트를 놓쳐 UI가 임시 응답에 멈추거나 "Stream interrupted"를 띄우는 문제가 보고된다 ([LibreChat PR #14402](https://github.com/danny-avila/LibreChat/pull/14402); [microsoft/simplechat#1379](https://github.com/microsoft/simplechat/issues/1379)). 즉 "done 없이 종료 = 실패"로 바로 표시하면 오탐이 된다.
- LibreChat PR #14402의 교훈(규모가 큰 앱이지만 원칙은 이식 가능):
  - 복구 소유권이 SSE 훅·폴링·캐시 갱신에 흩어지면 경쟁 상태가 생긴다 → **복구 조정자 하나**로 모은다.
  - 서버 이력은 대상 실행이 **종료 상태임이 확인된 뒤에만** 메시지 캐시에 반영한다. 오래된 스냅샷이 더 새로운 로컬 오류 턴을 덮어쓰지 않게 한다.
  - 재시도는 상한(그 PR은 9회·총 180초·시도당 30초)을 두고, 이력 요청에 `AbortSignal`을 넘겨 더 이상 유효하지 않으면 취소한다. 영구적 4xx는 즉시 중단.
  - 재시도 실패 시 focus/visibility/online 이벤트로 다시 깨운다.
- 이번 계약에 대입한 흐름(추론): 스트림 정상 종료(`done`) → 필요 시 GET으로 최종본 동기화. `error` → 오류 표시. 이벤트 없이 종료 또는 네트워크 오류 → 로컬 낙관적 메시지를 "확인 중" 상태로 두고 GET 재조회 → `running: true`면 간격을 두고 폴링(상한·abort 포함) → `running: false`가 되면 서버 이력으로 교체. 낙관적 사용자 메시지는 서버 이력에 같은 질문이 나타나면 서버 것으로 대체한다. 이벤트 id가 없으므로 순서·내용 기반 매칭 또는 서버가 돌려주는 메시지 id가 필요하다 — 이 매칭 기준은 이번 조사에서 확정적 출처를 찾지 못했다(insufficient data found).
- 15초 핑과 침묵 타이머: 서버 핑 간격보다 긴 침묵 타이머(예: 핑 5초 → 침묵 15초)를 두어 "응답 없이 매달린 연결"을 끊고 복구로 넘기는 설계가 있다. 핑 없는 가짜 스트림으로 테스트하면 침묵 타이머가 먼저 터진다는 점이 테스트로 드러났다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)). 이번 계약(15초 핑)이라면 침묵 타이머는 그보다 충분히 길게(예: 30~45초) 잡아야 한다(추론).

## 4. 테스트: MSW, Vitest/jsdom, Playwright

### 4.1 MSW
- MSW 2.0부터 `ReadableStream`을 응답 본문으로 쓸 수 있다 ([mswjs/msw Discussion #1769](https://github.com/mswjs/msw/discussions/1769); [MSW Streaming docs](https://mswjs.io/docs/http/mocking-responses/streaming)).
- MSW 2.12에 `sse()` 네임스페이스가 추가됐지만 **`EventSource` API 가로채기용**이고 Node.js에는 `EventSource`가 없어 브라우저 한정이다 ([MSW SSE docs](https://mswjs.io/docs/sse/); [MSW blog](https://mswjs.io/blog/server-sent-events-are-here)). fetch POST로 읽는 클라이언트에는 맞지 않으며, `http.post` + `ReadableStream` 본문이 정답이라는 실측 보고가 있다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)).
- MSW 3에서 `listen`의 `onUnhandledRequest`가 `onUnhandledFrame`으로 이름이 바뀌었다고 보고된다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright), 단일 출처 — 공식 마이그레이션 문서로 확인 필요).
- 권장 패턴은 **테스트가 제어하는 스트림**: `controlledStream()`이 `send(raw)`, `event(data)`, `close()`, `fail()`을 노출하고, 핸들러는 그 `stream`을 `new HttpResponse(stream, { headers: { 'content-type': 'text/event-stream' } })`로 반환한다. 이렇게 하면 이벤트를 두 조각으로 쪼개 보내기, 중간 UI 상태 단언, 도중 실패(부분 내용 유지 + 경고), unmount 시 `request.signal`의 abort 확인을 모두 결정적으로 테스트할 수 있다 ([javascript-testing.com](https://www.javascript-testing.com/advanced-mocking-service-isolation-patterns/external-service-simulation/mocking-server-sent-events-and-streaming-responses/)). `close()`만 하고 `done` 이벤트를 보내지 않으면 "종료 이벤트 없는 끊김" 시나리오가 된다(추론).
- `ReadableStream`의 `cancel()` 콜백으로 클라이언트 abort가 응답 본문까지 전달되는지 확인할 수 있다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)).
- 실제 서버 응답을 curl로 녹화해 픽스처로 두고 7글자 단위로 잘라 재생하면 실제 이벤트 경계가 임의로 잘리는 상황을 재현할 수 있다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)).

### 4.2 Vitest / jsdom
- jsdom은 `fetch`를 구현하지 않으며, Vitest jsdom 환경에서는 Node의 `fetch`/`ReadableStream`이 쓰인다 ([vitest Discussion #6428](https://github.com/vitest-dev/vitest/discussions/6428)). 이 realm 차이 때문에 위 1.5절의 `instanceof DOMException` 문제가 생긴다.
- 파서는 DOM 없이 순수 함수로 두고 "한 픽스처를 모든 바이트 위치에서 두 조각으로 잘라도 결과가 같다"는 테스트를 둔다 ([server-sent-events.com](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/parsing-sse-from-a-fetch-readablestream/)). 이 테스트는 버퍼 이월 코드를 지웠을 때 실패해야 의미가 있다 ([javascript-testing.com](https://www.javascript-testing.com/advanced-mocking-service-isolation-patterns/external-service-simulation/mocking-server-sent-events-and-streaming-responses/)).
- 폴링·침묵 타이머는 `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync()`로 검증한다. 비동기 제너레이터·프로미스 체인이 진행되려면 `Async` 변형이 필수다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)). 단, fake timers와 MSW 실제 스트림을 섞을 때의 상호작용은 이번 조사에서 확인하지 못했다.

### 4.3 Playwright
- `route.fulfill()`의 `body`는 `string | Buffer`라서 전체 본문이 한 번에 전달된다. 이벤트 사이에 대기를 둔 점진 전송은 현재 불가능하며, 스트리밍 fulfill은 2026-11 기준 열린 기능 요청이다 ([microsoft/playwright#44159](https://github.com/microsoft/playwright/issues/44159); [Halmurat T.](https://www.halmurattahir.com/blog/ai-testing/mock-llm-responses-playwright-ci/)). `route.fetch()` 후 fulfill도 응답을 끝까지 버퍼링한다 (같은 이슈의 triage 코멘트).
- 그래도 fetch 기반 클라이언트에서 한 번에 받은 SSE 본문은 정상 파싱되므로 최종 렌더·말풍선 분리·`done` 없는 종료 후 재조회는 `route.fulfill`로 검증 가능하다(추론; EventSource 재연결 문제는 fetch 클라이언트에 해당 없음).
- 응답하지 않고 route를 붙잡아 두면 "실행 중" 상태와 중지/abort(`requestfailed` + `net::ERR_ABORTED`)를 검증할 수 있고, `page.clock`으로 침묵 타이머를 빨리 감을 수 있다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)). 진짜 점진 전송 검증이 필요하면 테스트 옆에 작은 `node:http` 서버를 두고 `route.continue()`로 보내는 우회가 쓰인다 ([playwright#44159](https://github.com/microsoft/playwright/issues/44159); [QASkills](https://qaskills.sh/blog/playwright-mock-server-sent-events-stream)).
- 접근성 단언은 스크린샷 대신 `toMatchAriaSnapshot`과 live announcer 텍스트로 한다 ([Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright)).

## Key Takeaways

- POST 스트림은 `fetch` + `response.body.pipeThrough(new TextDecoderStream())`로 읽고, 파서는 `eventsource-parser`(의존성 1개, 재연결 정책 없음)를 쓰거나 스펙 알고리즘을 옮긴 자체 파서 + "모든 바이트 위치 분할" 테스트로 둔다. `@microsoft/fetch-event-source`는 자동 재시도·탭 숨김 재연결 기본값이 POST 재전송 위험을 만들고 2021년 이후 릴리스가 없어 이번 계약에 맞지 않는다.
- 파서는 CRLF·LF·단독 CR, 청크 끝 CR, 멀티바이트 문자, 주석(15초 핑), 다중 `data:` 줄, 종료되지 않은 마지막 이벤트 폐기를 모두 처리해야 한다. `!response.ok`(409 `thread_busy` 등)는 스트림 파싱 전에 분기한다.
- 취소는 `AbortController`로 하고 판별은 `err.name === 'AbortError'`(instanceof 금지 — jsdom realm 문제). 서버가 끝까지 실행하는 구조이므로 abort는 "중지"가 아니라 "구독 해제"로 다룬다.
- 메시지는 parts 목록(text / tool{call_id, status, summary})으로 모델링하면 "`tool_start`가 말풍선을 닫고 이후 토큰은 새 말풍선" 규칙과 `call_id` 짝짓기가 자연스럽다. 이전 메시지는 memo, 꼬리만 실시간 렌더, setState는 ~50ms/rAF로 묶는다.
- 자동 스크롤은 `stick` boolean + `ResizeObserver` + "위로 스크롤할 때만 해제" 규칙. 접근성은 `role="log"` + `aria-live="off"`, 별도 숨김 `role="status"`로 "생성 중 / 완료 / 중지 / 오류"만 안내한다.
- `done`/`error` 없이 끝난 스트림은 실패로 단정하지 말고 복구 조정자 하나가 GET 재조회 → `running` 동안 상한 있는 폴링(AbortSignal 포함) → 종료 확인 후에만 서버 이력으로 교체한다. 낙관적 메시지와 서버 이력의 매칭 기준(메시지 id 등)은 API 계약에서 정해야 한다.
- 단위·네트워크 테스트는 MSW `sse()`가 아니라 `http.post` + 테스트가 제어하는 `ReadableStream`(send / close / fail)으로 쪼갠 이벤트, 중간 상태, `done` 없는 종료, abort 전파를 검증한다. Playwright `route.fulfill`은 본문을 한 번에 보내므로 최종 상태·끊김 복구·중지(route 보류) 검증에 쓰고, 점진 렌더는 Vitest 층에서 맡긴다.

## Sources

1. [Parsing SSE from a Fetch ReadableStream — server-sent-events.com](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/parsing-sse-from-a-fetch-readablestream/) — 스펙 규칙, 청크 경계 버그 3종, 선형 파서, 바이트 분할 테스트
2. [Fetch-Based SSE Clients — server-sent-events.com](https://www.server-sent-events.com/frontend-consumption-client-patterns/fetch-based-sse-clients/) — EventSource 한계
3. [HTML Standard — Server-sent events (WHATWG)](https://html.spec.whatwg.org/multipage/server-sent-events.html) — 공식 파싱 알고리즘
4. [Using server-sent events — MDN](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events) — 이벤트 스트림 형식, 주석 줄의 keep-alive 용도
5. [How to Parse Server-Sent Events Correctly — BYOKchat](https://byok.pro/blog/parse-server-sent-events-correctly/) — 세 가지 줄 끝, 다중 data
6. [rexxars/eventsource-parser](https://github.com/rexxars/eventsource-parser/) — 파서 API, 스트림 변형, maxBufferSize, onComment
7. [@microsoft/fetch-event-source guide — Safeguard](https://safeguard.sh/resources/blog/fetch-event-source-sse-guide) — API, 재시도 의미, 유지보수 상태
8. [Azure/fetch-event-source](https://github.com/Azure/fetch-event-source) — 라이브러리 원본
9. [sindresorhus/parse-sse](https://github.com/sindresorhus/parse-sse) — 대안 파서
10. [Using readable streams — MDN](https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams) — AbortController로 스트림 취소
11. [Stream a Fetch Response — ZeroExp](https://zeroexp.dev/library/javascript-fetch-streaming) — 청크별 디코딩 시 문자 깨짐 실측
12. [Stop Generation — Frontend Patterns](https://frontendpatterns.dev/stop-generation) — 중지 버튼과 서버 중단의 분리
13. [15 Chat UI Best Practices — Jason Laster](https://www.jasonlaster.com/posts/2026-04-25-chat-ui) — 참조 구현 5개 공통 패턴 (memo+꼬리, DOM 스로틀, parts, 서버 완주)
14. [Streaming Chat UI in React: Auto-Scroll and Screen Readers — iocombats](https://iocombats.com/blogs/streaming-chat-ui-in-react-auto-scroll-and-screen-readers-done-right) — stick-to-bottom 훅, role=log + status 안내
15. [Accessible streaming AI for screen readers — generative-a11y](https://generativea11y.com/docs/screen-readers-and-streaming-ai) — 누적 텍스트 live region 안티패턴
16. [Streaming for assistive technology — Providia](https://providia.app/learn/streaming-ai-interfaces/streaming-for-assistive-technology) — 토큰 낭독 문제
17. [MUI X Chat — Performance / Scrolling](https://mui.com/x/react-chat/resources/performance/) — 목록·메시지 렌더 분리, 자동 스크롤 규칙
18. [LibreChat PR #14402](https://github.com/danny-avila/LibreChat/pull/14402) — 종료 이벤트 유실 복구, 단일 조정자, 제한 재시도
19. [AI SDK — Chatbot Resume Streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams) — 클라이언트 abort를 disconnect로 취급
20. [MSW — Streaming](https://mswjs.io/docs/http/mocking-responses/streaming) / [MSW — SSE](https://mswjs.io/docs/sse/) — ReadableStream 응답, sse()는 EventSource 전용
21. [Mock SSE and Streaming Responses — javascript-testing.com](https://www.javascript-testing.com/advanced-mocking-service-isolation-patterns/external-service-simulation/mocking-server-sent-events-and-streaming-responses/) — 테스트 제어 스트림, 분할·중간 상태·실패·abort 테스트
22. [Testing a Streaming AI UI — Mert Özen](https://www.mertozen.com/en/blog/streaming-ai-arayuzu-test-vitest-msw-playwright) — Vitest 5/jsdom/MSW 3/Playwright 1.65 실측, DOMException realm 문제, sse() 부적합, page.route·page.clock
23. [microsoft/playwright#44159](https://github.com/microsoft/playwright/issues/44159) — route.fulfill 스트리밍 불가, 열린 기능 요청

## Methodology

Searched 14 queries (12개 주제 질의 + 429 재시도 2건) on each adapter. Adapters used: adapter-exa (`/search` type auto, numResults 8; `/contents`로 12개 URL 본문 읽기), adapter-firecrawl (`/v1/search` limit 8). Adapters failed: ⚠️ adapter-firecrawl: rate limit exceeded (HTTP 429, 3회 재시도 후) — 질의 2(fetch-event-source vs eventsource-parser), 6(접근성), 6 재시도에서만 발생, 해당 질의는 Exa 결과로 대체.
Sub-questions investigated: (1) fetch + ReadableStream으로 POST SSE 읽기, 파서 선택, WHATWG 규칙, 취소·디코딩 (2) 스트리밍 대화 UI 렌더링·도구 상태·말풍선 분리·자동 스크롤·접근성·입력 비활성화 (3) 종료 이벤트 없는 끊김 복구·재조회·폴링·낙관적 메시지 조정 (4) MSW 스트리밍 모킹, Vitest/jsdom, Playwright 테스트.
Sources analyzed: 검색 결과 약 150건(중복 포함) 중 12개 본문을 깊게 읽음. 간극: 낙관적 메시지와 서버 이력의 매칭 기준, 입력 필드 vs 전송 버튼 비활성화의 접근성 근거, fake timers와 MSW 스트림 병용은 확정 출처를 찾지 못함. MSW 3의 `onUnhandledFrame` 이름 변경은 단일 출처라 공식 문서 확인이 필요하다. 웹에서 가져온 내용은 데이터로만 다뤘다.
