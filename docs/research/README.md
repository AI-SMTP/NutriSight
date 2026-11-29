# docs/research — 설계 전 검토와 참고 자료

구현 전에 기술 가능성을 검토한 문서, 코드가 읽는 원본 자료의 출처 목록, 화면 디자인 참고 자료를 둔다. 구현된 기능의 설명은 `docs/specs/`에, 실험 결과는 `docs/` 아래 실험 보고서에 둔다.

## 하위 항목

| 항목 | 내용 |
| --- | --- |
| [intake-estimation-feasibility.md](intake-estimation-feasibility.md) | 식전·식후 사진 기반 섭취량 판단 가능성 검토 (OpenCV · VLM) |
| [research-backend-skeleton-contracts-20261127143753.md](research-backend-skeleton-contracts-20261127143753.md) | FastAPI 골격·모듈 계약·Fake·계약 테스트 패턴 조사 |
| [rag-sources/](rag-sources/README.md) | 가이드라인 검색이 쓰는 의료 문헌 원문의 출처 목록. 코드가 이 목록의 표를 읽는다 |
| `design-md/` | 화면 디자인 참고 자료 (서비스별 `DESIGN.md`와 미리보기) |

## RAG 문서

가이드라인 검색(RAG) 문서는 아래 세 개가 정본이다.

- [가이드라인 검색 참조 문서](../specs/guideline-search.md): 검색기 구조, 계약, 모드, 환경 변수, 안전 가드, 제한
- [RAG 시연 환경 설치 가이드](../rag-integration-guide.md): 원문 배치, 해시 감사, 색인 준비, 기동, 장애 전환
- [RAG 실험 보고서](../rag-experiment-report.md): BM25·Small·Large·Hybrid·Reranker 비교와 한계

2026-11-27~28의 RAG 작업 기록은 위 세 문서로 옮겼다. 원래 문서는 git 이력과 PR #18·#27에서 볼 수 있다.
