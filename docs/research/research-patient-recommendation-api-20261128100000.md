# patient-recommendation-api 배경 조사: Research Report
*Generated: 2026-11-28 | Sources: 14 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

## Executive Summary

AI가 만든 추천을 사람이 확정하는 흐름은 "초안을 만들고 사람이 확정한다"(draft gate)나 "지정된 자격자가 승인해야 한다"(mandatory review) 단계로 설계하는 것이 일반적이다. 임상·안전 영역은 후자에 속한다 ([Microsoft ai-agent-runbooks](https://github.com/microsoft/ai-agent-runbooks/blob/main/02-patterns/Human-in-the-Loop-Review-and-Approval/Human-in-the-Loop-Review-and-Approval.md)). 검토자는 근거와 바뀐 부분을 한 화면에서 보고, 수정과 승인을 한 동작으로 할 수 있어야 한다. 그렇지 않으면 읽지 않고 승인하는 기록만 남는다 ([Connect by JBRH](https://connectbyjbrh.com/docs/technology/human-in-the-loop/)). 같은 자원을 여러 사람이 고칠 수 있는 API는 읽을 때 버전을 주고, 쓸 때 그 버전을 돌려받아 `UPDATE ... WHERE version = ?`처럼 원자적으로 비교한다. 어긋나면 `412`(If-Match 헤더) 또는 `409`(본문 버전)로 거절한다 ([Engineer Atlas](https://www.engineer-atlas.dev/apis/learn/optimistic-concurrency), [MDN 412](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/412)). FastAPI는 `await`를 지원하지 않는 DB 라이브러리(표준 `sqlite3` 포함)를 쓰는 경로 함수를 `def`로 선언하라고 안내한다 ([FastAPI async](https://fastapi.tiangolo.com/async/)).

## 1. 사람이 확정하는 AI 추천 (human-in-the-loop)

- 결과가 틀렸을 때의 비용에 따라 네 단계(알림·확인·초안·필수 검토)를 고른다. 임상·법률·안전 영역은 "지정된 역할이 승인"하는 필수 검토이며, 확인 클릭만 받는 것은 흔한 실수다 ([Microsoft ai-agent-runbooks](https://github.com/microsoft/ai-agent-runbooks/blob/main/02-patterns/Human-in-the-Loop-Review-and-Approval/Human-in-the-Loop-Review-and-Approval.md)).
- 검토자가 판단할 수 있어야 한다. 근거(원문 구절·출처 기록), 신뢰도, 바뀐 부분(전후 비교)을 보여 주고, 검토 단위는 읽을 수 있을 만큼 작게 한다 (같은 출처).
- "수정과 승인을 한 동작으로" 해야 한다. 다른 곳에서 고쳐야 하면 사람들은 고치고 싶은 것도 그냥 승인한다. 원인이 사라진 항목은 대기열에서 스스로 빠져야 한다 ([Connect by JBRH](https://connectbyjbrh.com/docs/technology/human-in-the-loop/)).
- 오래된 승인(stale approval): 초안이 기다리는 동안 상황이 바뀌면 승인 시점에 다시 확인해야 한다 (같은 출처, 검색 요약만 확인).
- 에이전트 프레임워크(LangGraph·Temporal·CrewAI)는 승인 대기를 interrupt·체크포인트로 표현한다 ([LangSmith HITL](https://docs.langchain.com/langsmith/add-human-in-the-loop), [Temporal](https://learn.temporal.io/tutorials/ai/building-durable-ai-applications/human-in-the-loop/)). 이 토픽은 추천 카드를 DB 상태로 두므로 직접 쓰지 않는다(추론).

## 2. 임상 AI 추천의 추적성

- 감사 가능한 임상 의사결정 지원은 입력, 검색한 근거, 추론 단계를 기록하고, 추천을 식별 가능한 가이드라인 출처에 연결하는 구조를 제안한다. 다만 이 논문은 구현 없이 개념 틀만 제시한다 ([Frontiers in AI, PMC12913532](https://pmc.ncbi.nlm.nih.gov/articles/PMC12913532/)).
- 상용 서비스들도 "임상의가 모든 출력을 수락·수정·거절하고, 그 결정을 서명자와 함께 기록한다"고 내세운다 ([Aksh Health](https://www.akshhealth.com/agents), [Dr Sophia AI](https://www.drsophia.ai/governance)). 홍보 문서이므로 근거로는 약하다.
- 함의(추론): AI 원안과 의사 수정본을 구분해 남기고, 근거(`doc_id`·`source_url`)를 카드에 붙이면 시연에서 "누가 무엇을 바꿨는지"를 보여 줄 수 있다.

## 3. 낙관적 동시성 제어

- 읽을 때 버전(ETag 헤더나 본문의 `version` 정수)을 주고, 쓸 때 돌려받는다. 비교는 쓰기와 원자적이어야 한다(`UPDATE ... WHERE version = 7`). 애플리케이션에서 읽고 확인한 뒤 쓰면 경쟁 구간이 줄어들 뿐 사라지지 않는다 ([Engineer Atlas](https://www.engineer-atlas.dev/apis/learn/optimistic-concurrency)).
- 상태 코드: If-Match 헤더 조건이 맞지 않으면 `412 Precondition Failed`([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/412)), 본문 버전 방식이면 `409 Conflict`를 쓰는 것이 흔하다 ([Engineer Atlas](https://www.engineer-atlas.dev/apis/learn/optimistic-concurrency), [Control Plane Labs](https://controlplanelabs.com/http-status/409/)).
- 본문에 `version` 정수를 노출하는 방식은 ETag와 중복이지만 디버깅이 쉽고 웹 클라이언트가 다루기 쉽다 ([Matthew Palma](https://matthewpalma.dev/blog/optimistic-concurrency-http-apis-etags-if-match-and-conflict-design)).
- 사람이 오래 생각한 뒤 쓰는 화면에는 비관적 잠금(읽을 때 잠금)이 맞지 않는다. 클라이언트가 잠금을 풀지 않고 사라지기 때문이다 ([Engineer Atlas](https://www.engineer-atlas.dev/apis/learn/optimistic-concurrency)).

## 4. FastAPI 서비스 계층과 동기 SQLite

- `await`를 지원하지 않는 라이브러리로 DB와 통신하면 경로 함수를 `def`로 선언한다. FastAPI가 스레드풀에서 실행한다 ([FastAPI async](https://fastapi.tiangolo.com/async/)).
- 라우터 → 서비스 → 저장소 계층으로 나누고, 의존성 주입으로 서비스를 넣으면 테스트에서 바꿔 끼우기 쉽다 ([FastAPI 대형 앱 설계](https://tomodahinata.com/en/blog/fastapi-project-structure-apirouter-dependencies-large-app-guide), [fastapi #1514](https://github.com/fastapi/fastapi/issues/1514)). 앱 팩토리에서 설정을 받아 앱을 만들면 테스트마다 다른 설정으로 앱을 만들 수 있다 (같은 이슈).
- `TestClient`는 소켓 없이 앱을 직접 호출한다 ([FastAPI Testing](https://fastapi.tiangolo.com/tutorial/testing/)).

## 5. 요양시설 영양 부족 대응 (도메인 참고)

- 영국 NHS 지침은 영양 부족 위험이 확인되면 식품 기반 접근(음식 강화·간식)을 1차로 하고, 경구 영양 보충제(ONS)는 필요할 때 처방하라고 권한다 ([SW London ICB](https://swlimo.southwestlondon.icb.nhs.uk/wp-content/uploads/Malnutrition-and-ONS-Prescribing-Guidelines-October-2025.pdf), [NICE CKS](https://cks.nice.org.uk/topics/adult-malnutrition/management/management-of-malnutrition/)).
- ONS는 가능하면 영양사의 조언으로 처방하고, 요양시설에서는 다른 약처럼 환자 이름으로 처방해 투약 기록에 남긴다 ([SEL ICS](https://www.selondonics.org/wp-content/uploads/SEL-Malnutrition-and-ONS-Prescribing.pdf), [NEL ICB](https://primarycare.northeastlondon.icb.nhs.uk/wp-content/uploads/2024/03/Oral-nutritional-supplements-ONS-guideline-adults-NEL_02.2024.pdf)).
- 국내 요양병원 기준이 아니므로 처방 내용 자체의 근거는 RAG 트랙과 팀이 정한다.

## Key Takeaways

- 추천 카드는 "AI 초안 → 의사가 수정·확정" 구조다. 의사 확정은 필수 검토 단계이므로 근거와 바뀐 부분을 함께 보여 주고, 수정과 확정을 한 요청으로 할 수 있게 한다.
- AI 원안과 의사 수정본을 구분해 저장하면 추적성과 시연 설명에 유리하다(추론).
- 카드를 고치거나 확정하는 쓰기에는 본문 `version` 정수와 `UPDATE ... WHERE version = ?`로 낙관적 동시성 제어를 하고, 어긋나면 `409`를 준다. 화면은 다시 읽어 최신 카드를 보여 준다.
- 경고 수준이 올라가 새 추천이 생기면, 기다리던 오래된 초안은 대체 상태로 바꿔 대기열에서 빠지게 한다(오래된 승인 방지).
- 동기 `sqlite3`를 쓰므로 경로 함수는 `def`로 둔다.

## Sources

1. [Human-in-the-Loop Review & Approval — Microsoft ai-agent-runbooks](https://github.com/microsoft/ai-agent-runbooks/blob/main/02-patterns/Human-in-the-Loop-Review-and-Approval/Human-in-the-Loop-Review-and-Approval.md) — 네 단계 승인, 검토 가능 조건
2. [Human in the loop — Connect by JBRH](https://connectbyjbrh.com/docs/technology/human-in-the-loop/) — 수정·승인 한 동작, 대기열 자동 정리
3. [Human-in-the-loop — LangSmith](https://docs.langchain.com/langsmith/add-human-in-the-loop) — interrupt 기반 승인
4. [Durable HITL — Temporal](https://learn.temporal.io/tutorials/ai/building-durable-ai-applications/human-in-the-loop/)
5. [Auditable clinical AI decision support — Frontiers in AI (PMC12913532)](https://pmc.ncbi.nlm.nih.gov/articles/PMC12913532/) — 근거·감사 기록 개념 틀
6. [Aksh Health — Clinical AI agents](https://www.akshhealth.com/agents) — 임상의 수락·수정·거절 (홍보)
7. [Dr Sophia AI — Governance](https://www.drsophia.ai/governance) — 서명자 기록 (홍보)
8. [Optimistic Concurrency — Engineer Atlas](https://www.engineer-atlas.dev/apis/learn/optimistic-concurrency) — 버전 비교, 409/412
9. [Optimistic concurrency for HTTP APIs — Matthew Palma](https://matthewpalma.dev/blog/optimistic-concurrency-http-apis-etags-if-match-and-conflict-design) — ETag와 version 필드
10. [412 Precondition Failed — MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/412)
11. [HTTP 409 Conflict — Control Plane Labs](https://controlplanelabs.com/http-status/409/)
12. [Concurrency and async / await — FastAPI](https://fastapi.tiangolo.com/async/) — 동기 DB는 `def`
13. [FastAPI Large-App Design — Tomoda Hinata](https://tomodahinata.com/en/blog/fastapi-project-structure-apirouter-dependencies-large-app-guide) — APIRouter·DI 계층
14. [SEL Malnutrition and ONS Prescribing](https://www.selondonics.org/wp-content/uploads/SEL-Malnutrition-and-ONS-Prescribing.pdf) — 요양시설 ONS 처방 (영국)

## Methodology

검색 쿼리 6개를 어댑터 2개(Exa `/search`, Firecrawl `/v1/search`)로 실행했고 실패한 어댑터는 없었다. 하위 질문: 사람이 확정하는 AI 추천, 임상 AI 추적성, 낙관적 동시성 제어, FastAPI 서비스 계층과 동기 DB, 요양시설 영양 부족 대응. Exa `/contents`로 8개 문서를 정독했다. 임상 AI 서비스의 주장은 홍보 문서이고, 도메인 지침은 영국 기준이라 국내 적용은 확인하지 못했다. 오래된 승인 항목은 검색 요약만 확인했다.
