// 화면 ③ 배치 규칙(대화 스펙 G1): 1024px 미만은 한 열로 위에서 아래로 쌓고(본문 → 대화), 이상은 3열이다.
// jsdom은 레이아웃을 계산하지 않으므로 CSS 모듈을 fs로 읽어 규칙을 확인한다(`test/cssRules.ts`).
// 실제 배치(좁은 화면에서 대화 영역이 본문 아래)는 Playwright E2E가 잰다.
import { declaration, parseRules, readCssFiles, rulesFor } from "../../test/cssRules";

const [[file, css]] = readCssFiles(import.meta.dirname, "DoctorPage.module.css") as [
  [string, string],
];
const rules = parseRules(file, css);
const WIDE = "@media (min-width: 1024px)";

/** 열을 정하는 속성(약식 포함) */
const COLUMN_PROPERTIES = ["grid-template-columns", "grid-template", "grid"] as const;
/** 격자 안 위치·순서를 바꾸는 속성 */
const PLACEMENT_PROPERTIES = [
  "grid-column",
  "grid-column-start",
  "grid-column-end",
  "grid-area",
  "grid-row",
  "order",
] as const;

/**
 * 괄호 밖 공백으로 트랙을 나눈다. `repeat()`는 한 트랙으로 세므로 이 파일의 열 정의는 `repeat()`를 쓰지 않는다는
 * 전제다(쓰게 되면 펼쳐서 세도록 고친다).
 */
function tracks(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (current) out.push(current);
      current = "";
    } else current += ch;
  }
  if (current) out.push(current);
  return out;
}

function columnsOf(body: string): string | null {
  return declaration(body, "grid-template-columns");
}

describe("화면 ③ 배치 규칙", () => {
  it("@media 밖의 .layout 규칙은 열 정의(grid-template-columns·grid-template·grid)가 없다(한 열로 쌓인다)", () => {
    const outside = rulesFor(rules, ".layout").filter((rule) => rule.media === null);
    expect(outside.length).toBeGreaterThan(0);
    const found = outside.flatMap((rule) =>
      COLUMN_PROPERTIES.filter((property) => declaration(rule.body, property) !== null),
    );
    expect(found).toEqual([]);
  });

  it(".layout의 3열 정의는 @media (min-width: 1024px) 안에만 있다", () => {
    const defined = rulesFor(rules, ".layout").filter((rule) => columnsOf(rule.body) !== null);
    expect(defined.map((rule) => rule.media)).toEqual([WIDE]);
    expect(tracks(columnsOf(defined[0]!.body)!)).toHaveLength(3);
  });

  it("1024px 이상 대화 열은 최소 320px 이상이다(대화 패널 너비)", () => {
    const [wide] = rulesFor(rules, ".layout").filter((rule) => rule.media === WIDE);
    const chatTrack = tracks(columnsOf(wide!.body)!)[2]!;
    const min = /^minmax\(\s*(\d+)px\s*,/.exec(chatTrack) ?? /^(\d+)px$/.exec(chatTrack);
    expect(min).not.toBeNull();
    expect(Number(min![1])).toBeGreaterThanOrEqual(320);
  });

  it(".chat에 격자 위치·순서 속성이 없어 DOM 순서(본문 → 대화)를 바꾸지 않는다", () => {
    // `.chat`과 그 상태 변형(`.chat:empty` 등) 모두
    const chat = rules.filter((rule) => rule.selectors.some((s) => /^\.chat(?![\w-])/.test(s)));
    expect(chat.length).toBeGreaterThan(0);
    const found = chat.flatMap((rule) =>
      PLACEMENT_PROPERTIES.filter((property) => declaration(rule.body, property) !== null).map(
        (property) => `${rule.selector}: ${property}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it("빈 대화 영역(.chat:empty, 목록 확인 전·없는 환자)은 테두리·여백·배경 없이 빈 카드를 보이지 않는다", () => {
    const [empty] = rulesFor(rules, ".chat:empty");
    expect(empty).toBeDefined();
    expect(declaration(empty!.body, "border")).toMatch(/^(0|none)$/);
    expect(declaration(empty!.body, "padding")).toBe("0");
    expect(declaration(empty!.body, "background")).toBe("none");
  });
});
