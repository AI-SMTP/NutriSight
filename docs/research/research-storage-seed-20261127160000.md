# storage-seed 배경 조사: Research Report
*Generated: 2026-11-27 | Sources: 14 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

## Executive Summary

ORM이 없는 작은 Python 앱에서는 표준 라이브러리 `sqlite3`와 손으로 쓴 SQL만으로 SQLite 저장소를 꾸리는 방식이 흔하다. 스키마 버전은 `PRAGMA user_version`으로 관리한다 ([levlaz.org](https://levlaz.org/sqlite-db-migrations-with-pragma-user_version/), [eskerda.com](https://eskerda.com/sqlite-schema-migrations-python/), [imnhan.com](https://hi.imnhan.com/sqlite-python/)). FastAPI 공식 문서는 SQLModel(SQLAlchemy 기반)을 예로 들지만 특정 라이브러리를 요구하지 않는다 ([FastAPI](https://fastapi.tiangolo.com/tutorial/sql-databases/)). SQLite의 외래 키 제약은 기본으로 꺼져 있다. 따라서 연결마다 `PRAGMA foreign_keys=ON`을 실행해야 한다 ([SQLite](https://www.sqlite.org/foreignkeys.html)). `sqlite3` 연결은 기본적으로 만든 스레드에서만 쓸 수 있다. 여러 스레드가 연결 하나를 공유하면 쓰기를 직렬화할 책임이 애플리케이션에 있다 ([Python docs](https://docs.python.org/3/library/sqlite3.html)). 시연 데이터의 날짜는 기준일에서 떨어진 상대 거리로 정의해 두면, 다시 생성해도 행·ID·값은 같고 날짜만 옮겨진다 ([As of Now](https://www.asofnow.io/how)).

## 1. 접근 방식: 표준 `sqlite3` 대 SQLAlchemy/SQLModel

- FastAPI는 SQL 데이터베이스 사용을 강제하지 않는다. 공식 튜토리얼은 SQLModel과 SQLite 예제를 쓰고, 엔진에 `connect_args={"check_same_thread": False}`를 넘긴다 ([FastAPI](https://fastapi.tiangolo.com/tutorial/sql-databases/)).
- ORM 없이 `sqlite3`와 SQL 파일로 운영한 사례가 있다. 마이그레이션 도구를 100줄이 안 되는 코드로 만들었다 ([imnhan.com](https://hi.imnhan.com/sqlite-python/)).
- 표준 라이브러리의 기본 동작 중 SQLite 원래 동작과 다른 점이 있다. `executescript()`는 실행 전에 열린 트랜잭션을 `COMMIT`하고, 트랜잭션 처리는 PEP 249 관례를 따른다 ([imnhan.com](https://hi.imnhan.com/sqlite-python/), [Python docs](https://docs.python.org/3/library/sqlite3.html)).
- 연결 객체를 `with`로 쓰면 커밋 또는 롤백만 하고 연결은 닫지 않는다. 연결을 닫으려면 `contextlib.closing()`이 필요하다 ([Python docs](https://docs.python.org/3/library/sqlite3.html)).

## 2. 연결 설정과 스레드

- `check_same_thread=True`(기본값)이면 연결을 만든 스레드가 아닌 곳에서 쓸 때 `ProgrammingError`가 난다. `False`면 여러 스레드에서 쓸 수 있지만 쓰기 직렬화는 사용자 책임이다 ([Python docs](https://docs.python.org/3/library/sqlite3.html)).
- 외래 키 제약은 하위 호환 때문에 기본으로 꺼져 있다. 연결마다 따로 켜야 한다 ([SQLite](https://www.sqlite.org/foreignkeys.html)).
- 흔히 권장되는 연결 설정은 `row_factory = sqlite3.Row`, `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`이다 ([tessl sqlite-python-best-practices](https://tessl.io/registry/tessl-labs/sqlite-python-best-practices)). 이 출처 하나에만 근거한 권장값이며 교차 검증은 하지 않았다. WAL·busy_timeout 조합은 커뮤니티 토론에서도 언급된다 ([r/Python](https://www.reddit.com/r/Python/comments/1wowf4q/sqlite_in_production_why_wal_mode_bus)).

## 3. 스키마 초기화·리셋

- `CREATE TABLE IF NOT EXISTS`는 새로 설치할 때는 충분하다. 기존 테이블을 바꾸는 경우에는 쓸 수 없다 ([levlaz.org](https://levlaz.org/sqlite-db-migrations-with-pragma-user_version/)).
- `user_version` 패턴: SQL 파일마다 `PRAGMA user_version=N;`을 넣고, 현재 값보다 큰 파일만 순서대로 `executescript`한다 ([levlaz.org](https://levlaz.org/sqlite-db-migrations-with-pragma-user_version/), [eskerda.com](https://eskerda.com/sqlite-schema-migrations-python/)).
- 마이그레이션 하나를 `begin;`으로 감싸 실행하고, 실패하면 롤백한 뒤 종료하는 방식도 있다 ([eskerda.com](https://eskerda.com/sqlite-schema-migrations-python/)).
- 추론: 이 파일럿처럼 데이터를 보존할 필요 없이 "리셋 = 새로 만들기"로 충분하면, 버전 관리 없이 스키마 파일 하나를 새 DB에 적용하는 것으로 충분하다. 이 판단은 출처가 직접 다루지 않았다.

## 4. 상대 날짜 시드

- 날짜를 "지금 기준 N일 전"처럼 정의하면 오래전에 만든 시연 데이터도 늘 최신처럼 보인다. 다시 생성해도 행·ID·금액은 같고 날짜만 바뀐다. 행끼리의 순서 관계(배송 전에는 배달되지 않음 등)도 유지된다 ([As of Now](https://www.asofnow.io/how)).
- 시연 데이터를 재현 가능한 fixture로 만든 오픈소스 사례가 있다 ([frappe/gameplan #517](https://github.com/frappe/gameplan/pull/517)).
- 상대 날짜 시드 구현 패턴(기준일 주입 방식 등)을 비교한 자료는 부족하다. 검색 결과 대부분은 BI 도구의 상대 날짜 필터였다.

## 5. 테스트 격리

- FastAPI는 `app.dependency_overrides`로 의존성을 테스트용 구현으로 바꿀 수 있다 ([FastAPI](https://fastapi.tiangolo.com/advanced/testing-dependencies/)).
- SQLModel 문서는 테스트마다 메모리 DB 또는 별도 엔진을 fixture로 만들어 넣는 방식을 보여준다 ([SQLModel](https://sqlmodel.tiangolo.com/tutorial/fastapi/tests/)).
- 테스트마다 DB를 빠르게 리셋하는 방법을 다룬 글도 있다 ([ZeroExp](https://zeroexp.dev/library/sqlite-test-database-reset)). 본문은 읽지 않았고 미검증이다.

## Key Takeaways

- 의존성을 줄이려면 표준 `sqlite3`와 SQL 스키마 파일 조합이 실용적이다. ORM 도입 여부는 스펙에서 결정할 사항이다.
- 연결을 여는 함수 한 곳에서 `foreign_keys=ON`과 `row_factory`를 설정해야 한다. 연결마다 다시 걸지 않으면 FK가 조용히 무시된다.
- FastAPI 동기 엔드포인트는 스레드풀에서 돈다. 따라서 연결을 요청마다 열지, 공유하면서 `check_same_thread=False`와 쓰기 직렬화를 쓸지 정해야 한다. 분석 작업 실행기(T3)와 SSE도 같은 DB를 쓰므로 이 결정이 이후 토픽에 영향을 준다.
- 리셋은 파일 삭제 후 스키마를 다시 적용하는 방식이면 충분하다. `user_version`은 스키마 버전 확인 용도로만 가볍게 쓸 수 있다.
- 상대 날짜는 시연일을 인자로 받는 순수 변환 함수로 만들면 테스트에서 고정 날짜를 주입할 수 있다(추론).
- DB 경로를 설정에서 주입받게 하면 테스트가 `tmp_path`만 쓴다는 완료 기준을 지킬 수 있다.

## Sources

1. [sqlite3 — Python docs](https://docs.python.org/3/library/sqlite3.html) — check_same_thread, autocommit, 컨텍스트 매니저 동작
2. [SQL (Relational) Databases — FastAPI](https://fastapi.tiangolo.com/tutorial/sql-databases/) — SQLModel 예제, check_same_thread=False
3. [Testing Dependencies with Overrides — FastAPI](https://fastapi.tiangolo.com/advanced/testing-dependencies/) — dependency_overrides
4. [SQLite Foreign Key Support](https://www.sqlite.org/foreignkeys.html) — FK는 연결마다 켜야 함
5. [SQLite DB Migrations with PRAGMA user_version](https://levlaz.org/sqlite-db-migrations-with-pragma-user_version/) — user_version 마이그레이션
6. [suckless SQLite schema migrations in python](https://eskerda.com/sqlite-schema-migrations-python/) — 트랜잭션으로 감싼 마이그레이션
7. [Working with SQLite in Python without an ORM](https://hi.imnhan.com/sqlite-python/) — ORM 없는 운영, stdlib 기본값 차이
8. [sqlite-python-best-practices — tessl](https://tessl.io/registry/tessl-labs/sqlite-python-best-practices) — 연결별 PRAGMA 권장값
9. [How relative-date demo data works — As of Now](https://www.asofnow.io/how) — 상대 날짜 시연 데이터
10. [frappe/gameplan #517](https://github.com/frappe/gameplan/pull/517) — 재현 가능한 시연 fixture
11. [Test Applications with FastAPI and SQLModel](https://sqlmodel.tiangolo.com/tutorial/fastapi/tests/) — 테스트용 DB fixture
12. [Seed and Reset SQLite Test Databases — ZeroExp](https://zeroexp.dev/library/sqlite-test-database-reset) — 테스트 DB 리셋 (미검증)
13. [SQLite in Production: WAL, busy_timeout — r/Python](https://www.reddit.com/r/Python/comments/1wowf4q/sqlite_in_production_why_wal_mode_bus) — 커뮤니티 의견
14. [Simple declarative schema migration for SQLite](https://david.rothlis.net/declarative-schema-migration-for-sqlite/) — 선언형 대안 (훑어봄)

## Methodology

검색 쿼리 6개를 어댑터 2개(Exa `/search`, Firecrawl `/v1/search`)로 실행했고 실패한 어댑터는 없었다. 하위 질문: 접근 방식(sqlite3 대 ORM), 연결·스레드 설정, 스키마 초기화·리셋, 상대 날짜 시드, 테스트 격리. Exa `/contents`로 9개 출처 본문을 가져와 7개를 정독했다. 상대 날짜 시드 구현 패턴은 자료가 부족했다.
