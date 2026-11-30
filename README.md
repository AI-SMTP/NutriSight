# NutriSight

배식량을 넘어, 실제 섭취량을 바라보다.

요양병원 고령 환자의 식전·식후 식판 사진으로 메뉴별 섭취율을 추정하고, 에너지·단백질 섭취 이력과 섭취 부족 경고를 바탕으로 가이드라인 근거가 붙은 영양중재 추천을 만드는 파일럿 시스템입니다. 의사는 환자별 대시보드와 대화 화면에서 추천을 검토·수정해 모의 처방을 확정합니다.

NVIDIA AI Campus 미니 팀 프로젝트 · 팀 **show me the plate** (조윤서, 이설아, 정진철, 조형주)

> 이 저장소는 하루(8시간) 파일럿 결과물입니다. 모의 환자 10명과 팀이 직접 찍은 모의 식판 사진만 사용하며, 표시 수치는 등록된 배식 표준값에 따른 추정치입니다. 실제 환자에게 적용하려면 별도의 현장·임상 검증이 필요합니다.

## 파일럿 흐름

```
사진 업로드 → 섭취율 추정(VLM) → 섭취 부족 경고 → 근거 기반 추천 카드(에이전트) → 의사의 모의 처방 확정
```

1. **사진 등록** — 영양사가 끼니별 기준 식전 사진 1장을, 요양보호사가 환자별 식후 사진을 올립니다.
2. **섭취율 추정** — VLM이 6칸 식판 배치(밥·국·주찬·부찬 2종·김치)를 기준으로 두 사진을 비교해 칸별 섭취율(0~1, 0.1 단위)을 반환합니다. 판단이 어려운 칸은 사유와 함께 판단 불가로 남깁니다.
3. **영양 환산과 경고** — 메뉴별 제공 영양량 × 섭취율로 에너지·단백질을 계산하고, 최근 7일 기준으로 `caution`(에너지 또는 단백질의 목표 대비 평균 75% 미만)·`warning`(같은 영양소의 목표 대비 환산율 50% 이하가 5일 이상 연속)을 판정합니다.
4. **추천과 대화** — 경고 수준이 올라가면 에이전트가 공개 가이드라인(ESPEN, 「고령자의 영양 관리」, GLIM, 욕창간호 실무지침)을 검색해 추천 카드를 만듭니다. 의사는 환자 전용 대화에서 근거를 묻거나 카드를 고칩니다.
5. **처방 확정** — 원하는 항목을 골라 모의 처방으로 확정합니다.

## 화면

| # | 화면 | 경로 | 사용자 · 기기 |
| --- | --- | --- | --- |
| ① | 기준 식전 사진 | `/baseline` | 영양사 · 모바일 웹 |
| ② | 환자별 식후 사진 | `/post-meal` | 요양보호사 · 모바일 웹 |
| ③ | 환자 대시보드 + 대화 | `/doctor`, `/doctor/:patientId` | 의사 · PC 웹 |
| ④ | 시스템 처리 상태 | `/status` | 시연 담당자 · PC 웹 |

`/`에서 역할을 고릅니다. 역할 선택은 화면 구분일 뿐 권한이 아니며, 파일럿에는 접근 제어가 없습니다.

## 기술 스택

| 영역 | 구성 |
| --- | --- |
| 백엔드 | Python 3.12, FastAPI, SSE(`sse-starlette`), uv |
| 화면 | React 19, Vite, TypeScript, React Router, Recharts, pnpm |
| 저장 | SQLite(`var/app.db` 업무, `var/checkpoints.db` 대화) + 로컬 사진 폴더(`var/photos/`) |
| 섭취 추정 | Claude VLM 어댑터 (`INTAKE_ADAPTER=claude`) |
| 추천·대화 | LangChain `create_agent` + Claude, LangGraph SQLite 체크포인터 |
| 가이드라인 검색 | BM25 + Chroma Dense 하이브리드 (OpenAI 임베딩) |
| 테스트·품질 | pytest, ruff, pyright / Vitest, Playwright, ESLint, Prettier |

모든 외부 연동 구현(섭취 추정, 검색, 추천, 대화)은 어댑터로 분리되어 있고 코드 기본값은 `fake`입니다. API 키 없이도 전체 흐름을 돌려 볼 수 있습니다.

## 저장소 구조

```
backend/
  app/
    api/          HTTP 라우터, SSE
    intake/       섭취 추정 어댑터 (claude, fake)
    nutrition/    영양 환산·목표·경고 엔진
    recommender/  가이드라인 검색(RAG), 추천 카드 생성, 대화 에이전트
    jobs/         사진 분석 백그라운드 파이프라인
    services/     라우터와 에이전트가 공유하는 서비스 함수
    storage/      SQLite 스키마, 시드 적재·리셋
    events/       이벤트 버스
  scripts/        seed, 평가(eval_intake, eval_rag), 색인, OpenAPI 내보내기
  tests/
  var/            가이드라인 Chroma 색인 (chroma_guidelines/, git 제외)
frontend/
  src/            화면(features/), API 클라이언트, MSW 모의
  tests/          Playwright E2E (모의 / 실제 백엔드)
data/seed/        시연 시드 (모의 환자 10명, 배식 계획, 발주, 이력)
docs/             설계 문서, 참조 문서(specs/), 실험 보고서, 발표 자료
var/              실행 중 생성되는 DB·사진·로그 (git 제외)
```

## 빠른 시작 (fake 모드)

API 키와 RAG 파일 없이 전체 흐름을 확인합니다.

**준비물**: macOS 또는 Linux/WSL2, Python 3.12 + [uv](https://docs.astral.sh/uv/), Node 24 이상 + pnpm 12.15.0. Windows 네이티브는 지원하지 않습니다([#25](https://github.com/AI-SMTP/NutriSight/issues/25)).

각 단계는 저장소 루트에서 실행합니다.

```bash
# 백엔드 의존성 설치
(cd backend && uv sync --locked)

# 화면 의존성 설치와 빌드 (FastAPI가 frontend/dist를 / 에서 제공)
(cd frontend && pnpm install --frozen-lockfile && pnpm build)

# 시드 적재 (var/app.db가 없으면 앱 시작 시 자동으로 적재)
(cd backend && uv run python -m scripts.seed --demo-date 2026-12-01)

# 실행
(cd backend && uv run uvicorn app.main:app --host 127.0.0.1 --port 8000)
```

브라우저에서 <http://127.0.0.1:8000/>을 엽니다. `curl http://127.0.0.1:8000/api/health`가 `{"status":"ok"}`를 반환하면 서버가 정상 실행 중인 것입니다.

### 화면만 개발할 때

```bash
cd frontend
pnpm dev:mock   # 백엔드 없이 MSW 모의 응답으로 실행
pnpm dev        # Vite 개발 서버, /api를 127.0.0.1:8000으로 프록시
```

## 실제 구현으로 시연하기

Claude VLM, 하이브리드 RAG 검색, 실제 추천·대화 에이전트를 활성화하려면 `backend/.env`에 API 키(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`)와 구현 선택 설정을 적고, 가이드라인 원문·Chroma 색인을 배치해야 합니다.

```dotenv
ANTHROPIC_API_KEY=<팀에서 받은 키>
OPENAI_API_KEY=<팀에서 받은 키>

INTAKE_ADAPTER=claude
GUIDELINE_SEARCH=hybrid
RECOMMENDER=real
AGENT=real
DEMO_DATE=2026-12-01
```

전체 절차(RAG 파일 배치, 원문 감사, 리셋, 확인 목록, 장애 대응)는 [실제 구현 시연 환경 설정 절차](docs/demo-setup-guide.md)를 따릅니다. `.env`와 RAG 원문·색인은 git에 넣지 않습니다.

## 테스트와 검사

```bash
# 백엔드 (backend/에서 실행)
uv run pytest -q
uv run ruff check . && uv run ruff format --check .
uv run pyright

# 프론트엔드 (frontend/에서 실행)
pnpm test          # Vitest
pnpm typecheck
pnpm lint
pnpm format:check  # Prettier
pnpm e2e           # Playwright, 모의 백엔드
pnpm e2e:real      # Playwright, 실제 백엔드(fake 구현)
```

E2E 테스트는 처음 한 번 `pnpm exec playwright install chromium`을 실행해야 합니다. 프론트엔드 명령 전체는 [frontend/README.md](frontend/README.md)에 있습니다.

## 문서

| 문서 | 내용 |
| --- | --- |
| [proposal.md](docs/proposal.md) | 최종 제안서: 문제 정의, 범위, 경고 규칙, 시연 완료 기준 |
| [workflow.md](docs/workflow.md) | 역할별 서비스 워크플로우 |
| [pilot-design-review.md](docs/pilot-design-review.md) | 파일럿 범위·화면·기술 구성 검토 |
| [system-architecture.md](docs/system-architecture.md) | 구성 요소, 사진 처리 상태, SSE, HTTP API, 실패 처리 |
| [data-model.md](docs/data-model.md) | ERD, 테이블·필드·상태 값 (ID·상태 값의 기준 문서) |
| [nutrition-algorithm.md](docs/nutrition-algorithm.md) | 영양 환산·목표·경고 알고리즘 |
| [build-plan.md](docs/build-plan.md) | 구현 진행안과 토픽 분할 |
| [demo-setup-guide.md](docs/demo-setup-guide.md) | 실제 구현 시연 환경 설정 |
| [vlm-experiment-report.md](docs/vlm-experiment-report.md) · [vlm-integration-guide.md](docs/vlm-integration-guide.md) | VLM 섭취 추정 실험과 통합 |
| [rag-experiment-report.md](docs/rag-experiment-report.md) · [rag-integration-guide.md](docs/rag-integration-guide.md) | 가이드라인 검색 실험과 설치 |
| [specs/](docs/specs/) | 모듈별 참조 문서 (백엔드 계약, 사진 파이프라인, 영양 엔진, 추천 API, 대화, 화면) |
| [presentation/](docs/presentation/) | 발표 자료와 시연 영상 |

## 데이터와 안전

- 시드와 사진은 모두 모의 데이터입니다. 실제 환자 정보·사진을 저장소에 넣지 않습니다.
- 파일럿에서는 모의 식판 사진만 사용하므로 외부 VLM API로 이미지를 전송합니다. 실제 운영 환경에서는 별도의 보안·개인정보 검토가 필요합니다.
- 서버에 접근 제어가 없으므로 공용 네트워크에 노출하지 않습니다.
- 가이드라인 원문은 재배포 라이선스를 확인하지 않아 저장소에 포함하지 않습니다. 출처는 [docs/research/rag-sources/README.md](docs/research/rag-sources/README.md)에 있습니다.

## 라이선스

[MIT](LICENSE) © 2026 AI-SMTP
