# RAG 문서 원본 (출처 목록)

처방 추천 에이전트의 가이드라인 검색(`search_guidelines`)에 쓰는 문서다. 원문 파일(PDF·XML)은 재배포 라이선스를 확인하지 않았으므로 저장소에 넣지 않는다(`.gitignore`). 아래 링크에서 내려받아 같은 경로에 둔다.

| 폴더 | 파일 | 자료 | 원문 |
| --- | --- | --- | --- |
| `espen-geriatrics/` | `espen-practical-guideline-geriatrics.pdf` | ESPEN 노인 임상영양·수분 실무 가이드라인 | [ESPEN](https://www.espen.org/files/ESPEN-Guidelines/ESPEN%5Fpractical%5Fguideline%5FClinical%5Fnutrition%5Fand%5Fhydration%5Fin%5Fgeriatrics.pdf) |
| `kjg-elderly-nutrition-2019/` | `kjg-2019-73-4-196-elderly-nutrition.pdf` | 대한소화기학회지 「고령자의 영양 관리」(2019) | [DOI 10.4166/kjg.2019.73.4.196](https://doi.org/10.4166/kjg.2019.73.4.196) |
| `glim-2025/` | `glim-5-year-update-2025-clnu.pdf` | GLIM 5년 업데이트(2025), Clinical Nutrition 게재본 | [Clinical Nutrition](https://www.clinicalnutritionjournal.com/article/S0261-5614(25)00086-X/pdf) |
| `glim-2025/` | `glim-5-year-update-2025-jpen.xml` | GLIM 5년 업데이트(2025), JPEN 동시 게재본 원문 XML | [PMC12053077](https://pmc.ncbi.nlm.nih.gov/articles/PMC12053077/) · [XML API](https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=12053077&retmode=xml) |
| `khna-pressure-injury/` | `khna-pressure-injury-guideline.pdf` | 대한간호협회 욕창 예방·관리 가이드라인 | [대한간호협회](https://khna.or.kr/home/data/khna_guide_ebp10.pdf) |

각 자료에서 쓰는 내용은 [설계 전 검토](../../pilot-design-review.md) 4-3절에 정리했다.

## GLIM XML 받기

GLIM JPEN XML은 브라우저의 "다른 이름으로 저장"이나 PowerShell 텍스트 파이프(`Out-File`)로 저장하면 인코딩이나 줄바꿈이 바뀌어 승인 해시와 맞지 않는다. XML API 응답을 바이너리 그대로 받는다. 저장소 루트에서 실행한다.

```bash
mkdir -p docs/research/rag-sources/glim-2025
curl -fsSL "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=12053077&retmode=xml" \
  -o docs/research/rag-sources/glim-2025/glim-5-year-update-2025-jpen.xml
```

Windows PowerShell에서는 `curl` 대신 `curl.exe`를 쓰고 한 줄로 쓴다. 받은 파일의 SHA-256은 `d80cc184b117efd011cbd3936cceae1773f5e517c11bc30fdabe562f87610340`(164,861 bytes)이어야 한다.

GLIM JPEN XML(PMC12053077, DOI 10.1002/jpen.2756)의 라이선스는 CC BY-NC 4.0이다. 비상업 목적으로만 쓰고, 출처를 표기한다. 팀 내부 시연용으로 공유할 수 있지만 저장소에는 넣지 않는다.

원문 배치, 해시 감사, 색인 준비 절차는 [RAG 시연 환경 설치 가이드](../../rag-integration-guide.md)에 있다.
