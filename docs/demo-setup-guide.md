# 실제 구현 시연 환경 설정 절차

> 시연 PC에서 fake 구현을 하나도 쓰지 않고 시연 시스템을 준비하는 절차. 섭취 추정(VLM), 가이드라인 검색(RAG), 추천 카드 생성, 대화 에이전트를 실제 구현으로 켠다. 대상은 팀원이 공지한 RAG 파일 2종의 링크를 이미 받은 상황이다.

시연 모드와 각 설정값은 팀 제안안이다. 코드 기본값은 섭취 추정·검색·추천·대화 모두 `fake`다. 그래서 이 문서의 `backend/.env` 설정을 하지 않으면 실제 구현이 하나도 켜지지 않는다.

세부 내용은 아래 문서에 있다. 이 문서는 시연 준비 순서만 다룬다.

- RAG 설치·장애 대응 상세: [RAG 시연 환경 설치 가이드](rag-integration-guide.md)
- VLM 어댑터 상세: [Claude VLM 백엔드 통합 가이드](vlm-integration-guide.md)
- 설정 등록부 전체: [백엔드 계약 참조 문서](specs/backend-contracts.md)
- 저장소 리셋 상세: [저장소·시드 참조 문서](specs/storage-seed.md)

## 0. 전체 순서

```
1. 준비물 확인
2. 저장소와 의존성 설치
3. RAG 파일 배치 (원문 3종 직접 받기 + 공지 파일 2종)
4. 원문 감사
5. backend/.env 설정
6. 프론트엔드 빌드
7. 저장소 초기화 (업무 DB + 대화 체크포인트 + 사진)
8. 기동과 확인
```

명령은 별도 표기가 없으면 **저장소 루트**에서 실행한다.

## 1. 준비물

| 항목 | 내용 |
| --- | --- |
| OS | macOS 또는 Linux/WSL2. Windows 네이티브는 앱 잠금이 `fcntl`을 import해서 백엔드가 뜨지 않는다([#25](https://github.com/AI-SMTP/NutriSight/issues/25)) |
| 백엔드 런타임 | Python 3.12, [uv](https://docs.astral.sh/uv/) |
| 프론트엔드 런타임 | Node 24 이상, pnpm 12.15.0 |
| API 키 | `ANTHROPIC_API_KEY`(섭취 추정·추천·대화), `OPENAI_API_KEY`(검색 질의 임베딩). 팀에서 받는다 |
| 공지 파일 2종 | `NutriSight_RAG_Demo_Pack.zip`, `GLIM_XML_Approved_Handoff.zip`. 링크는 이 문서에 적지 않고 팀 채널에서 받는다 |
| 식판 사진 | 팀이 직접 찍은 모의 식판의 기준 식전 사진과 식후 사진. 실제 환자 사진은 쓰지 않는다 |

## 2. 저장소와 의존성 설치

```bash
git clone <저장소 주소> NutriSight
cd NutriSight
git checkout develop

cd backend && uv sync --locked && cd ..
cd frontend && pnpm install --frozen-lockfile && cd ..
```

## 3. RAG 파일 배치

`hybrid` 검색은 승인 원문 4종과 Chroma 색인이 모두 있어야 한다. 원문 4종 중 GLIM XML과 색인은 공지 파일로 받고, 나머지 원문 3종은 공식 주소에서 직접 받는다. 원문과 색인은 git에 넣지 않는다.

### 3.1 폴더 만들기

```bash
mkdir -p docs/research/rag-sources/{espen-geriatrics,kjg-elderly-nutrition-2019,glim-2025,khna-pressure-injury}
mkdir -p backend/var
```

### 3.2 원문 3종 직접 받기

| 로컬 경로 (`docs/research/rag-sources/` 아래) | 공식 다운로드 |
| --- | --- |
| `espen-geriatrics/espen-practical-guideline-geriatrics.pdf` | <https://www.espen.org/files/ESPEN-Guidelines/ESPEN%5Fpractical%5Fguideline%5FClinical%5Fnutrition%5Fand%5Fhydration%5Fin%5Fgeriatrics.pdf> |
| `kjg-elderly-nutrition-2019/kjg-2019-73-4-196-elderly-nutrition.pdf` | <https://doi.org/10.4166/kjg.2019.73.4.196> (논문 페이지에서 PDF를 받는다) |
| `khna-pressure-injury/khna-pressure-injury-guideline.pdf` | <https://khna.or.kr/home/data/khna_guide_ebp10.pdf> |

파일 이름은 표의 이름과 같아야 한다. 기대 해시는 [RAG 가이드 2절](rag-integration-guide.md#2-원문-4종-배치)에 있고 4절 감사가 확인한다.

### 3.3 공지 파일 2종 받기와 검증

1. 팀 채널의 링크 두 개를 브라우저로 열어 ZIP을 받는다.
2. **풀기 전에** ZIP 해시를 아래 표와 대조한다. 다르면 풀지 말고 공지한 팀원에게 알린다. ZIP 안의 `SHA256SUMS.txt`는 ZIP과 함께 바뀔 수 있으므로 신뢰 기준은 이 표다.

   | 파일 | 크기 | ZIP SHA-256 |
   | --- | ---: | --- |
   | `NutriSight_RAG_Demo_Pack.zip` | 24,500,401 bytes | `1e55d541af386e5d09168dcbbc8061f1fe9124ee36cc191374eac80b0414afbe` |
   | `GLIM_XML_Approved_Handoff.zip` | 34,960 bytes | `f60b6ebe6fe839283635f2573f515bc873803d8336cc253cdbc5746b275c74cf` |

   ```bash
   shasum -a 256 ~/Downloads/NutriSight_RAG_Demo_Pack.zip ~/Downloads/GLIM_XML_Approved_Handoff.zip
   # Linux/WSL2: sha256sum
   ```

3. 저장소 밖의 빈 임시 폴더에 각각 풀고 내부 체크섬을 확인한다. 모든 줄이 `OK`여야 한다(색인 팩 11개, GLIM 2개).

   ```bash
   WORK=$(mktemp -d)
   unzip -q ~/Downloads/NutriSight_RAG_Demo_Pack.zip -d "$WORK/pack"
   unzip -q ~/Downloads/GLIM_XML_Approved_Handoff.zip -d "$WORK/glim"
   (cd "$WORK/pack" && shasum -a 256 -c SHA256SUMS.txt)
   (cd "$WORK/glim" && shasum -a 256 -c SHA256SUMS.txt)
   ```

4. 배치한다.

   ```bash
   cp "$WORK/glim/glim-5-year-update-2025-jpen.xml" docs/research/rag-sources/glim-2025/
   cp -R "$WORK/pack/chroma_guidelines" backend/var/
   ```

   `backend/var/chroma_guidelines/` 안에 `active_pointer.json`과 `versions/v20261128T060809Z_f51d456b/`가 있어야 한다. 저장소 루트의 `var/`가 아니라 **`backend/var/`**다.

주의할 점:

- 색인 폴더의 `index_metadata.pickle`은 Chroma가 색인을 열 때 로드한다. pickle은 로드만 해도 코드가 실행될 수 있는 형식이다. 해시가 표와 맞는 ZIP만 쓴다.
- GLIM XML은 CC BY-NC 4.0이고 색인은 원문의 파생물이다. 둘 다 팀 내부 비상업 시연에만 쓰고 공개 저장소나 공개 경로에 올리지 않는다.
- 링크를 받을 수 없을 때의 대체 경로(PMC API에서 XML 직접 받기, 색인 직접 만들기)는 [RAG 가이드 6절](rag-integration-guide.md#6-git-밖-파일-받기)에 있다.

## 4. 원문 감사

```bash
cd backend
uv run python scripts/index_guidelines.py --audit-only
```

출력 JSON에서 다음을 확인한다.

- `"missing_or_unapproved_doc_ids": []`
- `espen_geriatrics_pdf`, `kjg_elderly_nutrition_2019_pdf`, `glim_2025_jpen_xml`, `khna_pressure_injury_pdf`가 모두 `"status": "approved_ready"`
- `glim_2025_clnu_pdf`는 `pending_review`여도 된다

감사를 통과하지 못하면 `hybrid`와 `bm25`는 시작할 때 `ConfigError("GUIDELINE_SEARCH=bm25 초기화 실패: …")`로 멈춘다. 상태별 조치는 [RAG 가이드 3절](rag-integration-guide.md#3-원문-감사)에 있다.

## 5. `backend/.env` 설정

`backend/.env`를 만들고 아래 내용을 적는다. 이 파일은 git에 넣지 않는다. 키를 문서·커밋·채팅에 남기지 않는다.

```dotenv
# API 키
ANTHROPIC_API_KEY=<팀에서 받은 키>
OPENAI_API_KEY=<팀에서 받은 키>

# 실제 구현 선택 (코드 기본값은 모두 fake)
INTAKE_ADAPTER=claude
GUIDELINE_SEARCH=hybrid
RECOMMENDER=real
AGENT=real

# 이미 실제 구현이 기본값이다. 예전 설정이 남지 않게 명시한다
NUTRITION_ENGINE=rule
PATIENT_DATA=sqlite

# 시연일 D0 (YYYY-MM-DD). 적지 않으면 앱을 시작한 날이 된다
DEMO_DATE=2026-12-01
```

설정의 뜻과 주의점:

| 설정 | 값 | 필요한 것 | 비고 |
| --- | --- | --- | --- |
| `INTAKE_ADAPTER` | `claude` | `ANTHROPIC_API_KEY` | 모델은 기본값 `claude-sonnet-5-5`(`INTAKE_MODEL`로 바꿀 수 있다) |
| `GUIDELINE_SEARCH` | `hybrid` | 원문 4종, 색인, `OPENAI_API_KEY` | 비상시에는 `bm25`(키·색인 없이 원문만 필요) |
| `RECOMMENDER` | `real` | `ANTHROPIC_API_KEY` | `AGENT` 값과 상관없이 `AGENT_*` 설정으로 실제 모델을 쓴다 |
| `AGENT` | `real` | `ANTHROPIC_API_KEY` | 모델 기본값 `claude-sonnet-5-5`(`AGENT_MODEL`, 제안안). 추천 카드 생성도 같은 모델을 쓴다 |
| `NUTRITION_ENGINE` | `rule` | 없음 | `fake`면 시드 경고 수준이 달라져 NS03이 "주의"로 시작하지 않는다 |
| `DEMO_DATE` | 시연일 | 없음 | 시드의 날짜 범위가 이 날짜를 기준으로 정해진다 |

- 셸 환경 변수가 `backend/.env`보다 우선한다. 셸에 `INTAKE_ADAPTER`, `NUTRITION_ENGINE` 같은 값이 남아 있지 않은지 `env | grep -E 'INTAKE|GUIDELINE|RECOMMENDER|AGENT|NUTRITION'`로 확인한다.
- `RAG_CHROMA_DIR`는 **적지 않는다.** 공지 팩의 `.env.example`에 있는 `RAG_CHROMA_DIR=var/chroma_guidelines`는 상대 경로라서 `backend/`가 아닌 곳에서 서버를 띄우면 색인을 못 찾는다. 그러면 오류 없이 BM25만으로 동작한다. 적지 않으면 코드 기본값(`backend/var/chroma_guidelines`의 절대 경로)을 쓴다.
- 그 밖에 조절할 수 있는 값(`AGENT_EFFORT`, `INTAKE_TIMEOUT_S`, `RECOMMENDATION_TIMEOUT_S` 등)은 [백엔드 계약 참조 문서](specs/backend-contracts.md)에 있다. 기본값으로 시연할 수 있다.

## 6. 프론트엔드 빌드

```bash
cd frontend
pnpm build
```

`frontend/dist`가 생기면 FastAPI가 같은 포트의 `/`에서 화면을 제공한다. `VITE_API_MOCK`을 설정하지 않는다. 설정하면 화면이 실제 백엔드 대신 MSW 모의 응답을 쓴다. `pnpm dev:mock`도 쓰지 않는다.

## 7. 저장소 초기화

업무 DB(`var/app.db`), 대화 체크포인트(`var/checkpoints.db`), 올린 사진(`var/photos/`)을 시드 상태로 한 번에 되돌린다. 처음 준비할 때와 시연 리허설 뒤에 실행한다.

```bash
# 1) 백엔드를 끈다 (실행 중이면 var/app.lock 때문에 거절된다)
# 2) 리셋
cd backend
uv run python -m scripts.seed --demo-date 2026-12-01
```

- `--demo-date`를 빼면 `DEMO_DATE` 설정, 그것도 없으면 오늘 날짜를 쓴다. 5절의 `DEMO_DATE`와 같은 날짜를 준다.
- 리셋이 하는 일:

  | 대상 | 처리 |
  | --- | --- |
  | `var/app.db` | `data/seed/demo_seed.json`으로 새 DB를 만들어 원자적으로 바꾼다. 바꾸기 전에 실패하면 기존 DB가 그대로 남는다 |
  | `var/checkpoints.db` (WAL·SHM 포함) | 지운다. 다음에 앱이 시작될 때 대화 체크포인터가 새로 만든다 |
  | `var/photos/` | 올린 사진을 지운다 |
  | 일별 섭취·경고 | 그 시점의 `NUTRITION_ENGINE`으로 다시 계산한다 |

- 대화 메시지는 `checkpoints.db`에, 스레드 목록은 `app.db`의 `chat_threads`에 있다. 리셋은 둘을 함께 지우므로 서로 어긋나지 않는다. **체크포인트만 따로 지우지 않는다.** 스레드는 목록에 남는데 내용은 빈 대화가 된다.
- 리셋은 `var/logs/intake.jsonl`(섭취 추정 호출 로그)과 `backend/var/chroma_guidelines/`(색인)를 건드리지 않는다.
- `var/app.db`가 없으면 앱이 시작할 때 같은 절차로 자동 시드한다. `app.db`가 이미 있으면 앱을 다시 시작해도 데이터는 그대로다.
- sqlite3 셸이나 DB 브라우저가 DB를 열고 있으면 리셋이 거절된다. 닫고 다시 실행한다.
- 남겨야 할 기록이나 사진이 있으면 리셋 전에 `var/`를 통째로 복사해 둔다.

## 8. 기동과 확인

### 8.1 기동

```bash
cd backend
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

브라우저에서 `http://127.0.0.1:8000/`을 연다. 역할 선택 화면이 보이면 된다.

### 8.2 확인 목록

| 확인 | 명령 또는 방법 | 기대 결과 |
| --- | --- | --- |
| 서버 응답 | `curl http://127.0.0.1:8000/api/health` | `{"status":"ok"}` |
| 시연일 | `curl http://127.0.0.1:8000/api/meta` | `{"demo_date":"<5절 날짜>"}` |
| 시드 | `curl http://127.0.0.1:8000/api/patients` | 환자 10명. NS03의 `alert_level`이 `caution` |
| 검색 (Dense 경로) | 아래 8.3 | `status: ok` |
| 섭취 추정 | 화면 ①에서 기준 식전 사진, 화면 ②에서 식후 사진을 올린다 | 화면 ④에서 사진이 `done`이 된다 |
| 추천·대화 | 화면 ③에서 "추천 만들기"를 누르고, 대화로 "이 환자 단백질 보충 근거를 가이드라인에서 찾아줘"를 보낸다 | 카드가 생기고 답변에 근거가 붙는다. 서버 로그에 `BM25 fallback` 경고가 없다 |

헬스 체크는 서버가 응답하는지만 본다. 검색기 상태는 알려 주지 않는다.

### 8.3 검색기 단독 확인

`hybrid`는 색인이 없거나 OpenAI 호출이 실패해도 시작은 되고, 검색할 때마다 경고만 남긴 채 BM25만으로 동작한다. 이 상태는 화면에 드러나지 않는다. 시연 전에 아래 명령으로 Dense 경로가 살아 있는지 확인한다. OpenAI 임베딩 API를 한 번 호출한다.

```bash
cd backend
uv run python - <<'EOF'
import asyncio
from app.config import Settings
from app import wiring

search = wiring._build(wiring.GUIDELINE_SEARCHES, "guideline_search", Settings())
result = asyncio.run(search.search_with_details("elderly malnutrition protein intake", limit=3))
print("status:", result.status)
for hit in result.hits:
    print(" -", hit.doc_id, hit.section)
EOF
```

`status: ok`와 근거 3건이 나오면 된다. `degraded_bm25_fallback`이면 색인 위치(`backend/var/chroma_guidelines/active_pointer.json`)와 `OPENAI_API_KEY`를 확인한다. PDF를 읽는 동안 나오는 `fontTools is required…` 경고는 검색 결과에 영향이 없다.

### 8.4 (선택) 휴대폰에서 화면 ①② 쓰기

휴대폰으로 사진을 올리려면 PC와 휴대폰을 같은 와이파이에 두고 백엔드를 모든 인터페이스로 띄운다.

```bash
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

휴대폰 브라우저에서 `http://<PC의 IP 주소>:8000/`을 연다. macOS 방화벽이 연결을 막으면 허용한다. 접근 제어가 없는 서버이므로 공용 네트워크에서는 쓰지 않는다. 이 경로로 실기기에서 업로드하는 것은 아직 확인하지 않았다.

## 9. 시연 중 운영

- **처음 상태로 되돌리기**: 백엔드 종료 → `cd backend && uv run python -m scripts.seed --demo-date <시연일>` → 백엔드 시작 → 화면 새로 고침.
- **OpenAI API 장애**: `backend/.env`를 `GUIDELINE_SEARCH=bm25`로 바꾸고 백엔드를 다시 시작한다. 비용 없이 원문만으로 검색한다. 범위 밖 질의를 막는 장치가 `hybrid`보다 약하다.
- **Anthropic API 장애**: 해당 설정만 `fake`로 바꾸고 다시 시작한다(`INTAKE_ADAPTER`, `RECOMMENDER`, `AGENT`). `AGENT`를 바꿨으면 리셋한다. `fake`로 만든 대화 스레드를 `real`로 이어 쓰지 않고, 반대도 마찬가지다.
- **설정을 바꾼 뒤**: `NUTRITION_ENGINE`이나 `AGENT`를 바꿨으면 리셋까지 해야 한다. 나머지 설정은 백엔드 재시작만으로 반영된다.

## 10. 알려진 제약과 열린 문제

- **VLM 어댑터 활성화 조건**: 선행 조건이던 [#33](https://github.com/AI-SMTP/NutriSight/issues/33)(thinking·effort·`max_tokens` 명시)은 PR #51로 처리돼 닫혔다. 시연에서 `INTAKE_ADAPTER=claude`를 쓸지는 팀이 정하는 것을 제안한다.
- **비용과 지연**: `RECOMMENDER=real`과 `AGENT=real`은 기본 모델 `claude-sonnet-5-5`를 쓴다(2026-11-30 Opus 5.5와 비교한 뒤 바꾼 제안안). `AGENT_MODEL=claude-opus-5-5`로 되돌릴 수 있다. 측정값은 [추천 API 참조 문서](specs/patient-recommendation-api.md)와 [대화 참조 문서](specs/agent-chat.md)에 있다. 모델을 바꾸면 추천과 대화가 함께 바뀐다.
- **`hybrid_rerank`**: Reranker 모델 파일이 공지 파일에 들어 있지 않고 CPU 지연이 크다. 시연 기본값으로 쓰지 않는다.
- **색인 버전**: 공지 팩의 색인은 develop `4fdfedb` 기준으로 만들었다. 2026-11-30 develop(`5b5e74f`)의 추출기 판(v2.2), 절 ID 판(v2.0), 컬렉션 이름, 매니페스트 해시와 같은 것을 확인했다. 이 값들이 바뀌면 색인을 다시 만든다([RAG 가이드 5절 경로 B](rag-integration-guide.md#경로-b--직접-색인-openai-유료-호출-약-006)).

## 11. 확인 기록

2026-11-30 macOS, develop `5b5e74f`에서 확인했다.

- 공지 파일 2종의 ZIP 해시가 3.3절 표와 같고, 내부 체크섬이 모두 `OK`였다.
- 배치 후 원문 감사에서 승인 4종이 `approved_ready`였다.
- 8.3절 명령으로 `hybrid` 검색이 `status: ok`를 돌려줬다.
- 임시 `VAR_DIR`에서 5절 설정 전부(`INTAKE_ADAPTER=claude`, `GUIDELINE_SEARCH=hybrid`, `RECOMMENDER=real`, `AGENT=real`)로 백엔드가 시작됐고, 자동 시드 뒤 `/api/health`, `/api/meta`, `/api/patients`가 정상 응답했다.
- 화면에서 실제 사진 업로드, 추천 생성, 대화까지 이어지는 전체 흐름은 이 문서 작성 때 확인하지 않았다.
