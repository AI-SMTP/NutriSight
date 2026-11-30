// CSS 규칙 읽기 도우미(fs 기반 CSS 테스트 공용: 토큰 사용·대비·화면 배치).
// Vitest는 CSS 처리를 끈 상태에서 `?raw` CSS import(import.meta.glob 포함)도 빈 프록시로 바꾸므로 node fs로 직접 읽는다.
// jsdom 환경의 전역 URL은 node fs가 받지 않으므로 경로 문자열로 넘긴다.
//
// 전제: 저장소 CSS는 중첩 규칙을 쓰지 않고, @규칙은 한 단계 `@media`만 쓴다. 문자열 안의 `{`·`}`·`/*`는 없다.
/// <reference types="node" />
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface CssRule {
  readonly file: string;
  /** 감싼 `@media` 머리(`@media (min-width: 1024px)`). 최상위 규칙이면 `null` */
  readonly media: string | null;
  /** 선택자 원문(쉼표 포함) */
  readonly selector: string;
  /** 쉼표로 나눈 선택자 각각(앞뒤 공백 제거) */
  readonly selectors: readonly string[];
  readonly body: string;
}

/** `dir` 아래 `pattern`에 맞는 파일을 [상대 경로, 내용]으로 읽는다(경로 순) */
export function readCssFiles(dir: string, pattern: string): [string, string][] {
  return globSync(pattern, { cwd: dir })
    .sort()
    .map((file) => [file, readFileSync(join(dir, file), "utf8")]);
}

function flatRules(file: string, source: string, media: string | null): CssRule[] {
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => {
    const selector = (m[1] as string).trim();
    return {
      file,
      media,
      selector,
      selectors: selector.split(",").map((part) => part.trim()),
      body: m[2] as string,
    };
  });
}

/** 주석을 지우고 규칙을 평평하게 읽는다. `@media` 안의 규칙은 `media`에 그 머리를 담는다 */
export function parseRules(file: string, css: string): CssRule[] {
  const rules: CssRule[] = [];
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (;;) {
    const at = rest.indexOf("@media");
    rules.push(...flatRules(file, at === -1 ? rest : rest.slice(0, at), null));
    if (at === -1) return rules;
    const open = rest.indexOf("{", at);
    let depth = 1;
    let end = open + 1;
    for (; depth > 0 && end < rest.length; end += 1) {
      if (rest[end] === "{") depth += 1;
      else if (rest[end] === "}") depth -= 1;
    }
    rules.push(...flatRules(file, rest.slice(open + 1, end - 1), rest.slice(at, open).trim()));
    rest = rest.slice(end);
  }
}

/** 규칙 본문에서 `property` 선언 값 모두(앞뒤 공백 제거). `grid`는 `grid-template`과 섞이지 않는다 */
export function declarationValues(body: string, property: string): string[] {
  const pattern = new RegExp(`(?:^|[\\s;{])${property}\\s*:\\s*([^;}]+)`, "g");
  return [...body.matchAll(pattern)].map((m) => (m[1] as string).trim());
}

/** 규칙 본문의 `property` 첫 선언 값. 없으면 `null` */
export function declaration(body: string, property: string): string | null {
  return declarationValues(body, property)[0] ?? null;
}

/** 쉼표로 나눈 선택자 중 하나가 정확히 `selector`인 규칙 */
export function rulesFor(rules: readonly CssRule[], selector: string): CssRule[] {
  return rules.filter((rule) => rule.selectors.includes(selector));
}
