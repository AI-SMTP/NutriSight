# frontend-notion-theme: 리서치 보고서
*작성: 2026-11-30 | 출처: 22 | 어댑터: adapter-exa, adapter-firecrawl | 실패: 없음*

쿼리: "CSS 디자인 토큰 기반 테마 교체(React CSS Modules), Notion 스타일 UI 색·모서리 체계, 의료·고령자 대상 화면의 상태 배지 색 접근성(WCAG 대비) 선례"

## Executive Summary
토큰 기반 테마 교체는 원시 값(primitive)과 역할 토큰(semantic)을 나누고, 화면 요소는 역할 토큰만 참조하게 하는 2~3단 구조가 일반적이다. 이 구조에서는 테마를 바꿀 때 역할→원시 대응만 고치면 된다. 지금 NutriSight의 `tokens.css`(`--palette-*` → `--color-*`)가 이미 이 구조이므로, Notion 적용은 대부분 값 교체로 끝난다. 접근성 쪽에서 WCAG 2.2는 글자 4.5:1에 더해 UI 구성요소와 상태 표시에 3:1(1.4.11)을 요구하고, 색만으로 정보를 전달하지 말라고 한다(1.4.1). 고령자 대상 mHealth 연구들은 연하고 흐린 팔레트보다 진한 글자와 밝은 바탕 조합을 권하고, 상태는 글자나 아이콘과 함께 표시하라고 권한다. 리브랜딩 사례들은 토큰 조합 대비를 CSS에서 직접 읽어 단위 테스트로 막는 방식을 권하며, 우리 `contrast.test.ts`가 바로 그 방식이다.

## 1. 토큰 구조와 테마 교체
- 원시 토큰(예: `--color-teal-400: #1d7491`)은 값만 담고, 역할 토큰은 원시 토큰을 참조해 "무엇에 쓰는지"를 나타낸다. 재사용 컴포넌트는 역할 토큰만 쓴다 ([U-M Library Design System](https://design-system.lib.umich.edu/design-and-development/design-tokens-and-web-components/), [Penpot](https://penpot.app/blog/the-developers-guide-to-design-tokens-and-css-variables/)).
- CSS custom property는 SCSS 변수와 달리 런타임에 남으므로, 테마를 바꿀 때 `:root` 값만 바꾸면 된다 ([Taras Polishchuk](https://taras-polishchuk.github.io/blog/css-custom-properties-design-tokens.html), [mironsoft](https://www.mironsoft.de/en/blog/react-theming-system-with-css-variables)).
- 리브랜딩 때는 먼저 모든 역할 토큰과 그 해석 값을 기준선으로 목록화한다. 그다음 옛 색 이름(button-blue 같은)을 다시 쓰지 말고 역할 이름에 새 값을 매핑한다. 회색 단계는 새 강조색에 맞춰 다시 만들라고 권한다 ([Coloristic](https://coloristic.org/blog/accessible-rebrand-color-workflow/)). 추론: Notion 따뜻한 회색(#F6F5F4·#E5E3DF·#37352F)으로 회색 단계를 통째로 바꾸는 것이 이 권고와 맞다.

## 2. Notion 스타일의 색·모서리
- VoltAgent DESIGN.md는 따뜻한 회색 바탕과 hairline 구분선, 파스텔 카드 tint(peach·rose·mint·lavender·sky·yellow·gray), 보라 주색(#5645d4, pressed #4534b3)을 제시한다 ([awesome-design-md](https://github.com/VoltAgent/awesome-design-md/blob/main/design-md/notion/DESIGN.md), [OpenDesignMD](https://opendesignmd.com/designs/notion/)).
- 다른 추출본은 주색을 파랑(#455dd3, #0075de)으로 측정하거나 radius를 4px로 적어, 출처마다 값이 다르다 ([designlang](https://designlang.app/design-system/notion), [open-design.ai](https://open-design.ai/plugins/design-system-notion/), [getdesign.md](https://getdesign.md/notion/design-md)). 따뜻한 회색 중립색과 hairline 구분선은 출처들이 공통으로 확인한다 ([brands.md](https://brands.nickharty.com/notion), [Refero](https://styles.refero.design/style/2bf4c61f-de10-4614-ba1b-20c0453bd2a9)). 추론: 주색은 출처 간 불일치가 있으니 우리 청록을 유지하는 결정이 위험이 적다.

## 3. 상태 배지 색과 접근성
- 1.4.1(Level A): 색만으로 정보·동작·구분을 전달하면 안 된다. 상태에는 글자·아이콘·모양 같은 추가 단서가 있어야 한다 ([W3C 1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color), [MDN](https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG/Perceivable/Use_of_color)).
- 1.4.11(AA): UI 구성요소를 알아보는 데 필요한 시각 정보와 상태 표시(선택·포커스 등)는 인접 색과 3:1 이상이어야 한다. 비활성 요소는 제외하며, 계산값을 반올림하지 않는다 ([W3C 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast)).
- 배지 컴포넌트 사례들은 글자 4.5:1, 비텍스트 3:1을 기준으로 삼고, 목적별 배지에 앞 아이콘을 붙여 색에만 의존하지 않게 한다 ([Accor](https://design.accor.com/latest/web/core-components/badge/accessibility-AFpe5cmA), [Supernova](https://cornerstone-experience.supernova-docs.io/latest/components/helpers/badge/accessibility-6jS9RtFe)).
- 추론(이 저장소 기준 계산): 입력 칸 테두리 `--color-line-strong`은 지금 #CDD3DB(흰 바탕 대비 1.51), Notion 값 #C8C4BE에서도 1.74로 3:1에 못 미친다. 입력 칸이 테두리만으로 구분된다면 1.4.11 관점에서 기존부터 있던 미흡이다.

## 4. 고령자·의료 화면
- 고령자 mHealth 설계 연구는 작은 글자 4.5:1 이상, 진한 글자와 밝은 바탕 조합, 연하거나 형광인 팔레트 회피, 최소 48×48dp 터치 영역을 권한다 ([PMC8837196](https://pmc.ncbi.nlm.nih.gov/articles/PMC8837196/), [PMC8510293](https://pmc.ncbi.nlm.nih.gov/articles/PMC8510293/)).
- 고령자 대상 eHealth 사례와 홍콩 정부 가이드는 큰 글자와 단순한 배치를 강조한다 ([PMC8497394](https://pmc.ncbi.nlm.nih.gov/articles/PMC8497394/), [HK Digital Policy](https://www.digitalpolicy.gov.hk/en/our_work/digital_infrastructure/digital_inclusion/accessibility/promulgating_resources/application_design_guide/doc/elderly_friendly_design_guide_eng.pdf)). 의료기기 인적요인 자료 한 곳은 중요도가 높을수록 7:1까지 높이라고 권한다 ([Emergo by UL](https://www.emergobyul.com/news/five-design-tips-non-designers)). 이 7:1 권고는 단일 출처라 검증되지 않았다.
- 추론: 우리 화면의 실제 사용자는 영양사·요양보호사·의사다. 고령 환자가 직접 쓰는 화면이 아니므로 7:1·48dp는 참고 수준이고, 현행 4.5:1·44px(`--touch-min`) 기준을 유지해도 된다.

## 5. 테마 교체 검증
- 테마 CSS를 직접 읽어 실제로 함께 렌더되는 글자/배경 조합의 대비를 단위 테스트로 계산하라고 권한다. 복사한 값 목록은 시간이 지나면 실제 값과 어긋나기 때문이다. 한 사례에서는 56개 조합 중 9개 실패를 눈으로는 못 보고 테스트로 찾았다 ([Daniel Joffe](https://danieljoffe.com/blog/design-token-contrast-test)).
- 전경×배경 대비 행렬을 CI에서 병합 차단 조건으로 쓰고, 비텍스트 3:1(테두리·포커스 링)도 행렬에 넣으라고 권한다 ([Coloristic](https://coloristic.org/blog/accessible-rebrand-color-workflow/), [Accessible Data Interfaces](https://www.accessible-data-interfaces.com/testing-accessibility-for-data-uis/visual-regression-and-theme-testing/)).
- 화면 단위 시각 회귀(전후 스크린샷 비교)는 토큰 교체에서 모든 페이지에 차이가 나므로 기준선을 브랜치 시작 전에 찍어 두라고 한다 ([UI Verify](https://uiverify.ai/blog/design-system-migration-visual-regression)).

## Key Takeaways
- 지금 `tokens.css`의 palette→color 2단 구조를 유지하고, 값만 바꾼다. 새 색은 `--palette-*`에 추가하고 역할 토큰으로 노출한다.
- 주의·경고 같은 상태 배지는 지금처럼 글자 라벨을 유지해 1.4.1을 만족시킨다. 색이 바뀌어도 의미는 글자로 전달된다.
- `contrast.test.ts` 방식(실제 CSS를 읽어 조합 대비 검사)이 권장 방식과 같다. 새 tone과 칩 조합을 이 테스트에 추가한다.
- 비텍스트 대비 3:1(입력 칸 테두리, 선택 표시)은 현재 테스트 범위 밖이고 기존에도 미흡하다. 이번 범위에 넣을지는 열린 문제로 둔다.
- Notion 주색은 출처마다 다르므로(보라·파랑), 청록 유지 결정이 안전하다.
- 토큰 교체는 모든 화면에 차이를 만든다. 확인은 E2E와 데모 수동 비교로 한다.

## Sources
1. [U-M Library Design System — Design Tokens](https://design-system.lib.umich.edu/design-and-development/design-tokens-and-web-components/) — 원시·역할 토큰 구분
2. [Penpot — design tokens and CSS variables](https://penpot.app/blog/the-developers-guide-to-design-tokens-and-css-variables/) — 원시·역할 토큰 개요
3. [Taras Polishchuk — CSS custom properties](https://taras-polishchuk.github.io/blog/css-custom-properties-design-tokens.html) — 런타임 변수와 SCSS 비교
4. [mironsoft — React theming with CSS variables](https://www.mironsoft.de/en/blog/react-theming-system-with-css-variables) — CSS-in-JS 없는 React 테마
5. [Coloristic — accessible rebrand workflow](https://coloristic.org/blog/accessible-rebrand-color-workflow/) — 리브랜딩 토큰 목록화·대비 행렬
6. [VoltAgent awesome-design-md — Notion](https://github.com/VoltAgent/awesome-design-md/blob/main/design-md/notion/DESIGN.md) — Notion 색·tint·radius
7. [OpenDesignMD — Notion](https://opendesignmd.com/designs/notion/) — 보라 주색 계열
8. [designlang — Notion](https://designlang.app/design-system/notion) — 파랑 주색 측정값
9. [open-design.ai — Notion](https://open-design.ai/plugins/design-system-notion/) — radius 4px 표기
10. [getdesign.md — Notion](https://getdesign.md/notion/design-md) — 파랑 단일 강조색 설명
11. [brands.md — Notion](https://brands.nickharty.com/notion) — 따뜻한 회색 단계
12. [Refero — Notion](https://styles.refero.design/style/2bf4c61f-de10-4614-ba1b-20c0453bd2a9) — hairline 구분선
13. [W3C — Understanding 1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color) — 색만으로 전달 금지
14. [W3C — Understanding 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast) — 비텍스트 3:1
15. [MDN — Use of color](https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG/Perceivable/Use_of_color) — 1.4.1 설명
16. [Accor — Badge accessibility](https://design.accor.com/latest/web/core-components/badge/accessibility-AFpe5cmA) — 배지 아이콘·대비
17. [Supernova — Badge accessibility](https://cornerstone-experience.supernova-docs.io/latest/components/helpers/badge/accessibility-6jS9RtFe) — 배지 4.5:1·3:1
18. [PMC8837196 — mHealth for older adults](https://pmc.ncbi.nlm.nih.gov/articles/PMC8837196/) — 고령자 대비·터치 영역
19. [PMC8510293 — systematic review](https://pmc.ncbi.nlm.nih.gov/articles/PMC8510293/) — 고령자 인터페이스 권고
20. [Emergo by UL — design tips](https://www.emergobyul.com/news/five-design-tips-non-designers) — 7:1 권고(단일 출처)
21. [Daniel Joffe — unit-testing tokens for contrast](https://danieljoffe.com/blog/design-token-contrast-test) — 실제 CSS 기반 대비 테스트
22. [UI Verify — migration visual regression](https://uiverify.ai/blog/design-system-migration-visual-regression) — 마이그레이션 기준선 스크린샷

## Methodology
5개 쿼리를 검색했다. 사용한 어댑터는 adapter-exa(search, contents)와 adapter-firecrawl(search)이고, 실패한 어댑터는 없다.
하위 질문은 다섯 가지다.
1. 토큰 구조와 테마 교체
2. Notion 색·모서리
3. 상태 배지 접근성
4. 고령자·의료 화면
5. 테마 교체 검증

검색 결과 약 80건 중 22건을 인용했고, 6건은 본문을 정독했다. "추론"으로 표시한 문장은 출처의 주장이 아니라 이 저장소의 값에 대입한 해석이다.
