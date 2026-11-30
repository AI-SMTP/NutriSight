# 의사 화면 대시보드·처리 상태 화면: 리서치 보고서
*Generated: 2026-11-29 | Sources: 14 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

질의: React + TanStack Query에서 SSE(EventSource) 이벤트로 쿼리 무효화·재연결 시 재조회 패턴, 낙관적 잠금 카드 편집 UI, 의료진용 환자 대시보드 구성 선례.

## Executive Summary
SSE 이벤트는 "데이터"가 아니라 "다시 읽으라는 신호"로 다루고, 이벤트 종류를 다시 읽을 자원으로 바꾸는 순수 함수(무효화 라우터)를 한 곳에 두는 구성이 널리 쓰인다. 재연결 때 놓친 이벤트는 `Last-Event-ID` 재생이 없으면 복구되지 않으므로, 재연결마다 관련 자원을 한 번 다시 읽는 방식이 단순하고 안전하다. 낙관적 잠금 편집은 화면이 마지막으로 읽은 `updated_at`을 들고 있다가 저장 때 보내고, 409를 받으면 "변경됨 → 최신 다시 읽기" 대화를 띄우되 사용자의 미저장 입력을 잃지 않게 하는 것이 기본 패턴이다. 의료 AI 화면은 AI 제안과 사람이 확정한 값을 시각적으로 구분하고, 확정 전 수정·거절 경로를 늘 열어 두는 것을 권한다. 작업 상태 화면은 대기·실행·성공·실패·재시도 상태를 명시적으로 이름 붙이고, 실패 원인과 자동 재시도 횟수를 보여 주는 것이 핵심이다.

## 1. SSE 구독과 재조회
- 백엔드 이벤트 → 무효화 라우터 → 해당 뷰 재조회의 단방향 흐름. 라우터는 이벤트 종류별 핸들러 맵을 `Record<EventType, Handler>`로 타입을 걸어, 새 이벤트 종류가 추가되면 컴파일 오류가 나게 한다 ([JobCtrl Realtime](https://jobctrl.dev/architecture/frontend/realtime)).
- 이벤트 페이로드만으로 정확한 패치가 가능할 때만 캐시를 직접 고치고, 목록 구성·집계가 바뀔 수 있으면 다시 읽는다 ([JobCtrl Realtime](https://jobctrl.dev/architecture/frontend/realtime), [frontendcache.com](https://frontendcache.com/cache-invalidation-server-synchronization/realtime-cache-synchronization/)).
- 연결 상태(`connecting | open | closed`)를 화면 셸에 노출하고, 오래 끊기면 "연결 끊김 — 다시 연결되면 새로 읽습니다" 배너를 띄운다. 첫 연결과 재연결 때마다 활성 쿼리를 다시 읽는다 ([JobCtrl Realtime](https://jobctrl.dev/architecture/frontend/realtime)).
- 재연결 자체는 쉽지만 끊긴 동안의 이벤트 복구는 서버의 `id` + `Last-Event-ID` 재생이 있어야 한다 ([DEV: Resumable SSE](https://dev.to/mwmdgmb/your-sse-connection-dropped-now-what-building-resumable-server-sent-events-in-javascript-3g95), [Stack Overflow](https://stackoverflow.com/questions/58335110/some-of-server-sent-events-lost-while-eventsource-reconnecting)). 재생이 없는 서버라면 재연결 시 재조회가 대안이다(추론).
- 라이브러리 없이 외부 구독을 React에 연결할 때는 `useSyncExternalStore`가 공식 경로다. `getSnapshot`은 변경이 없으면 같은 값을 돌려줘야 한다 ([react.dev](https://react.dev/reference/react/useSyncExternalStore)).

## 2. 낙관적 잠금 편집 UI
- 편집 화면은 읽을 때 받은 `version`/`updated_at`을 숨은 상태로 들고 있다가 저장 때 보낸다. 서버만이 일치 여부를 판정한다 ([AppMaster](https://appmaster.io/blog/optimistic-locking-busy-admin-tools), [Aporeon](https://aporeon.com/drills/stale-form-data-and-concurrency-conflicts)).
- 충돌 UI 패턴: (1) 짧은 편집은 "다른 곳에서 바뀌었습니다. 최신으로 다시 읽기" 차단 대화 + 내 입력 보존, (2) 중요한 레코드는 "내 수정 / 현재 값 / 바뀐 항목" 비교 화면 ([AppMaster](https://appmaster.io/blog/optimistic-locking-busy-admin-tools), [Aalto OpenCS](https://opencs.aalto.fi/en/courses/web-software-development/part-4/6-pending-mutations-and-conflict-feedback)).
- `updated_at`은 정밀도·시계 차이 문제가 있어 정수 버전이 더 견고하다는 의견이 있다 ([AppMaster](https://appmaster.io/blog/optimistic-locking-busy-admin-tools)). 단일 프로세스·단일 DB에서는 영향이 작다(추론).

## 3. 의료 AI 제안 검토 화면
- 사람이 AI 출력을 검토·승인·수정한 뒤에만 반영하는 구조가 기본이며, 자동화 편향을 줄이려면 제안과 확정 값을 구분하고 근거를 함께 보여 준다 ([Curate AI](https://curatepartners.ai/blog/human-in-the-loop-clinical-decision-support), [Finni Health](https://www.finnihealth.com/resources/glossary/human-in-the-loop-review)).
- 의료 Human-AI 인터페이스 설계 패턴 연구는 정보 흐름 관리와 편향 완화를 핵심 축으로 든다 ([arXiv 2507.12721](https://arxiv.org/html/2507.12721v2)). 단일 출처 수준의 일반론이라 구체 UI 규칙으로 쓰기엔 근거가 약하다.

## 4. 병원 영양 대시보드 선례
- 호주 NSW의 Nutrition Dashboard는 환자별 주문·섭취 추이를 보여 주고 사용자 설정 임계값으로 영양 위험을 분류한다 ([PMC12401800](https://pmc.ncbi.nlm.nih.gov/articles/PMC12401800/), [HETI 보고서](https://www.heti.nsw.gov.au/__data/assets/pdf_file/0019/703009/FISHER,-Erin-Final-report.pdf)).
- 같은 연구진의 2026년 인터뷰 연구는 기술 기능보다 배식 직원과 영양사의 협업, 데이터가 환자 관리에 쓰이는 것이 보이는 점이 도입 성패를 가른다고 보고한다 ([PMC13366763](https://pmc.ncbi.nlm.nih.gov/articles/PMC13366763/)).
- 식전·식후 식판 사진으로 섭취를 추정하는 상용 사례도 있다 ([Skeal](https://www.skeal.co/en/hospitals-clinics/)).

## 5. 처리 상태·재시도 화면
- 상태를 명시적으로 이름 붙인다(대기·실행·성공·실패·재시도). 실패는 사용자 오류와 시스템 오류를 구분해 원인과 다음 행동을 보여 준다 ([LogRocket](https://blog.logrocket.com/ux-design/ui-patterns-for-async-workflows-background-jobs-and-data-pipelines/), [AppMaster: progress UI](https://appmaster.io/blog/background-tasks-progress-ui)).
- 자동 재시도가 있으면 시도 횟수와 시점을 보여 줘야 "멈춘 것처럼" 보이지 않는다. 여러 항목 중 일부만 실패하면 성공·실패 수를 나눠 보여 준다 ([LogRocket](https://blog.logrocket.com/ux-design/ui-patterns-for-async-workflows-background-jobs-and-data-pipelines/)).
- 새로 고침·연결 끊김 뒤 돌아왔을 때 최신 상태를 복원하는지 테스트해야 한다 ([LogRocket](https://blog.logrocket.com/ux-design/ui-patterns-for-async-workflows-background-jobs-and-data-pipelines/)).

## Key Takeaways
- SSE 이벤트는 재조회 신호로만 쓰고, 이벤트 종류 → 다시 읽을 자원 매핑을 타입이 걸린 순수 함수 한 곳에 둔다. 재연결 때마다 화면의 자원을 한 번 다시 읽는다.
- 서버 상태 라이브러리를 새로 들이지 않아도 `useSyncExternalStore`나 기존 훅 패턴으로 충분하다.
- 카드 편집은 읽은 `updated_at`을 저장 때 보내고, 409는 "최신 다시 읽기" 대화 + 미저장 입력 보존으로 처리한다.
- AI 추천 항목과 사람이 바꾼 항목을 구분해 보여 주고, 확정 전 수정 경로를 둔다.
- 처리 상태 화면은 상태·단계·오류 원인·재시도 횟수를 그대로 보여 주고, 실패 사진에만 재시도 버튼을 둔다.

## Sources
1. [JobCtrl — Realtime SSE Consumer Architecture](https://jobctrl.dev/architecture/frontend/realtime) — 무효화 라우터, 연결 상태 표시, 재연결 처리
2. [DEV — Resumable Server-Sent Events](https://dev.to/mwmdgmb/your-sse-connection-dropped-now-what-building-resumable-server-sent-events-in-javascript-3g95) — 재연결과 이벤트 복구의 차이
3. [Stack Overflow — events lost while reconnecting](https://stackoverflow.com/questions/58335110/some-of-server-sent-events-lost-while-eventsource-reconnecting) — 재연결 중 이벤트 유실
4. [frontendcache.com — Realtime cache synchronization](https://frontendcache.com/cache-invalidation-server-synchronization/realtime-cache-synchronization/) — 표적 무효화
5. [react.dev — useSyncExternalStore](https://react.dev/reference/react/useSyncExternalStore) — 외부 구독 공식 API
6. [AppMaster — Optimistic locking for admin tools](https://appmaster.io/blog/optimistic-locking-busy-admin-tools) — 충돌 UI 패턴
7. [Aporeon — Stale form data and concurrency conflicts](https://aporeon.com/drills/stale-form-data-and-concurrency-conflicts) — 동시성 토큰과 충돌 응답
8. [Aalto OpenCS — Pending mutations and conflict feedback](https://opencs.aalto.fi/en/courses/web-software-development/part-4/6-pending-mutations-and-conflict-feedback) — 충돌 피드백
9. [Curate AI — HITL clinical decision support](https://curatepartners.ai/blog/human-in-the-loop-clinical-decision-support) — 자동화 편향 완화
10. [Finni Health — HITL review](https://www.finnihealth.com/resources/glossary/human-in-the-loop-review) — 의미 있는 검토 요건
11. [arXiv 2507.12721 — Design Patterns of Human-AI Interfaces in Healthcare](https://arxiv.org/html/2507.12721v2) — 의료 Human-AI 설계 패턴
12. [PMC12401800 — Nutrition dashboard threshold modelling](https://pmc.ncbi.nlm.nih.gov/articles/PMC12401800/) — 섭취 임계값과 영양 위험 분류
13. [PMC13366763 — Staff experiences of nutrition dashboard](https://pmc.ncbi.nlm.nih.gov/articles/PMC13366763/) — 도입 조건
14. [LogRocket — UI patterns for async workflows](https://blog.logrocket.com/ux-design/ui-patterns-for-async-workflows-background-jobs-and-data-pipelines/) — 작업 상태·실패·재시도 UI

## Methodology
Searched 6 queries (Exa auto + Firecrawl search, 각 8건). Adapters used: adapter-exa, adapter-firecrawl. Adapters failed: 없음.
Sub-questions investigated: SSE 재조회·재연결, React 외부 구독, 낙관적 잠금 충돌 UI, 의료 AI 검토 UI, 병원 영양 대시보드, 작업 상태·재시도 UI. Sources analyzed: 14 (Exa /contents 본문 정독 7건).
