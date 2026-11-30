# 실제 영양 엔진 (nutrition-engine): Research Report
*Generated: 2026-11-29 | Sources: 12 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

## Executive Summary
2025 한국인 영양소 섭취기준(보건복지부·한국영양학회, 2025-12-31 발표) 요약표는 에너지 필요추정량과 단백질 권장섭취량을 19-29·30-49·50-64·65-74·75세 이상 다섯 구간과 성별로 제시한다. 65-74세는 남 2,000 / 여 1,600 kcal, 75세 이상은 남 1,900 / 여 1,500 kcal이고, 단백질 권장섭취량은 50세 이상 남 60 g / 여 50 g이다 ([KNS 요약표](https://www.kns.or.kr/data/FileRoom/2025123102020340340.pdf)). ESPEN 노인 가이드라인은 에너지 30 kcal/kg/일(개인별 조정)과 단백질 1.0 g/kg/일 이상을 권고한다 ([ESPEN 2019](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_guideline_on_clincal_nutrition_and_hydration_in_geriatrics.pdf)). 섭취 부족 기준으로 ESPEN은 "필요량의 50% 미만이 3일 넘게" 지속되면 영양불량 위험으로 보고, GLIM은 "필요량의 50% 이하가 1주 넘게 또는 어떤 감소든 2주 넘게"를 원인 기준으로 쓴다 ([ESPEN 2018](https://sennutricion.org/media/Publicaciones/ESPEN_GL_Geriatrics_ClinNutr2018ip.pdf), [GLIM 5년 업데이트](https://www.clinicalnutritionjournal.com/article/S0261-5614(25)00086-X/fulltext)). 파일럿 경고 규칙(7일 평균 75% 미만 = 주의, 50% 이하 5일 연속 = 경고)은 이 두 기준 사이에 있는 팀 제안값이며, 공식 기준을 그대로 옮긴 것은 아니다.

## 1. 2025 한국인 영양소 섭취기준 (KDRI)
- 에너지 필요추정량(kcal/일): 남 19-29 2,600 · 30-49 2,500 · 50-64 2,200 · 65-74 2,000 · 75 이상 1,900 / 여 19-29 2,000 · 30-49 1,900 · 50-64 1,700 · 65-74 1,600 · 75 이상 1,500 ([KNS 요약표](https://www.kns.or.kr/data/FileRoom/2025123102020340340.pdf)). 노인 구간 값은 여러 2차 자료와도 일치한다 ([keepTheBody](https://keepthebody.com/tools/energy-requirement-calculator/), [Food InfoPick](https://food.infopick.co.kr/p/daily-kcal.html)).
- 단백질 권장섭취량(g/일): 남 19-29 65 · 30-49 65 · 50-64 60 · 65-74 60 · 75 이상 60 / 여 19-29 55 · 30-49 50 · 50-64 50 · 65-74 50 · 75 이상 50 ([KNS 요약표](https://www.kns.or.kr/data/FileRoom/2025123102020340340.pdf), [케이메디컬뉴스](https://kmedicalnews.com/news/view.php?no=619)).
- 에너지는 권장섭취량이 아니라 필요추정량만 있다. 단백질 에너지 적정비율이 10-20%로 올랐다 ([보건복지부 보도자료](https://www.mohw.go.kr/board.es?act=view&bid=0027&list_no=1488441&mid=a10503000000)).
- 저장소 `docs/pilot-design-review.md` 85행의 노인 값과 같다.

## 2. ESPEN 노인 임상영양 가이드라인
- 에너지: 노인의 기준값은 30 kcal/kg/일이며 영양 상태·활동·질환·내성에 따라 개인별로 조정한다 ([ESPEN 2019](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_guideline_on_clincal_nutrition_and_hydration_in_geriatrics.pdf)).
- 단백질: 1.0 g/kg/일 이상, 질환 시 1.2~1.5 g/kg ([ESPEN practical 2022](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_practical_guideline_Clinical_nutrition_and_hydration_in_geriatrics.pdf)).
- 경구영양보충(ONS)은 최소 400 kcal, 단백질 30 g ([ESPEN practical 2022](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_practical_guideline_Clinical_nutrition_and_hydration_in_geriatrics.pdf)).

## 3. 섭취 부족 기준의 근거
- ESPEN 2018: 경구 섭취가 현저히 줄면(예: 필요량의 50% 미만이 3일 넘게) 영양불량 위험이다 ([ESPEN 2018](https://sennutricion.org/media/Publicaciones/ESPEN_GL_Geriatrics_ClinNutr2018ip.pdf)).
- ESPEN 병원 영양: 위험 환자에서 3일 동안 필요량의 50% 이하 섭취는 대응이 필요하다 ([ESPEN hospital nutrition](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_guideline_on_hospital_nutrition.pdf)).
- GLIM: 원인 기준 "에너지 필요량의 50% 이하가 1주 넘게, 또는 어떤 감소든 2주 넘게" ([GLIM 2019](https://pmc.ncbi.nlm.nih.gov/articles/PMC6438340/), [GLIM 5년 업데이트](https://www.clinicalnutritionjournal.com/article/S0261-5614(25)00086-X/fulltext)).
- 파일럿의 75%·50%·7일·5일은 팀 제안 설정값이며(`docs/system-architecture.md` 6절), 위 기준과 같은 방향이지만 동일하지 않다.

## Key Takeaways
- KDRI 값은 다섯 연령 구간 × 성별의 고정 표로 엔진에 둔다. 시드 환자는 모두 73~88세지만 표 전체를 두면 65세 미만 환자에도 막히지 않는다. 19세 미만은 파일럿 대상이 아니다.
- ESPEN 계산은 체중 × 30 kcal, 체중 × 1.0 g이다. 체중은 날짜 기준 가장 최근 측정값을 쓴다.
- 경고 임계값은 공식 기준이 아니라 팀 제안 설정값이라고 문서·화면에 적는다.

## Sources
1. [2025 한국인 영양소 섭취기준 요약표 (한국영양학회)](https://www.kns.or.kr/data/FileRoom/2025123102020340340.pdf) — 연령·성별 에너지·단백질 표
2. [보건복지부 보도자료](https://www.mohw.go.kr/board.es?act=view&bid=0027&list_no=1488441&mid=a10503000000) — 2025 개정 요지
3. [케이메디컬뉴스](https://kmedicalnews.com/news/view.php?no=619) — 65세 이상 단백질 60/50 g
4. [keepTheBody](https://keepthebody.com/tools/energy-requirement-calculator/) — 노인 필요추정량 값 교차 확인
5. [Food InfoPick](https://food.infopick.co.kr/p/daily-kcal.html) — 연령별 필요추정량 교차 확인
6. [ESPEN guideline geriatrics 2019](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_guideline_on_clincal_nutrition_and_hydration_in_geriatrics.pdf) — 30 kcal/kg
7. [ESPEN practical guideline 2022](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_practical_guideline_Clinical_nutrition_and_hydration_in_geriatrics.pdf) — 단백질 1.0 g/kg, ONS
8. [ESPEN guideline geriatrics 2018 (preprint)](https://sennutricion.org/media/Publicaciones/ESPEN_GL_Geriatrics_ClinNutr2018ip.pdf) — 50% 미만 3일
9. [ESPEN hospital nutrition](https://www.espen.org/files/ESPEN-Guidelines/ESPEN_guideline_on_hospital_nutrition.pdf) — 3일 50% 이하
10. [GLIM 2019 (PMC)](https://pmc.ncbi.nlm.nih.gov/articles/PMC6438340/) — 원인 기준
11. [GLIM 5년 업데이트](https://www.clinicalnutritionjournal.com/article/S0261-5614(25)00086-X/fulltext) — 원인 기준 재확인
12. [ESPEN dementia 2024](https://www.thaddeuspope.com/images/Volkert_-CLINICAL_NUTRITION_2024_ESPEN_NH_guidelines.pdf) — 7일 넘게 50% 미만

## Methodology
하위 질문 5개(KDRI 에너지, KDRI 단백질, ESPEN 에너지·단백질, ESPEN 섭취 부족, GLIM 섭취 기준)를 adapter-exa와 adapter-firecrawl로 검색했다. KNS 요약표 PDF 본문을 adapter-exa `/contents`로 읽어 연령 구간 값을 확인했다. 실패한 어댑터는 없다.
