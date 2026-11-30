# frontend-shell-upload 배경 조사: Research Report
*Generated: 2026-11-27 | Sources: 15 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

## Executive Summary

FastAPI 0.165는 `app.frontend("/", directory="dist", fallback="index.html")`로 Vite 빌드 결과를 직접 제공한다. API 경로가 항상 우선이고, 대체 응답(`index.html`)은 HTML을 받는 GET·HEAD 요청에만 쓴다 ([FastAPI Frontend](https://fastapi.tiangolo.com/tutorial/frontend/)). 저장소의 잠금 버전(0.165.0)에 이 기능이 있음을 로컬에서 확인했다. FastAPI는 OpenAPI 3.1 문서를 만들므로 생성기도 3.1을 지원해야 한다. 공식 문서는 Hey API를 예로 들고 ([FastAPI Generating SDKs](https://fastapi.tiangolo.com/advanced/generate-clients/)), `openapi-typescript`와 `openapi-fetch` 조합은 약 6 kB의 얇은 타입 안전 fetch 래퍼다 ([openapi-fetch](https://openapi-ts.dev/openapi-fetch/)). 모바일에서는 `<input type="file" accept="image/*" capture="environment">`가 모든 플랫폼에서 동작하고, 카메라를 선호한다는 힌트를 줄 수 있다 ([web.dev](https://web.dev/articles/media-capturing-images)). FastAPI에는 `fastapi.sse.EventSourceResponse`가 내장돼 있고 ([FastAPI SSE](https://fastapi.tiangolo.com/reference/sse/)), MSW는 `msw/sse`로 브라우저에서 SSE를 모의할 수 있다 ([MSW SSE](https://mswjs.io/docs/sse/)).

## 1. FastAPI에서 SPA 제공과 개발 프록시

- `app.frontend()`는 일반 경로가 맞지 않을 때만 정적 파일을 찾는다. 없는 JS·CSS는 404를 돌려주고, POST 같은 다른 메서드도 대체 응답 대신 404를 돌려준다 ([FastAPI Frontend](https://fastapi.tiangolo.com/tutorial/frontend/)). 같은 내용을 다룬 블로그도 있다 ([rabinarayanpatra](https://www.rabinarayanpatra.com/blogs/serve-react-spa-fastapi-app-frontend)).
- Vite와 FastAPI를 한 저장소에 두고 개발 중에는 `/api`를 Vite 프록시로 넘기는 구성이 흔하다 ([sharmaprakash](https://www.sharmaprakash.com.np/technical), [lightbridge](https://design-patterns-lightbridge.netlify.app/contents/repo-architect/monorepos_reactvite_fastapi.html)).
- Vite 개발 서버에서 SSE를 프록시할 때 버퍼링 문제를 다룬 토론이 있다 ([vite #10851](https://github.com/vitejs/vite/discussions/10851)). 본문은 읽지 않았고 미검증이다.

## 2. OpenAPI에서 TypeScript 클라이언트 만들기

- FastAPI는 OpenAPI 3.1을 내보낸다. 공식 가이드는 `npx @hey-api/openapi-ts -i http://localhost:8000/openapi.json -o src/client`를 예로 든다 ([FastAPI](https://fastapi.tiangolo.com/advanced/generate-clients/)).
- `openapi-typescript`로 타입(`paths`)만 만들고 `openapi-fetch`로 호출하는 방식이다. 경로·파라미터·본문·응답이 모두 타입 검사되고, 런타임 크기는 약 6 kB다 ([openapi-fetch](https://openapi-ts.dev/openapi-fetch/)).
- 생성기 비교 글이 여럿 있다(Kubb, Orval, Hey API, openapi-typescript) ([Kubb 비교](https://kubb.dev/docs/5.x/introduction/comparison.md), [DEV](https://dev.to/necoz/)). 의견 글이라 근거로는 약하다.

## 3. 모바일 사진 촬영과 업로드

- `accept="image/*"` 파일 입력은 iOS와 Android에서 촬영과 앨범 선택을 함께 제공한다. `capture="environment"`는 후면 카메라를 선호한다는 힌트다 ([web.dev](https://web.dev/articles/media-capturing-images)).
- 휴대폰 사진은 5~12 MB에 이르므로 업로드 전에 캔버스로 줄이는 사례가 많다 ([filestack](https://blog.filestack.com/upload-jpg-file-mobile-traps/), [codegenes](https://www.codegenes.net/blog/mobile-safari-image-upload-and-their-sizes/)).
- iPhone은 HEIC로 저장할 수 있어, 서버가 JPEG만 받으면 문제가 된다 ([itnext](https://itnext.io/tackling-iphone-or-ipad-images-support-in-browser-8e3e64e9aaa)). 브라우저가 파일 입력으로 넘길 때 JPEG로 바꾸는지는 브라우저 설정에 따라 다르며, 이 조사로는 확인하지 못했다.

## 4. SSE 구독

- FastAPI의 `EventSourceResponse`는 `yield`로 이벤트를 보내고, `ServerSentEvent`로 `event`·`id`·`retry`를 정한다 ([FastAPI SSE](https://fastapi.tiangolo.com/reference/sse/)).
- 브라우저 `EventSource`는 끊기면 자동으로 다시 연결하고 단방향이다 ([web.dev](https://web.dev/articles/eventsource-basics)). 사용자 정의 헤더는 보낼 수 없지만, 이 파일럿은 인증이 없어 문제가 되지 않는다(추론).
- 자동 재연결을 감싼 React 훅 예시가 있다 ([reactuse](https://reactuse.com/blog/react-useeventsource-hook/)).

## 5. 백엔드 전 API 모의

- MSW는 Vite와 통합하는 가이드가 있다 ([MSW Vite](https://mswjs.io/guides/integrations/vite)). `msw/sse` 네임스페이스로 SSE를 모의하지만 Node에서는 `EventSource`가 없어 브라우저에서만 된다 ([MSW SSE](https://mswjs.io/docs/sse/)).

## Key Takeaways

- 정적 제공은 `app.frontend()` 한 줄이면 된다. 백엔드 쪽 변경은 `main.py` 한 곳이라 T2와 충돌이 작다.
- API 클라이언트는 `openapi-typescript` + `openapi-fetch`가 가장 가볍다. 생성 입력은 실행 중인 서버가 아니라, 백엔드에서 `create_app().openapi()`를 파일로 뽑아 쓰면 오프라인에서도 재현할 수 있다(추론).
- 업로드 입력은 `accept="image/*" capture="environment"`로 둔다. 리사이즈와 HEIC 처리는 업로드 API(T3)의 이미지 검증 규칙과 함께 정해야 한다.
- 처리 상태 갱신은 `EventSource`로 충분하다. 대화 스트림(POST)은 화면 ③(T7)의 범위다.
- T3 전에 화면을 완성하려면 MSW로 업로드 응답과 SSE를 모의할 수 있다. 다만 모의 응답의 모양은 T3의 실제 API와 어긋날 위험이 있다.

## Sources

1. [Frontend — FastAPI](https://fastapi.tiangolo.com/tutorial/frontend/) — `app.frontend()`, 대체 응답 규칙
2. [Generating SDKs — FastAPI](https://fastapi.tiangolo.com/advanced/generate-clients/) — OpenAPI 3.1, Hey API
3. [Server-Sent Events — FastAPI](https://fastapi.tiangolo.com/reference/sse/) — `EventSourceResponse`
4. [openapi-fetch](https://openapi-ts.dev/openapi-fetch/) — 타입 안전 fetch 클라이언트
5. [Capturing an image from the user — web.dev](https://web.dev/articles/media-capturing-images) — `accept`·`capture`
6. [Stream updates with server-sent events — web.dev](https://web.dev/articles/eventsource-basics) — SSE 기본
7. [Mocking Server-Sent Events — MSW](https://mswjs.io/docs/sse/) — `msw/sse`
8. [Vite — MSW](https://mswjs.io/guides/integrations/vite) — Vite 통합
9. [Serve a React SPA from FastAPI — rabinarayanpatra](https://www.rabinarayanpatra.com/blogs/serve-react-spa-fastapi-app-frontend)
10. [Vite + React SPA inside a uv monorepo — sharmaprakash](https://www.sharmaprakash.com.np/technical)
11. [Upload JPG Files on Mobile — filestack](https://blog.filestack.com/upload-jpg-file-mobile-traps/) — 카메라 파일 크기
12. [Mobile Safari Image Upload — codegenes](https://www.codegenes.net/blog/mobile-safari-image-upload-and-their-sizes/)
13. [Tackling iPhone images — itnext](https://itnext.io/tackling-iphone-or-ipad-images-support-in-browser-8e3e64e9aaa) — HEIC
14. [vite discussion #10851](https://github.com/vitejs/vite/discussions/10851) — 개발 서버 SSE (미검증)
15. [Kubb comparison](https://kubb.dev/docs/5.x/introduction/comparison.md) — 생성기 비교

## Methodology

검색 쿼리 5개를 어댑터 2개(Exa `/search`, Firecrawl `/v1/search`)로 실행했고 실패한 어댑터는 없었다. 하위 질문: SPA 제공과 프록시, OpenAPI 클라이언트 생성, 모바일 촬영 업로드, SSE 구독, API 모의. Exa `/contents`로 공식 문서 7개를 정독했다. 저장소의 FastAPI 0.165.0에 `FastAPI.frontend`와 `fastapi.sse`가 있음을 로컬에서 확인했다. HEIC 처리와 Vite SSE 프록시 버퍼링은 근거가 부족하다.
