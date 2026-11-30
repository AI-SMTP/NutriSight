# NutriSight — Claude VLM 백엔드 통합 가이드

## 1. 전달 상태
기준은 AI-SMTP `develop`이다. [PR #29](https://github.com/AI-SMTP/NutriSight/pull/29)로 Claude 어댑터, 관련 테스트, 이 문서가 develop에 병합됐다. 실제 백엔드 정상 처리 1건 검증의 기준 커밋은 [`4fdfedb`](https://github.com/AI-SMTP/NutriSight/commit/4fdfedba097e341dced405902c033107fc712251)다(§9.3 참조). 팀 기본 FakeEstimator는 유지한다.

기본값은 `fake`다. 활성화 전 선행 조건이던 [#33](https://github.com/AI-SMTP/NutriSight/issues/33)(thinking·effort·`max_tokens` 명시)은 [PR #51](https://github.com/AI-SMTP/NutriSight/pull/51)로 처리돼 닫혔고, 시연에서 `INTAKE_ADAPTER=claude`로 켤지는 팀 제안안을 따른다. 모델·프롬프트·응답 스키마는 비교 실험(`docs/vlm-experiment-report.md`)에 근거한 제안 구성이며 팀 최종 확정안이 아니다.

## 2. 파일 구성
| 파일(backend 기준) | 역할 |
|---|---|
| app/intake/claude_estimator.py | Claude 호출, 구조화 응답 검증, 공통 타입 변환, 예외 처리 |
| app/intake/image_preprocessing.py | 이미지 경로 및 파일 검증, JPEG 전처리 |
| app/config.py | SecretStr 기반 API 키 설정 |
| app/wiring.py | claude 어댑터 등록 및 클라이언트 생성 |
| pyproject.toml, uv.lock | 의존성 관리 |
| tests/test_claude_estimator.py | VLM 및 통합 테스트 |
| scripts/eval_intake.py | 어댑터 평가 CLI |

## 3. 설치 및 설정
기본값은 `fake`다. Claude 어댑터를 켤지는 팀 제안안을 따른다(§1). 이 절의 설정과 명령은 로컬 검증·재현용이다.

### 3.1 실제 호출에 필요한 설정
`backend/.env` 또는 환경 변수:

```dotenv
INTAKE_ADAPTER=claude
ANTHROPIC_API_KEY=<팀에서 제공한 API 키>
```

키는 Git에 커밋하지 않는다. 기본값은 fake이며, claude 선택 시 키 누락/공백은 ConfigError를 발생시킨다. 이미지 허용 루트는 `storage_paths(settings).photos_dir.resolve()`이다. Python 3.12, anthropic 2.14.0, Pillow 13.0.0, Pydantic 2.14.4 환경에서 검증했다.

환경 변수 우선순위는 셸 환경 변수 > `backend/.env` > 코드 기본값(`app/config.py`)이다.

### 3.2 함께 쓰는 기존 기본값
| 환경 변수 | 기본값 | 역할 |
|---|---|---|
| `NUTRITION_ENGINE` | `rule` | 규칙 기반 영양 계산 |
| `PATIENT_DATA` | `sqlite` | 환자 데이터 저장 |
| `GUIDELINE_SEARCH` | `fake` | 가이드라인 검색 구현 |
| `RECOMMENDER` | `fake` | 추천 구현 |
| `AGENT` | `fake` | 대화 에이전트 구현 |
| `INTAKE_WORKERS` | `2` | 분석 실행기 워커 수 |
| `INTAKE_TIMEOUT_S` | `60` | 분석 실행기 시간 제한(초) |
| `INTAKE_AUTO_RETRIES` | `1` | 분석 실행기 자동 재시도 횟수 |
| `INTAKE_RETRY_DELAY_S` | `2.0` | 자동 재시도 전 대기(초). 429·529 같은 일시 장애에 바로 다시 부르지 않는다 |
| `INTAKE_MODEL` | `claude-sonnet-5-5` | `INTAKE_ADAPTER=claude`가 부르는 모델 ID |

재시도는 실행기(`INTAKE_AUTO_RETRIES`·`INTAKE_RETRY_DELAY_S`)만 하고 어댑터의 SDK는 `max_retries=0`이다. SDK `timeout`은 `INTAKE_TIMEOUT_S`와 같은 값이다. 실행기의 `asyncio.wait_for`가 전처리를 포함한 추정 한 번 전체의 상한이고, SDK 값은 httpx 단계별 상한이라 실행기보다 늦게 끝나지 않는다. 앱과 평가 스크립트(`scripts/eval_intake.py`)는 같은 생성 함수(`app.wiring.build_claude_estimator`)를 쓴다. `base_url`은 키 유출을 막으려고 `https://api.anthropic.com`으로 고정하며 `ANTHROPIC_BASE_URL`을 따르지 않는다. 기존 실행 데이터와 분리하려면 선택 설정 `VAR_DIR`로 저장 경로를 따로 지정할 수 있다(Claude 호출의 필수 설정은 아니다).

### 3.3 실행 명령
저장소 루트에서:

```bash
cd backend
uv sync --locked              # 의존성 준비가 필요할 때
uv run --no-sync fastapi dev
```

Python 3.12.16 환경에서 검증했다. 서버 주소는 `http://127.0.0.1:8000`이며 `GET /api/health`가 HTTP 200과 `{"status":"ok"}`를 반환하면 기동된 것이다.

### 3.4 지원 환경
Windows 네이티브에서는 앱 잠금이 Unix 전용 `fcntl`을 import하므로 백엔드를 기동할 수 없다([#25](https://github.com/AI-SMTP/NutriSight/issues/25)). 실제 백엔드 검증(§9.3)은 WSL2 Ubuntu 24.04에서 수행했다.

## 4. 서비스 호출 및 계약
설계 원칙은 API 라우터와 Agent가 동일한 분석 실행기/IntakeEstimator 서비스를 사용하고 모델을 직접 중복 호출하지 않는 것이다. 실제 검증은 사진 업로드 API를 통한 정상 처리 경로 1건뿐이며(§9.3), 에이전트 경유 VLM 호출은 검증하지 않았다.

```python
from pathlib import Path
from app.intake.types import EstimationRequest, SlotSpec

request = EstimationRequest(
    meal_order_id="example-order",
    baseline_image=Path("/example/var/photos/before.jpg"),
    post_image=Path("/example/var/photos/after.jpg"),
    slots=(SlotSpec("slot_1", "잡곡밥", 150.0, "bottom_left"),),
)
result = await estimator.estimate(request)
```

위 경로와 위치는 사용 예시이며 실제 팀 배식 정보로 대체한다. estimator는 팀 Wiring에서 구성한 인스턴스를 사용한다. 미배식 슬롯(served_g=0)은 상위 실행기에서 제외한다. 현재 Claude 어댑터는 빈 요청, 빈 ID, 중복 ID를 거부하며 요청 슬롯 개수는 동적이다. 모든 슬롯이 미배식인 경우의 처리 경계는 [#37](https://github.com/AI-SMTP/NutriSight/issues/37)의 협의 항목이다.

입력: meal_order_id, baseline_image, post_image, slots(SlotSpec: slot_id, menu_name, served_g, position). Claude에 전송되는 것은 두 이미지와 slot_id, menu_name, position이며 주문 ID와 배식 중량은 전송하지 않는다.

출력: EstimationResult(meal_order_id, slots, image_status, image_issues, estimate_basis, model_id, latency_ms, raw_response). 각 SlotEstimate는 slot_id, intake_fraction_est, status, quality_issues, note를 포함한다. estimate_basis는 `vlm:claude`이다.

- estimated: 0.0~1.0, 0.1 단위. not_determinable: null. 0.0(시각적 변화 없음)과 null(판단 불가)을 구분한다.
- 복합 주식이나 국물과 건더기는 한 슬롯 단위로 처리한다.
- 품질 코드: blur, occluded, angle, lighting, tray_mismatch. 적절한 코드가 없으면 빈 배열 허용.
- 요청 슬롯만 정확히 한 번씩 반환하고 요청 순서로 정렬한다.
- 이미지 전체 판단 불가 시 모든 슬롯 판단 불가. 부분 판단 불가 슬롯은 상위 집계에서 수치로 대체하지 않는다.
- 1.0은 시각적 잔량이 거의 없음을 의미하며 실제 완전 섭취 보증이 아니다.

## 5. 전처리와 호출 설정
허용 루트 외 경로, 비정상 파일 및 JPEG/PNG 이외 콘텐츠를 거부한다. 경로는 Wiring이 주입한 신뢰된 사진 루트를 기준으로 `resolve` 후 포함 관계를 검사하므로 심볼릭 링크로 루트 밖을 가리키는 경로도 거부된다. 파일을 연 뒤 `fstat`으로 검사한 파일과 연 파일이 같은지 다시 확인한다. 이미지는 확장자가 아니라 콘텐츠를 디코딩해 `verify`/`load`로 검증한다. 파일 크기 10MiB, 원본 최대 변 8192px, 최대 2400만 픽셀 제한 및 Pillow 이미지 폭탄 방어를 적용한다. 이 상한은 `app/intake/image_limits.py`에 있고, 업로드 정규화가 긴 변을 3072px 이하로 줄여 저장하므로 업로드된 사진은 이 상한에 걸리지 않는다. 상한 검사는 업로드를 거치지 않은 파일에 대한 방어선으로 남긴다. EXIF 방향 보정, 투명 배경 흰색 합성, RGB, LANCZOS 축소, 최대 긴 변 1536px, JPEG 품질 85를 적용하고, 작은 이미지는 확대하지 않으며 메타데이터를 제거한다. 두 이미지는 `asyncio.to_thread`/`gather`로 함께 전처리하고, 두 이미지를 모두 검증한 후에만 API를 호출한다. 한 요청에 Base64 이미지 블록 두 개와 슬롯 JSON을 함께 보낸다.

제안 모델 claude-sonnet-5-5(`INTAKE_MODEL`로 변경 가능), V3 프롬프트, Schema B, max_tokens=1600(실험 당시, 현재 코드는 16000으로 PR #51), timeout=`INTAKE_TIMEOUT_S`(기본 60초), SDK max_retries=0. Structured output JSON Schema와 Pydantic 검증을 함께 적용한다. 응답 중단 사유가 end_turn이 아니거나 슬롯 계약을 위반하면 결과를 사용하지 않는다. `max_tokens`는 thinking을 포함한 총 응답 토큰 상한이다. thinking·effort는 지정하지 않으므로 모델 기본값(adaptive thinking, effort high)으로 동작하며, 비교 실험도 같은 조건이었다. 1600에서 thinking이 길어지면 본문이 끊겨 PR #51에서 16000으로 올리고 근거를 코드 주석에 적었다(#33).

## 6. 오류 및 운영 로그 연계
| 유형 | 처리 |
|---|---|
| EstimationInputError | 요청·이미지 입력 오류(빈 칸 목록, 중복 칸 ID, 허용 디렉터리 밖 경로, 읽을 수 없거나 상한을 넘는 사진). `ValueError` 하위 유형. API 호출 전에 차단하며, 실행기는 재시도하지 않고 `intake: invalid input: <사유>`로 실패 처리한다(#37) |
| ClaudeAPIError | EstimationError 하위 유형. HTTP 상태, 오류 유형/분류/코드, 마스킹 메시지 제공 |
| ClaudeResponseError | `EstimationResponseError`(공통 형식 오류) 하위 유형. 유효하지 않은 응답 거부, model_id/latency_ms/raw_response 제공. 실행기는 재시도하지 않고 원문을 분석 로그에 남긴다 |
| not_determinable | 정상적인 판단 불가 결과로 처리, 임의 수치 생성 금지 |

배식 칸이 하나도 없는 발주는 어댑터마다 다르게 다루지 않도록 실행기가 추정기를 부르기 전에 `intake: invalid input: no served slots`로 실패 처리한다. 평가용 `on_exchange` 훅은 API 호출이 끝나면(실패해도) 불리며, 훅의 예외는 로그만 남기고 결과나 원래 예외를 가리지 않는다.

Wiring은 `INTAKE_ADAPTER=claude`가 선택됐을 때만 Claude 어댑터와 SDK를 함수 안에서 import(lazy import)하고 API 키를 검증한다. 선택하지 않으면 기본 Fake를 그대로 쓴다.

API 예외는 `from None`으로 일반 traceback의 원본 SDK 예외 표시를 억제한다. 메시지 마스킹은 모든 형태의 민감정보 제거를 보증하지 않으므로 원본 응답·로그 접근을 제한한다.

팀 분석 실행기에서 `var/logs/intake.jsonl`에 photo_id와 결과 메타데이터를 연계하고 작업 성공/실패 상태를 관리한다. 입력 이미지, API 키, 인증 헤더를 로그에 남기지 않는다. 실패 시 원본 응답 저장 정책은 팀 규격을 따르되 개인정보 보호를 적용한다. 재시도는 상위 실행기의 팀 정책(외부 호출 실패·시간 초과만 자동 재시도 1회, 응답 형식 오류는 재시도 없이 원문 기록, 입력 오류는 재시도 없이 실패)에 맡기며 어댑터는 반복 호출하거나 fake로 자동 대체하지 않는다. 이미지 전체 판단 불가 및 부분 판단 불가의 저장·집계 처리는 팀 규격에 따른다. 분석 로그(`var/logs/intake.jsonl`) 연계는 실제 백엔드 1건에서 확인했고(§9.3), 재시도·최종 실패·판단 불가 저장은 실제 호출로 검증하지 않았다(실행기 테스트로만 확인, §10).

## 7. 클라이언트 종료
`ClaudeIntakeEstimator.aclose()`는 선택 계약 `ClosableEstimator`(`app/intake/types.py`)를 따른다. 앱 lifespan은 런타임 종료(분석 워커 취소·실행 중 쓰기 대기) 뒤, 체크포인터 닫기 전에 이를 불러 Claude 클라이언트를 닫는다. 시작이 잠금 획득 뒤에 실패해도 같은 정리 순서로 닫힌다. Fake처럼 `aclose`가 없는 추정기는 건너뛴다(#36).

## 8. 평가 스크립트 실행
backend 디렉터리에서:

```bash
uv run --no-sync python -m scripts.eval_intake --help
uv run --no-sync python -m scripts.eval_intake ../var/intake_eval/request_01.json --image-root ../var/intake_eval/images
```

두 번째 명령은 실제 API를 호출한다. 요청 JSON과 이미지는 별도로 준비해야 하며 현재 팀 브랜치에 실험 사진을 포함하지 않는다. 이미지 경로는 요청 JSON 파일 기준 상대 경로로 해석한다. 요청 예시:

```json
{
  "meal_order_id": "eval-01",
  "baseline_image": "images/before.jpg",
  "post_image": "images/after_01.jpg",
  "slots": [{"slot_id": "slot_1", "menu_name": "잡곡밥", "served_g": 150.0, "position": "bottom_left"}]
}
```

CLI는 팀 공통 결과 JSON을 표준 출력으로 반환하고 비동기 context manager로 SDK 클라이언트를 정리한다. 독립 실험의 버전 비교 및 JSONL 통계 기록 기능은 이 CLI에 이식하지 않았다. CLI help 및 import는 검증했다. 평가 CLI를 통한 실제 API 호출은 검증하지 않았다(§10).

## 9. 테스트 및 검증 결과

9.1·9.2는 기록용 과거 수치다. 현재 수치는 9.2.1을 본다.

### 9.1 독립 단위 테스트 (Windows, 통합 전)
- Windows에서 순수 VLM 독립 단위 테스트 38 passed, 2 skipped, 0 failed. 팀 공통 conftest·`app.main`이 Unix 전용 `fcntl`을 import해 원본 테스트를 수집할 수 없어, 앱 의존 테스트와 공통 계약 클래스를 뺀 범위를 `pytest --noconftest`로 실행했다. skip 2개는 심볼릭 링크 생성 제한에 따른 경로 탈출 검사다.
- V3 B 프롬프트가 독립 프로젝트와 완전 일치(2529자)함을 확인했다.

### 9.2 PR #29 병합 직전 원본 테스트 (macOS)
| 대상 | 결과 |
|---|---|
| VLM 테스트 | 75 passed |
| 전체 백엔드 | 1481 passed / 1 skipped (skip 1건은 기존 develop RAG 테스트) |
| 정적 검사 | Ruff 통과, Pyright 0 errors |

Windows에서 실행하지 못한 공통 계약·Wiring·심볼릭 링크 테스트를 포함한 원본 테스트다. 통합 과정에서 RAG 검색기 등록과 Claude 어댑터 등록이 함께 유지되도록 `wiring.py`·`pyproject.toml`·`uv.lock` 충돌을 해결했다([`c68b598`](https://github.com/AI-SMTP/NutriSight/commit/c68b598a959b108efeec243f6d4c8680405a0bd6)). Pyright 오류 17건을 고치면서 float Literal을 float + `WithJsonSchema`(enum) + validator로 바꿔 JSON `true`가 1.0으로 통과하는 문제를 막았다([`7a4bc7e`](https://github.com/AI-SMTP/NutriSight/commit/7a4bc7eaa395a64c773e9eb4905418d3a76a8068)). 모델에 보내는 Schema B는 개선 전후 같도록 테스트로 고정해 비교 실험의 응답 스키마 조건을 유지했다.

### 9.2.1 현재 develop 기준 (#37 반영, macOS)
| 대상 | 결과 |
|---|---|
| Claude 어댑터 테스트 (`tests/test_claude_estimator.py`, `tests/intake/test_claude_exchange_hook.py`) | 82 passed |
| 전체 백엔드 | 2713 passed |
| 정적 검사 | Ruff 통과, Pyright 0 errors |

이후 PR(#51, #55 등)에서 늘어난 호출 설정·재시도 대기·종료 연계·입력 오류 테스트를 포함한다.

### 9.3 실제 백엔드 정상 처리 1건 검증
**환경·범위**: develop [`4fdfedb`](https://github.com/AI-SMTP/NutriSight/commit/4fdfedba097e341dced405902c033107fc712251), WSL2 Ubuntu 24.04, Python 3.12.16, 기존 uv lock 유지. `INTAKE_ADAPTER=claude`, `NUTRITION_ENGINE=rule`, `PATIENT_DATA=sqlite`, 격리 저장 경로(`VAR_DIR`) 사용. 모의 환자 1명의 6칸 발주 1건에 식전·식후 사진 한 쌍을 넣었다. 호출 설정(V3 프롬프트, Schema B, `max_tokens=1600`, timeout 60초, SDK `max_retries=0`)은 바꾸지 않았다. 이 결과는 모델 정확도·영양성분 정확도·운영 안정성 평가가 아니며, #33 해결이나 공통 서비스 활성화 승인을 뜻하지 않는다.

| 요청 | 응답 |
|---|---|
| `GET /api/health` | HTTP 200 |
| `POST /api/meals/{date}/{meal}/baseline` | HTTP 201 Created |
| `POST /api/photos` | HTTP 202 Accepted, `queued` |
| `GET /api/photos?date={date}&meal={meal}` | HTTP 200 |
| `GET /api/meals/{date}/{meal}` | HTTP 200 |

- **상태 전이**: `queued` → `analyzing`/`intake` → `done`/`alert`, 최종 `outcome=no_change`, `error=null`. 분석 로그(`intake.jsonl`)에서 `estimator=claude`, `model_id=claude-sonnet-5-5`, `image_status=estimated`를 확인했다.
- **반환·저장**: 6칸 반환값과 `slot_intakes` 저장값이 6/6 일치했다(칸별 0.3·0.0·0.3·0.5·0.2·0.1). 누락·중복이 없고 0.0~1.0·0.1 단위를 지켰으며, 전체 이미지와 각 칸의 품질 배열은 비어 있고 `note`가 포함됐다. 모든 칸에 `estimate_basis=vlm:claude`가 저장돼 Fake가 아닌 Claude 경로임을 확인했다.
- **후속 저장**: `meal_orders`에 `ordered`/`recorded`, `incomplete=0`, 열량·단백질 추정값이 저장됐고, `daily_intakes`가 갱신됐으며, `alerts`에 `caution` 판정이 저장됐다. 열량·단백질은 합성 식단의 영양소 값에 섭취율을 적용한 계산값이며 영양성분 정확도 검증이 아니다. `data_source=mock`은 합성 발주 데이터의 출처이지 Fake 추정기를 뜻하지 않는다. 경고 상승이나 추천 생성이 일어난 사례는 아니다.
- **처리 시간**: Claude 추정기 12.86초(`latency_ms`)는 이미지 전처리부터 API 호출 종료까지 어댑터가 잰 값이며 순수 모델 추론 시간이 아니다. 백엔드 전체 약 12.94초는 사진의 `uploaded_at`부터 최종 `updated_at`까지의 차이이며 HTTP 업로드 시작 기준이 아니다.
- 확인한 서버 로그 구간에 WARNING/ERROR가 없었다.

### 9.4 재현 명령
아래 요청은 실제 Claude API를 호출한다. 해당 날짜의 끼니·발주 정보를 먼저 확인하고 실행한다. 기준 사진을 등록하면 그 끼니의 기존 식후 사진이 다시 분석 대기열에 들어가 추가 호출이 생길 수 있으므로 격리한 `VAR_DIR`에서 실행한다. 공통 서비스 활성화 절차가 아니다.

```bash
BASE_URL="http://127.0.0.1:8000"
# 응답의 demo_date를 확인해 DEMO_DATE에 넣는다.
curl -sS "$BASE_URL/api/meta" | python3 -m json.tool --no-ensure-ascii
DEMO_DATE="<demo_date>"
MEAL="lunch"
PATIENT_ID="<모의 환자 ID>"
IMAGE_DIR="/path/to/test/images"

# 기준 사진 등록
curl -sS -i -X POST \
  "$BASE_URL/api/meals/$DEMO_DATE/$MEAL/baseline" \
  -F "file=@${IMAGE_DIR}/before.jpg;type=image/jpeg"

# 식후 사진 등록 및 분석 요청
curl -sS -i -X POST "$BASE_URL/api/photos" \
  -F "file=@${IMAGE_DIR}/after_01.jpg;type=image/jpeg" \
  -F "patient_id=$PATIENT_ID" \
  -F "date=$DEMO_DATE" \
  -F "meal=$MEAL"

# 분석 상태 및 끼니 기록 조회
curl -sS "$BASE_URL/api/photos?date=$DEMO_DATE&meal=$MEAL" \
  | python3 -m json.tool --no-ensure-ascii
curl -sS "$BASE_URL/api/meals/$DEMO_DATE/$MEAL" \
  | python3 -m json.tool --no-ensure-ascii
```

단위 테스트와 커버리지는 backend 디렉터리에서:

```bash
uv run --no-sync pytest tests/test_claude_estimator.py -v
uv run --no-sync pytest --cov=app
```

## 10. 팀 통합 체크리스트
- [x] 원본 VLM 테스트와 전체 회귀 테스트 실행(심볼릭 링크 포함). Linux가 아니라 macOS 원본 테스트로 확인했다(§9.2).
- [x] Claude 선택 및 설정 키/사진 경로 확인, fake 기본 동작 유지 확인.
- [x] 실제 백엔드 분석 실행기에서 동일 서비스 호출 및 결과 저장 확인(§9.3).
- [x] 분석 로그(`intake.jsonl`) 연계 확인.
- [x] 재시도·최종 실패·판단 불가·입력 오류 처리 연결 확인. 실행기 테스트(`tests/jobs/test_pipeline.py`, `test_pipeline_input_errors.py`)가 대역 추정기로 확인한다. 실제 Claude 호출로는 검증하지 않았다(§10.1).
- [x] 앱 종료 시 aclose 연결 확인. 런타임 종료 뒤 클라이언트가 한 번 닫히는 것을 `test_app_shutdown_closes_claude_client_after_runtime`이 확인한다(#36).
- [x] 실제 시연 경로(사진 업로드 API)에서 API 정상 응답 확인. 평가 CLI의 실제 API 호출은 검증하지 않았다.

### 10.1 미검증 경로
실제 Claude 호출로 지나가 보지 않은 경로다. 실행기 처리 자체는 대역 추정기 테스트로 확인했다.

- 이미지 또는 칸의 `not_determinable`
- 자동 재시도와 최종 실패
- `max_tokens` 중단
- 경고 상승에 따른 추천 생성
- 에이전트 경유 VLM 호출

### 10.2 후속 이슈
2026-11-30 기준 모두 처리돼 닫혔다(#37은 이 문서를 갱신한 PR로 닫는다).

| 이슈 | 후속 처리 항목 |
|---|---|
| [#33](https://github.com/AI-SMTP/NutriSight/issues/33) | thinking·effort·`max_tokens` 명시. 공통 서비스 활성화 전 처리 필요 |
| [#34](https://github.com/AI-SMTP/NutriSight/issues/34) | 응답 형식 오류의 재시도와 원문 분석 로그 저장 정책 |
| [#35](https://github.com/AI-SMTP/NutriSight/issues/35) | 업로드 허용 범위와 어댑터 이미지 상한 정합 |
| [#36](https://github.com/AI-SMTP/NutriSight/issues/36) | 호출 설정 이관, 실행기 시간 제한과의 관계, `aclose` 종료 연계 |
| [#37](https://github.com/AI-SMTP/NutriSight/issues/37) | 입력 오류 예외 정의, 평가 스크립트·저장소 규칙 정합, 문서 정합 |

실측 중량 및 MAE는 팀 합의에 따라 이번 프로젝트 범위에서 제외하며 통합 체크리스트에 포함하지 않는다([#13](https://github.com/AI-SMTP/NutriSight/issues/13)).
