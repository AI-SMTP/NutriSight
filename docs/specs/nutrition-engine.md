# 규칙 기반 영양 엔진

> `NutritionEngine` 계약의 네 메서드를 `docs/nutrition-algorithm.md` 규칙대로 구현한 `RuleBasedNutritionEngine`과 2025 섭취기준 표, 계약·업무·시드 검산 테스트 (팀 제안안 기준).

## 개요

`RuleBasedNutritionEngine`은 `NutritionEngine` 프로토콜(`app/nutrition/types.py`)을 구현한 판단 알고리즘이다. 상태가 없고(생성자 인자·인스턴스 속성 없음), 네 메서드는 모두 동기 순수 함수다. 입력 tuple·dataclass를 고치지 않고, 외부 호출·로그·시각 조회를 하지 않으며, 결과를 반올림하지 않는다(반올림은 표시 단계가 한다).

- 네 메서드: `meal_nutrients`(끼니 영양량), `daily_target`(하루 목표), `daily_intake`(하루 섭취 한 행), `evaluate_alert`(7일 창 섭취 부족 경고).
- 아직 `wiring.NUTRITION_ENGINES`에 등록하지 않았다. 앱의 기본 엔진은 `FakeNutritionEngine`이다(목표 1,500 kcal, 판정 `none` 고정).
- 이름·단위·상태 값은 `docs/data-model.md`를 정본으로 따른다.

### 등록 전 사용 방법

앱 설정과 등록부를 거치지 않고 인스턴스를 직접 만들어 쓴다.

```python
from app.nutrition.engine import RuleBasedNutritionEngine
from app.storage.seed import build_database, load_seed_file

engine = RuleBasedNutritionEngine()
build_database(db_path, load_seed_file(seed_path), demo_date, engine)
```

등록 방법, 시연 전 `NUTRITION_ENGINE` 변경, 앱을 끈 상태의 리셋(`uv run python -m scripts.seed`)은 `docs/specs/storage-seed.md`의 '시연 전 준비'를 따른다. 기존 `app.db`는 앱 시작만으로 파생 테이블을 다시 계산하지 않으므로 엔진을 바꾸면 리셋이 필요하다.

## 구조 / 스키마

```
backend/
  app/nutrition/
    engine.py      RuleBasedNutritionEngine 네 메서드, 모듈 상수, 내부 검증·집계 함수
    kdri.py        KdriValues, KdriBand, KDRI_2025 표, kdri_target(sex, age)
  tests/
    test_nutrition_engine.py        계약 하위 클래스, kdri 표, meal_nutrients·daily_target·daily_intake 업무 테스트
    test_nutrition_engine_alert.py  evaluate_alert 업무 테스트 (파일 800줄 제한으로 분리)
    test_nutrition_engine_seed.py   시드 D-1 검산, NS03·NS05 시연 전환 검산
```

### 모듈 상수 (`engine.py`)

| 상수 | 값 | 쓰임 |
| --- | --- | --- |
| `ESPEN_ENERGY_KCAL_PER_KG` | 30.0 | 체중 기반 에너지 목표 |
| `ESPEN_PROTEIN_G_PER_KG` | 1.0 | 체중 기반 단백질 목표 |
| `MEALS_PER_DAY` | 3 | 기록 끼니의 하루 환산 |
| `PCT_SCALE` | 100.0 | 비율을 %로 바꿈 |

경고 임계값과 기간(75%, 7일, 50%, 5일)은 상수로 두지 않고 `AlertRules` 인자에서만 읽는다.

### `KDRI_2025` (`kdri.py`)

- `KdriValues(energy_kcal, protein_g)`와 `KdriBand(min_age, male, female)`는 frozen dataclass다. `KdriBand.for_sex(sex)`가 성별 값을 고른다.
- `KDRI_2025`는 `min_age` 오름차순 tuple이다. 나이가 `min_age` 이상인 마지막 구간을 쓴다.

| 연령 | 남성 (kcal / g) | 여성 (kcal / g) |
| --- | --- | --- |
| 19–29 | 2,600 / 65 | 2,000 / 55 |
| 30–49 | 2,500 / 65 | 1,900 / 50 |
| 50–64 | 2,200 / 60 | 1,700 / 50 |
| 65–74 | 2,000 / 60 | 1,600 / 50 |
| 75 이상 | 1,900 / 60 | 1,500 / 50 |

- `kdri_target(sex, age)`는 `source = kdri`인 `DailyTarget`을 돌려준다.
- 19세 미만(음수 포함)은 첫 구간(19–29세) 값을 쓴다. 계약상 목표를 항상 돌려줘야 하기 때문이다.

## 동작

### `meal_nutrients(slot_intakes, plan_slots)`

`plan_slots`를 `slot_id`로 찾아 칸별 섭취와 연결한다. 입력 순서는 결과에 영향이 없다.

| 칸 | 처리 |
| --- | --- |
| `slot_intakes`에 있고 `plan_slots`에 없음 | `ValueError` (메시지에 칸 ID) |
| `estimated` | `intake_fraction_est`가 `None`이거나 0 미만·1 초과면 `ValueError`. 맞으면 `fraction × energy_kcal`, `fraction × protein_g`를 더한다. `0.0`은 확인된 0%다 |
| `not_determinable` | 섭취율을 보지 않고 합계에서 뺀다. 하나라도 있으면 `incomplete = True` |
| `plan_slots`에만 있음(미배식 칸 포함) | 더하지 않고 `incomplete`에도 영향이 없다 |

칸이 하나도 없으면 `0.0`, `0.0`, `incomplete = False`다.

### `daily_target(profile, targets, weights, on)`

| 순서 | 조건 | 결과 |
| --- | --- | --- |
| 1 | `effective_from <= on`인 `targets` 중 `effective_from`이 가장 늦은 것 | 그 기록의 kcal·g와 `source`(시드는 모두 `team_set`) |
| 2 | 1이 없고 `measured_on <= on`인 `weights` 중 `measured_on`이 가장 늦은 것 | `weight_kg × 30` kcal, `weight_kg × 1.0` g, `espen_weight` |
| 3 | 1·2가 없음 | `kdri_target(profile.sex, on.year - profile.birth_year)`, `kdri` |

- `on` 이후 날짜의 기록은 무시한다.
- 날짜가 다른 기록끼리는 입력 순서에 기대지 않는다. 같은 날짜 기록이 여럿이면 입력 순서상 마지막을 쓴다(저장소는 `(patient_id, 날짜)` 기본 키라 실제로는 생기지 않는다).
- 선택된 체중이 0 이하이거나 NaN·무한대면 `ValueError`. 선택되지 않은 체중(목표가 우선하거나 더 오래된 체중)은 검사하지 않는다.
- 선택된 목표 기록의 kcal·g는 이 단계에서 검사하지 않는다. 목표 검사는 `daily_intake`가 한다.

### `daily_intake(on, meals, target)`

| 발주 상태 | 기록 상태 | 합계 | 건수 |
| --- | --- | --- | --- |
| `ordered` | `recorded` | 포함 | `recorded_meals` |
| `ordered` | `not_recorded`·`not_determinable`·`failed` | 제외 | `unrecorded_meals` |
| `ordered` | `pending` | 제외 | 세지 않음 |
| `npo`·`cancelled` | 무관 | 제외 | `npo_meals` |

- 기록 끼니가 1개 이상이면 `energy_kcal`·`protein_g`는 합계이고 `energy_pct = energy_kcal × 3 ÷ recorded_meals ÷ target.energy_kcal × 100`이다. 단백질도 같다. 상한은 없다(예: 목표 1,500 kcal에서 유일한 기록 끼니 600 kcal이면 120%).
- 기록 끼니가 0개면 합계와 %는 `None`이다.
- 반환 `DailyIntake.on`·`target`은 받은 값 그대로다. 끼니 종류(`meal`)는 집계에 쓰지 않고, 같은 끼니가 두 번 들어오면 그대로 센다.

`ValueError` 조건:

| 조건 | 검사 시점 |
| --- | --- |
| `target.energy_kcal` 또는 `target.protein_g`가 0 이하이거나 NaN·무한대 | 기록 끼니 유무와 무관하게 먼저 검사 |
| `ordered` + `recorded` 끼니의 `energy_kcal_est` 또는 `protein_g_est`가 `None` | 기록 끼니 합산 중 |
| 같은 추정치가 음수이거나 NaN·무한대 | 기록 끼니 합산 중 |

추정치 `0`은 확인된 0으로 받는다. 추정치 누락을 `0`으로 바꾸면 섭취 부족이 실제보다 커 보여서 오류로 처리한다.

### `evaluate_alert(history, rules, on)`

1. `rules.caution_window_days` 또는 `rules.warning_consecutive_days`가 1 미만이면 `ValueError`.
2. `history` 전체에 같은 날짜 행이 둘 이상이면(창 안팎 무관) `ValueError`.
3. 창은 `[on - (caution_window_days - 1), on]`의 달력 날짜다. 창 밖 행은 무시한다. 시드 적재는 관찰 시작일부터의 이력 전체를 넘기므로 창 필터는 엔진이 한다.
4. 영양소(에너지, 단백질)마다 창의 날짜를 오래된 날부터 본다.
   - `avg_pct`: 행이 있고 그 영양소 %가 `None`이 아닌 날의 산술 평균. 그런 날이 없으면 `None`.
   - `low_days_streak`: 값이 `warning_pct` 이하인 날이 이어진 최장 길이. 행이 없거나 %가 `None`인 날은 연속을 끊는다.
5. 수준은 다음 우선순위로 고른다.

| 수준 | 조건 | `nutrients` |
| --- | --- | --- |
| `warning` | 최장 연속이 `warning_consecutive_days` 이상인 영양소가 있음 | 그 영양소들 |
| `caution` | 경고가 아니고 `avg_pct < caution_avg_pct`인 영양소가 있음 | 그 영양소들 |
| `none` | 그 밖 | `()` |

   `nutrients` 순서는 `energy`, `protein`이다. 평균 75.0%는 주의가 아니고 74.9%는 주의다. 50.0%는 연속에 포함한다.
6. 반환값
   - `evidence`: 수준과 무관하게 에너지·단백질 두 항목(이 순서). 값이 없는 영양소는 `avg_pct = None`, `low_days_streak = 0`.
   - `period_start`·`period_end`: 창 안에 계산 가능한 %가 하나라도 있으면 창 첫날과 `on`, 없으면 둘 다 `None`(이때 수준은 `none`).
   - `unrecorded_meals`: 창 안 행의 `unrecorded_meals` 합계. `npo_meals`는 더하지 않는다.

최소 기록 일수는 두지 않는다. 값이 없으면 `none`이다.

## 테스트

`backend/`에서 `uv run pytest tests/test_nutrition_engine*.py`로 실행한다. 실수는 `pytest.approx`로 비교하고 경계값은 `parametrize`로 묶는다.

### 계약·업무 테스트

- `TestRuleBasedNutritionContract`: `NutritionEngineContract`(`tests/contracts/nutrition.py`)를 상속해 `engine` 픽스처만 실제 엔진으로 바꾼다.
- `docs/nutrition-algorithm.md` 6절 표의 모든 행을 업무 테스트로 만든다. 칸 연결·미등록 칸, `estimated` 섭취율 오류, 목표 선택 순서, KDRI 연령 구간, 끼니 상태별 집계, ×3 환산, 추정치 누락, 평균·연속 경계, 연속 중단, 영양소별 연속, 경고 우선순위, 창 이동 재평가, 계산 값 없음, 같은 날짜 행이 해당한다.
- 그 밖에 다음을 검증한다.

| 입력 | 기대 |
| --- | --- |
| 날짜가 다른 목표·체중 이력을 섞은 순서 | 정렬한 입력과 같은 결과 |
| 같은 날짜 목표·체중 두 개 | 입력 순서상 마지막 값 |
| 선택된 체중 0·음수·NaN·무한대, 목표 kcal·g 0·NaN·무한대 | `ValueError` |
| 목표가 적용되거나 더 오래된 비정상 체중 | 검사하지 않고 무시 |
| 기록 끼니의 추정치가 음수·NaN·무한대 | `ValueError` (0은 허용) |
| `AlertRules(caution_window_days=0)` | `ValueError` |
| 창 밖(창 첫날 전날, `on` 다음 날)의 저섭취 행 | 무시 |
| `npo_meals`가 있는 날 | `unrecorded_meals` 합계에 더하지 않음 |
| 칸이 없는 끼니 | 0, 0, `incomplete = False` |
| 임계값을 바꾼 `AlertRules` | 판정이 규칙 인자를 따름 |
| `KDRI_2025` | `min_age` 오름차순, 19세 미만은 19–29세 값 |
| 엔진 인스턴스 | 상태 없음 |

### 시드 검산 테스트 (`test_nutrition_engine_seed.py`)

`tmp_path_factory` 경로에 저장소의 `data/seed/demo_seed.json`을 이 엔진으로 적재한다(시연일 고정 `2026-11-27`). 평균은 `approx(abs=0.05)`로 비교한다.

D-1 `alerts` 행은 환자 10명 모두 아래 표와 같다.

| 환자 | 수준 | 영양소 | 평균 (에너지 · 단백질) | 최장 연속 |
| --- | --- | --- | --- | --- |
| NS09 | warning | energy, protein | 46.2 · 53.3 | 5 · 5 |
| NS04 | warning | protein | 57.3 · 43.1 | 0 · 7 |
| NS03 | caution | energy, protein | 35.8 · 39.0 | 4 · 4 |
| NS02 | caution | energy, protein | 70.1 · 51.8 | 0 · 1 |
| NS06 | caution | energy | 71.9 · 82.0 | 1 · 1 |
| NS05 | none | — | 75.5 · 89.5 | 1 · 0 |
| NS01 | none | — | 89.4 · 99.2 | 0 · 0 |
| NS07 | none | — | 78.6 · 89.8 | 0 · 0 |
| NS08 | none | — | 78.8 · 91.6 | 0 · 0 |
| NS10 | none | — | 80.0 · 90.9 | 0 · 0 |

시연 전환은 적재된 D-6~D-1 일별 행에 시연일 행을 더해 `evaluate_alert(on=시연일)`로 확인한다.

| 환자 | 시연일 입력 | 기대 |
| --- | --- | --- |
| NS03 | 아침 배식 칸 6개를 모두 `0.3`·`estimated`로 기록 | 끼니 209.4 kcal·9.21 g. 하루 에너지 약 37.0%, 단백질 약 46.0%. 판정 `caution → warning`, `nutrients = (energy, protein)`, 두 영양소 최장 연속 5 |
| NS05 | 점심 배식 칸을 모두 `0.55`로 기록 | 판정 `none → caution`, `nutrients = (energy,)`, 에너지 평균 약 74.1% |

이 테스트는 시드와 시연 문서의 어긋남을 잡는 장치다. 시드 파일(`data/seed/demo_seed.json`)이나 시연 환자 표(`docs/samples/README.md`)가 바뀌면 이 테스트의 D-1 표와 시연 값을 함께 고친다.

## 제약사항

- 새 의존성이 없다. `pyproject.toml`·`uv.lock`·`wiring.py`·`config.py`·`tests/conftest.py`는 이 엔진을 위해 바뀌지 않는다.
- 경고 임계값과 기간은 `AlertRules` 인자에서만 읽는다. 엔진 안에 75·7·50·5 같은 값을 두지 않는다.
- 엔진은 `wiring.NUTRITION_ENGINES`에 등록되지 않아 앱 실행 중에는 쓰이지 않는다. 등록과 기본값 전환은 별도 변경이다.
- 질환별 목표 보정(예: 만성콩팥병 단백질 제한, 질환 시 1.2~1.5 g/kg)은 하지 않는다. 진료팀 설정값(`team_set`)으로 다룬다.
- 에너지·단백질 외 영양소(간식, 수분, 나트륨)는 다루지 않는다.
- 19세 미만에 19–29세 값을 쓰는 것과, `recorded` 끼니의 추정치 누락을 `ValueError`로 처리하는 것은 가이드 보완판에서 더한 제안이다. 가이드 작성자 확인 전까지 현재 동작으로 유지한다.
- 목표 이력의 kcal·g는 `daily_target`이 검사하지 않는다. 0 이하·유한하지 않은 목표는 이어서 호출하는 `daily_intake`에서 `ValueError`가 된다.
- 판정은 끼니 상태·일별 %로만 하며, 사진 분석(VLM)·판정 저장·API 응답 모양은 이 엔진의 범위 밖이다.
