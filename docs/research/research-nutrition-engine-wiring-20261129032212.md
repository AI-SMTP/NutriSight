# 규칙 기반 영양 엔진 앱 연결: 리서치 보고서
*작성: 2026-11-29 | 출처 12건 | 어댑터: adapter-exa, adapter-firecrawl | 실패: 없음*

## Executive Summary
설정 기반 구현 등록부에서 기본 구현을 바꿀 때는 기본값 자체를 바꾸고, 테스트 쪽에서는 환경 변수를 명시적으로 고정해 개발자 `.env`와 기본값 변화에서 격리하는 방식이 일반적이다. pydantic-settings는 키워드 인자 > 환경 변수 > dotenv > 필드 기본값 순으로 값을 정하므로, 테스트가 환경 변수로 구현을 고정하고 있으면 기본값을 바꿔도 테스트 동작은 바뀌지 않는다. 파생 테이블(일별 섭취·경고)은 만든 규칙(정의)과 입력이 둘 다 그대로일 때만 유효하므로, 규칙을 바꾸면 명시적인 재계산이 필요하다. 임상 규칙 기반 경고에 대한 Delphi 합의는 경고별 테스트 계획, 실제 운영 환경에서의 재검증, 변경 후 회귀 테스트, "경고가 떠야 할 사례와 실제로 뜬 사례의 대조"를 중요 관행으로 꼽는다. 이 프로젝트에 적용하면, 기본값 전환 + 테스트 고정 유지 + 리셋 절차 문서화 + 시드 10명 대조와 시연 시나리오 통합 테스트가 맞는 조합으로 보인다(추론).

## 1. 설정 기반 구현 선택과 기본값 전환
- pydantic-settings의 `BaseSettings`는 키워드 인자로 받지 않은 필드를 환경 변수에서 읽고, 환경 변수가 없을 때만 필드 기본값을 쓴다. 초기화 인자로 특정 값을 덮어쓰는 것은 테스트용으로 안내된다 ([Pydantic Settings Management](https://pydantic.dev/docs/validation/latest/concepts/pydantic_settings/)).
- FastAPI 문서도 설정을 `Settings` 클래스로 모으고 dotenv는 로컬 개발 편의로 두며, 테스트에서는 설정을 덮어쓰는 방식을 권한다 ([FastAPI Settings](https://fastapi.tiangolo.com/advanced/settings/), [FastAPI Testing Dependencies](https://fastapi.tiangolo.com/advanced/testing-dependencies/)).
- 기본값 우선순위 관련 논의는 [pydantic #1524](https://github.com/pydantic/pydantic/issues/1524)에 정리돼 있다. 초기화 값이 환경 변수보다 앞선다.
- 계층형 구조 글들은 구현 선택을 설정과 조립 지점(composition root) 한 곳에 모으면 테스트에서 교체가 쉬워진다고 설명한다 ([FastAPI in Layers](https://dev.to/lyazid/fastapi-in-layers-a-production-structure-that-makes-testing-trivial-2744), [Irurueta: Project Structure](https://www.irurueta.com/backend/fastapi/project-structure-and-layered-architecture.html)). 단일 출처의 의견 성격이다.

## 2. 테스트 격리: 개발자 `.env`와 기본값 변화
- 개발자 로컬 `.env`가 pytest로 새어 들어가 무관한 테스트가 깨지는 사례가 보고돼 있다. 해결책은 테스트 시작 전에 dotenv 읽기를 끄고 필요한 값을 환경 변수로 고정하는 것이다. 환경 변수는 dotenv보다 우선한다 ([ChatOverflow: .env leaks into pytest](https://chatoverflow.dev/n/pydantic-settings-a-developer-s-env-leaks-into-pytest-disable-env-file-under-test-8a5d1c143a40), [Stack Overflow 73375390](https://stackoverflow.com/questions/73375390/how-to-override-env-file-during-tests)).
- 이 저장소의 `backend/tests/conftest.py`는 이미 같은 방식을 쓴다. 설정 환경 변수를 지운 뒤 구현 이름 5개를 `fake` 등으로 고정하고, `Settings`의 `env_file`을 끈다. 따라서 `nutrition_engine` 기본값을 바꿔도 전역 고정이 유지되는 한 기존 테스트는 fake로 돈다(코드 확인 사실). 실제 엔진을 쓰는 테스트는 `monkeypatch.setenv` 또는 `Settings(nutrition_engine=...)`로 명시해야 한다.

## 3. 파생 데이터의 신선도와 재계산
- 파생(머티리얼라이즈드) 결과는 만든 정의와 입력 상태가 둘 다 그대로일 때만 신선하며, 정의가 바뀌면 낡은 것으로 보고 명시적으로 다시 계산해야 한다는 설명이 있다 ([Jammi Cookbook: Staleness and recompute](https://f-inverse.github.io/jammi-ai/cookbook/chapters/recompute/recompute.html)).
- 데이터베이스의 머티리얼라이즈드 뷰도 정의나 원본이 바뀌면 갱신(refresh)이 필요하다 ([PostgreSQL Materialized Views](https://www.postgresql.org/docs/current/rules-materializedviews.html)).
- 적용(추론): `daily_intakes`·`alerts`는 시드 적재 때 엔진으로 계산된 파생 테이블이다. 엔진을 바꾸면 앱을 끄고 리셋(`scripts.seed`)해야 한다는 기존 문서(`docs/specs/storage-seed.md` '시연 전 준비')의 절차와 일치한다. 파생 테이블에 엔진 이름을 기록해 불일치를 감지하는 방식은 선례가 있지만 스키마 변경이 필요해 파일럿 범위를 넘는다.

## 4. 임상 규칙 기반 경고의 검증 관행
- Wright 외(2018) Delphi 연구는 규칙 기반 CDS 경고의 오작동을 막는 관행 47개를 7개 분야로 정리했다 ([Wright et al., PMC6128667](https://pmc.ncbi.nlm.nih.gov/articles/PMC6128667/)). 테스트 분야의 상위 항목:
  - 운영 환경으로 옮긴 뒤 다시 테스트하고 재검증한다(중요도 4.4).
  - 경고마다 테스트 계획을 세운다(4.2).
  - 관련 소프트웨어가 크게 바뀌면 모든 경고를 회귀 테스트한다(4.2).
  - 실제 사용자에게 보이기 전 "silent mode"로 돌려 확인한다(4.1).
  - 경고가 떠야 할 사례와 실제로 뜬 사례를 대조한다(4.0).
  - 설계 단계에서 데이터로 어떤 환자에게 경고가 뜰지 미리 확인한다(4.1).
- 병원 정보 시스템에 통합한 임상 영양 관리 시스템 연구는 섭취 모니터링과 실시간 경고를 진료 흐름에 묶은 설계가 사용성 점수를 높였다고 보고했다. 다만 임상 결과는 평가하지 않았다 ([Shan et al., Front. Nutr. 2026](https://www.frontiersin.org/journals/nutrition/articles/10.3389/fnut.2026.1971974/full)).
- CDS 경고는 경고 피로를 피하도록 내용을 다듬어야 한다는 지침이 있다 ([CMS CDS Tipsheet](https://www.cms.gov/ehealth/downloads/clinicaldecisionsupport_alertstipsheet.pdf)). 이번 토픽은 규칙을 바꾸지 않으므로 직접 적용 대상은 아니다.

## Key Takeaways
- 기본값을 실제 엔진으로 바꾸고, 테스트는 지금처럼 환경 변수로 구현을 고정한다. 실제 엔진이 필요한 테스트만 명시적으로 고른다.
- 엔진 전환 뒤에는 파생 테이블을 명시적으로 다시 계산해야 한다. 앱 시작만으로는 갱신되지 않으므로 리셋 절차를 문서와 완료 기준에 넣는다.
- 검증은 (1) 시드 10명의 판정을 기대 표와 대조, (2) 시연 시나리오(NS03 상승, NS05 유지)를 실제 앱 경로로 재현하는 통합 테스트, (3) 전체 회귀 테스트로 구성하는 것이 Delphi 관행과 맞는다(추론).
- 엔진 이름을 파생 테이블에 기록하는 신선도 감지는 스키마 변경이 필요하므로 이번 범위 밖 후보로 남긴다.

## Sources
1. [Pydantic Settings Management](https://pydantic.dev/docs/validation/latest/concepts/pydantic_settings/) — 환경 변수·기본값·초기화 인자 우선순위
2. [FastAPI: Settings and Environment Variables](https://fastapi.tiangolo.com/advanced/settings/) — 설정 클래스와 dotenv
3. [FastAPI: Testing Dependencies with Overrides](https://fastapi.tiangolo.com/advanced/testing-dependencies/) — 테스트에서 의존성 교체
4. [pydantic issue #1524](https://github.com/pydantic/pydantic/issues/1524) — 초기화 값과 환경 변수 우선순위
5. [ChatOverflow: .env leaks into pytest](https://chatoverflow.dev/n/pydantic-settings-a-developer-s-env-leaks-into-pytest-disable-env-file-under-test-8a5d1c143a40) — 테스트에서 dotenv 끄기
6. [Stack Overflow 73375390](https://stackoverflow.com/questions/73375390/how-to-override-env-file-during-tests) — 테스트 중 env_file 덮어쓰기
7. [FastAPI in Layers (dev.to)](https://dev.to/lyazid/fastapi-in-layers-a-production-structure-that-makes-testing-trivial-2744) — 계층 구조와 교체
8. [Irurueta: Project Structure & Layered Architecture](https://www.irurueta.com/backend/fastapi/project-structure-and-layered-architecture.html) — 조립 지점 설계
9. [Jammi Cookbook: Staleness and recompute](https://f-inverse.github.io/jammi-ai/cookbook/chapters/recompute/recompute.html) — 파생 결과의 신선도와 재계산
10. [PostgreSQL: Materialized Views](https://www.postgresql.org/docs/current/rules-materializedviews.html) — 파생 뷰 갱신
11. [Wright et al. 2018, Delphi study (PMC6128667)](https://pmc.ncbi.nlm.nih.gov/articles/PMC6128667/) — 규칙 기반 CDS 경고 검증 관행 47개
12. [Shan et al. 2026, Front. Nutr.](https://www.frontiersin.org/journals/nutrition/articles/10.3389/fnut.2026.1971974/full) — 병원 정보 시스템 통합 영양 관리 시스템

## Methodology
검색 쿼리 5개 × 어댑터 2개(총 10회). 사용 어댑터: adapter-exa, adapter-firecrawl. 실패 어댑터: 없음.
하위 질문: (1) 설정 기반 구현 선택과 기본값 전환 패턴, (2) 테스트 설정 고정과 dotenv 격리, (3) 파생 데이터 재계산, (4) 임상 규칙 경고 연결과 검증 선례, (5) 영양 부족 경고의 EHR 구현 사례. 6건을 본문까지 읽었다(Exa `/contents`). 하위 질문 (5)의 EHR 구현 사례는 선별 도구·품질 지표 중심이라 직접 적용할 정보가 부족했다.
