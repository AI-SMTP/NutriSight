# 사진 업로드·분석 작업 실행기·SSE (photo-pipeline): Research Report
*Generated: 2026-11-28 | Sources: 14 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

## Executive Summary
FastAPI 0.135부터 `fastapi.sse.EventSourceResponse`가 내장돼 15초 keep-alive 주석, `Cache-Control: no-cache`, `X-Accel-Buffering: no`를 기본 처리하고 `Last-Event-ID` 헤더로 재개하는 패턴을 공식 문서가 제시한다 ([FastAPI SSE](https://fastapi.tiangolo.com/tutorial/server-sent-events/)). 재연결 시 누락 이벤트를 메우려면 단조 증가 시퀀스로 이벤트를 보존하고 재생해야 하며, 보존 범위를 넘으면 전체 상태를 다시 받게 하는 `resync`가 표준적인 대안이다 ([codepack](https://codepack.xyz/posts/server-sent-events-production-last-event-id-heartbeats.html)). 업로드는 클라이언트가 준 이름·Content-Type을 믿지 말고, 요청 크기 상한을 읽기 전에 걸고, Pillow로 내용을 검증하고(가능하면 재인코딩), 서버가 만든 이름으로 저장하는 다층 방어가 권장된다 ([SXZ](https://sxz.io/secure-file-uploads-fastapi-python-tutorial/)). 프로세스 하나 안의 작업 실행기는 SQLite 상태 열을 진실 원천으로 두고, 기동 시 `processing`에 멈춘 행을 복구(재대기 또는 실패 처리)하는 것이 공통 패턴이다 ([qler](https://github.com/gabu-quest/qler), [OpenViking #4303](https://github.com/volcengine/OpenViking/issues/4303)).

## 1. SSE 스트림 (구독·재연결·하트비트)
- FastAPI 내장 `EventSourceResponse`: `yield`로 이벤트를 내보내고 `ServerSentEvent(data, event, id, retry, comment)`로 필드를 지정한다. 15초 keep-alive와 프록시 버퍼링 방지 헤더를 자동으로 넣는다 ([FastAPI SSE](https://fastapi.tiangolo.com/tutorial/server-sent-events/), [FastAPI SSE reference](https://fastapi.tiangolo.com/reference/sse/)).
- `Last-Event-ID`는 브라우저가 자동 재연결 때 보내는 "힌트"일 뿐이고, 서버가 시퀀스 기반 재생을 구현해야 의미가 있다. 프로세스 메모리 목록에서 재생하면 재기동 시 무의미해진다고 지적한다 ([codepack](https://codepack.xyz/posts/server-sent-events-production-last-event-id-heartbeats.html), [dev.to replay-then-tail](https://dev.to/akshatsoni26/5-minute-ai-jobs-and-closed-tabs-why-we-built-replay-then-tail-sse-2fn1)).
- 재생 범위를 넘는 오래된 커서에는 전체 스냅샷을 담은 `resync` 이벤트를 보내고, 화면 렌더링은 시퀀스 번호로 멱등하게 만든다 ([codepack](https://codepack.xyz/posts/server-sent-events-production-last-event-id-heartbeats.html)).
- 비 200 응답이나 잘못된 Content-Type이면 브라우저는 재연결을 영구 중단한다. 과부하 시 503을 돌려주면 스트림이 죽는다 ([codepack](https://codepack.xyz/posts/server-sent-events-production-last-event-id-heartbeats.html)).
- 클라이언트가 떠나면 제너레이터가 `CancelledError`를 받으므로 구독·커서는 `finally`에서 해제한다. 해제하지 않으면 끊긴 연결이 계속 자원을 쓴다 ([codepack](https://codepack.xyz/posts/server-sent-events-production-last-event-id-heartbeats.html), [sse-starlette README](https://github.com/sysid/sse-starlette/blob/main/README.md)).
- sse-starlette는 `ping`, `send_timeout`, 협조적 종료(`shutdown_event`·`shutdown_grace_period`)를 제공한다. 서버 종료 시 기본은 제너레이터 즉시 취소다 ([sse-starlette README](https://github.com/sysid/sse-starlette/blob/main/README.md), [aegra commit](https://github.com/aegra/aegra/commit/bb970708354cdc1f12a66610c2dca6dd982f9a47)).

## 2. 이미지 업로드 검증과 저장
- OWASP 인용: Content-Type은 사용자가 정하므로 신뢰할 수 없다. 확장자도 라벨일 뿐이다. 매직 바이트는 첫 관문이고, Pillow로 실제로 열어 보는 것이 다음 관문이다 ([SXZ](https://sxz.io/secure-file-uploads-fastapi-python-tutorial/)).
- 크기 검사는 읽은 뒤가 아니라 읽기 전에(요청 본문 상한 또는 청크 단위 누적) 해야 한다. `Content-Length`로 사전 거절할 수 있으나 신뢰할 수 없어 스트리밍 누적 검사가 필요하다 ([SXZ](https://sxz.io/secure-file-uploads-fastapi-python-tutorial/), [FastAPI discussion #11750](https://github.com/fastapi/fastapi/discussions/11750), [PyInns](https://www.pyinns.com/python/web-development/fastapi-file-upload-uploadfile-validation-2026)).
- 작은 파일이 거대한 픽셀 수로 메모리를 폭발시키는 decompression bomb을 막으려면 `Image.MAX_IMAGE_PIXELS`를 유지하고, 디코딩은 이벤트 루프 밖(스레드)에서 한다. EXIF 방향을 적용하지 않고 메타데이터만 지우면 사진이 돌아간다 ([SXZ](https://sxz.io/secure-file-uploads-fastapi-python-tutorial/), [Pillow guide](https://pillowpython.com/guides/image-uploads-django-flask-fastapi/)).
- 파일명은 서버가 만든 이름(UUID)으로 저장하고 원래 이름은 표시용으로만 둔다. 업로드 폴더를 정적 파일로 그대로 서빙하지 않는다 ([Telusko](https://docs.telusko.com/docs/fastapi/files-forms-and-background-tasks/uploading-single-and-multiple-files), [SXZ](https://sxz.io/secure-file-uploads-fastapi-python-tutorial/)).

## 3. 프로세스 안 작업 실행기와 재기동 복구
- SQLite 한 파일과 프로세스 하나로 동작하는 asyncio 작업 큐들이 공통으로 "DB 상태 열이 진실 원천, 기동 시 복구"를 쓴다 ([errand](https://github.com/RverseHQ/errand), [qler](https://github.com/gabu-quest/qler), [sqliteforum](https://www.sqliteforum.com/p/building-durable-job-queues-with)).
- 실제 장애 사례: 충돌로 `processing`에 남은 행이 재기동 후에도 풀리지 않아 큐가 영구 정지했다. 기동 시 소유 작업이 없는 `processing` 행은 재대기시켜야 한다고 정리한다 ([OpenViking #4303](https://github.com/volcengine/OpenViking/issues/4303)).
- 리스(lease)·가시성 타임아웃은 다중 워커용이다. 워커가 한 프로세스뿐이면 "기동 시 전부 복구"로 충분하다 ([drydock #23](https://github.com/NilsR0711/drydock/issues/23)).

## 4. 처리 상태 전이와 재시도의 멱등성
- 업로드를 상태 머신(pending → processing → done/failed)으로 다루고, 재시도는 별도 경로가 아니라 같은 경로로 되돌리는 방식(failed → pending)이 단순하다 ([C# Corner drill](https://www.c-sharpcorner.com/article/system-design-drill-day-17-file-uploads-and-image-pipelines), [Spooled docs](https://spooled.cloud/docs/jobs/)).
- 재시도가 중복 작업을 만들지 않도록 작업 식별자를 안정적으로 두고(예: 사진 ID), 이미 처리 중이면 새로 시작하지 않는다 ([Deep-Image](https://deep-image.ai/blog/idempotent-image-processing-apis-resilient-workflows/), [refind durable workflow](https://github.com/tanay-787/refind/blob/fa5b4ea2/.docs/durable-workflow-job.md)).
- 실패 항목에 재시도 가능 여부를 함께 기록하면 화면에서 재시도 버튼을 보일지 정할 수 있다 ([ImageStep](https://imagestep.dev/docs/jobs)).

## Key Takeaways
- SSE는 FastAPI 내장 `EventSourceResponse`로 충분하다(새 의존성 불필요). 파일럿은 한 프로세스·재기동 드묾이므로, 메모리 재생 대신 "재연결하면 화면이 REST로 다시 조회"하는 방식이 가장 단순하다. T4가 정한 큐 넘침 → 스트림 종료 → 재조회 계약과도 맞는다.
- 업로드는 크기 상한을 읽는 중에 걸고, Pillow `verify()` 후 다시 열어 형식을 확인하고, 서버가 만든 경로에 저장한다. 디코딩은 스레드에서 한다.
- 분석 작업 실행기는 DB의 사진 상태를 진실 원천으로 두고, 기동 시 `processing`(과 미처리 `uploaded`)을 복구한다.
- 재시도는 failed → 대기로 되돌리는 같은 경로로 처리하고, 같은 사진이 이미 대기·처리 중이면 중복 실행하지 않는다.

## Sources
1. [FastAPI — Server-Sent Events](https://fastapi.tiangolo.com/tutorial/server-sent-events/) — 내장 EventSourceResponse, Last-Event-ID, keep-alive
2. [FastAPI — SSE reference](https://fastapi.tiangolo.com/reference/sse/) — ServerSentEvent 필드
3. [SSE in Production (codepack)](https://codepack.xyz/posts/server-sent-events-production-last-event-id-heartbeats.html) — 재생·resync·프록시 버퍼링
4. [Replay-Then-Tail SSE (dev.to)](https://dev.to/akshatsoni26/5-minute-ai-jobs-and-closed-tabs-why-we-built-replay-then-tail-sse-2fn1) — 재연결 재생 사례
5. [sse-starlette README](https://github.com/sysid/sse-starlette/blob/main/README.md) — ping, send_timeout, 협조적 종료
6. [aegra commit bb97070](https://github.com/aegra/aegra/commit/bb970708354cdc1f12a66610c2dca6dd982f9a47) — keepalive·끊김 처리 이전 사례
7. [Secure File Uploads in FastAPI (SXZ)](https://sxz.io/secure-file-uploads-fastapi-python-tutorial/) — 다층 업로드 방어
8. [FastAPI discussion #11750](https://github.com/fastapi/fastapi/discussions/11750) — 업로드 크기 제한
9. [Pillow image uploads guide](https://pillowpython.com/guides/image-uploads-django-flask-fastapi/) — Pillow 검증
10. [qler](https://github.com/gabu-quest/qler) — asyncio·SQLite 작업 큐, 기동 복구
11. [OpenViking #4303](https://github.com/volcengine/OpenViking/issues/4303) — processing 고아 행 장애
12. [Building Durable Job Queues with SQLite](https://www.sqliteforum.com/p/building-durable-job-queues-with) — 원자적 claim·재시도
13. [System Design Drill Day 17](https://www.c-sharpcorner.com/article/system-design-drill-day-17-file-uploads-and-image-pipelines) — 업로드 상태 머신
14. [Idempotent Image APIs (Deep-Image)](https://deep-image.ai/blog/idempotent-image-processing-apis-resilient-workflows/) — 재시도 멱등성

## Methodology
하위 질문 5개(업로드 검증, SSE 재연결·하트비트, 인프로세스 작업 실행기 복구, sse-starlette 끊김 처리, 처리 상태 전이·멱등성)를 adapter-exa(`/search`, auto)와 adapter-firecrawl(`/v1/search`)로 각각 검색했다. adapter-exa `/contents`로 6개 출처 본문을 읽었다. 실패한 어댑터는 없다.
