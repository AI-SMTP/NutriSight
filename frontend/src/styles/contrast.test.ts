// 글자·배경 색 조합의 WCAG 2 대비를 tokens.css 값으로 계산해 4.5:1 이상인지 확인한다(`docs/specs/frontend-shell-upload.md` '테스트와 E2E').
// 배지 조합은 Badge.module.css의 tone 규칙에서 읽어, 배지 색을 바꾸면 이 테스트가 함께 검사한다.
// Vitest는 CSS 처리를 끈 상태에서 `?raw` CSS import도 빈 프록시로 바꾸므로 node fs로 직접 읽는다.
/// <reference types="node" />
// jsdom 환경의 전역 URL은 node fs가 받지 않으므로 경로 문자열로 넘긴다.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PRESCRIPTION_TYPE_TINTS } from "../features/doctor/labels";
import { declaration, parseRules } from "../test/cssRules";

const tokensCss = readFileSync(join(import.meta.dirname, "tokens.css"), "utf8");
const badgeCss = readFileSync(join(import.meta.dirname, "../components/Badge.module.css"), "utf8");

const MIN_CONTRAST = 4.5;

function parseTokens(css: string): ReadonlyMap<string, string> {
  const entries = [...css.matchAll(/--(color-[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map(
    (m) => [m[1] as string, (m[2] as string).toLowerCase()] as const,
  );
  return new Map(entries);
}

const tokens = parseTokens(tokensCss);

// 데스크 화면(③④)의 의미 색 토큰(경고 수준·차트)은 기존 색 토큰이나 `--palette-*` 원색을 var()로 가리킨다.
// `tokens`(hex로 정의한 기본 색 14개)와 따로, 모든 사용자 정의 속성을 읽어 var() 참조를 끝까지 따라가 hex로 푼다.
const customProperties: ReadonlyMap<string, string> = new Map(
  [...tokensCss.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map(
    (m) => [m[1] as string, (m[2] as string).trim()] as const,
  ),
);

/** 색 토큰의 hex 값. var() 참조는 끝까지 따라간다 */
function hexOf(name: string, seen: readonly string[] = []): string {
  const value = customProperties.get(name);
  if (value === undefined) throw new Error(`tokens.css에 --${name}이 없습니다`);
  if (seen.includes(name)) throw new Error(`--${name} 참조가 돌고 있습니다`);
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value.toLowerCase();
  const ref = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
  if (ref === undefined) throw new Error(`--${name} 값이 hex나 var()가 아닙니다: ${value}`);
  return hexOf(ref, [...seen, name]);
}

// sRGB 채널 → 선형값 (WCAG 2.x 상대 휘도 정의)
function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (b as number);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// Badge.module.css에서 `.tone { background: var(--x); color: var(--y); }`를 읽는다.
function badgePairs(css: string): [string, string, string][] {
  const varName = (value: string | null) =>
    (value && /^var\(--([\w-]+)\)$/.exec(value)?.[1]) || null;
  return parseRules("Badge.module.css", css).flatMap((rule) => {
    const name = /^\.(\w+)$/.exec(rule.selector)?.[1];
    const fg = varName(declaration(rule.body, "color"));
    const bg = varName(declaration(rule.body, "background"));
    return name && fg && bg ? [[`badge.${name}`, fg, bg]] : [];
  });
}

// 경고 수준 색(③④)도 글자(배지·문구)로 쓰므로 같은 표면·배경 위에서 검사한다.
const TEXT_ON_BACKGROUNDS: [string, string, string][] = [
  "color-text",
  "color-text-muted",
  "color-text-subtle",
  "color-alert-none",
  "color-alert-caution",
  "color-alert-warning",
].flatMap((fg) =>
  ["color-bg", "color-surface"].map((bg) => [`${fg} / ${bg}`, fg, bg] as [string, string, string]),
);

const PAIRS: [string, string, string][] = [
  ...TEXT_ON_BACKGROUNDS,
  ["흰 글자 / 주색 버튼", "color-surface", "color-primary"],
  ["주색 진하게 / 주색 옅게", "color-primary-strong", "color-primary-soft"],
  ["위험 글자 / 위험 배경", "color-danger", "color-danger-soft"],
  ["보조 글자 / 보조 배경", "color-accent", "color-accent-soft"],
  ["주의 글자 / 주의 배경", "color-alert-caution", "color-alert-caution-bg"],
  ["확인할 점 글자 / 주의 배경", "color-text", "color-alert-caution-bg"],
  // 대화 패널(③): 질문·답변 말풍선, 말풍선 밖의 도구 줄·오류 문장
  ["대화 질문 글자 / 질문 말풍선", "color-chat-question-text", "color-chat-question-bg"],
  ["대화 답변 글자 / 답변 말풍선", "color-chat-answer-text", "color-chat-answer-bg"],
  ["대화 도구 줄 글자 / 표면", "color-chat-tool-text", "color-surface"],
  ["대화 오류 글자 / 오류 배경", "color-chat-error-text", "color-chat-error-bg"],
  ...badgePairs(badgeCss),
];

const ALERT_TOKENS = ["color-alert-none", "color-alert-caution", "color-alert-warning"] as const;
const CHART_TOKENS = [
  "color-chart-line",
  "color-chart-baseline",
  "color-chart-prescription",
  "color-chart-energy",
  "color-chart-protein",
] as const;

// 차트 선은 글자가 아닌 그래픽이라 WCAG 1.4.11 기준 3:1을 표면 위에서 지킨다.
const MIN_GRAPHIC_CONTRAST = 3;

describe("데스크 화면 토큰", () => {
  it("PC 본문 최대 너비는 1280px이다", () => {
    expect(customProperties.get("layout-max-width-desk")).toBe("1280px");
  });

  it.each([...ALERT_TOKENS, ...CHART_TOKENS])("%s를 hex로 풀 수 있다", (token) => {
    expect(hexOf(token)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("경고 수준 색 3종은 서로 다르다", () => {
    expect(new Set(ALERT_TOKENS.map((token) => hexOf(token))).size).toBe(3);
  });

  it("섭취 추이의 열량·단백질 선 색은 서로 다르고 처방 표시선 색과도 다르다", () => {
    const lines = ["color-chart-energy", "color-chart-protein", "color-chart-prescription"];
    expect(new Set(lines.map((token) => hexOf(token))).size).toBe(3);
  });

  it.each(CHART_TOKENS)("%s / color-surface 대비가 3:1 이상이다", (token) => {
    expect(contrast(hexOf(token), hexOf("color-surface"))).toBeGreaterThanOrEqual(
      MIN_GRAPHIC_CONTRAST,
    );
  });
});

describe("색 대비", () => {
  it("tokens.css에서 색 14개를 읽는다", () => {
    expect(tokens.size).toBe(14);
  });

  it("Badge.module.css에서 회색(neutral)을 포함한 tone 6개를 읽는다", () => {
    const names = badgePairs(badgeCss).map(([name]) => name);
    expect(names).toEqual([
      "badge.neutral",
      "badge.primary",
      "badge.danger",
      "badge.accent",
      "badge.caution",
      "badge.outline",
    ]);
  });

  it("검증식이 흑백 21:1, 같은 색 1:1을 낸다", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#0f766e", "#0f766e")).toBeCloseTo(1, 5);
  });

  it.each(PAIRS)("%s 대비가 4.5:1 이상이다", (_name, fg, bg) => {
    expect(contrast(hexOf(fg), hexOf(bg))).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
});

// 추천 카드 처방 유형 칩(③): 7종 모두 글자는 `--color-text`, 바탕은 유형별 칩 토큰이다.
describe("처방 유형 칩", () => {
  const tints = Object.entries(PRESCRIPTION_TYPE_TINTS);

  it("처방 유형 7종 모두 칩 토큰이 있다", () => {
    expect(tints).toHaveLength(7);
    tints.forEach(([, token]) => expect(hexOf(token)).toMatch(/^#[0-9a-f]{6}$/));
  });

  it.each(tints)("%s 칩(color-text / %s) 대비가 4.5:1 이상이다", (_type, token) => {
    expect(contrast(hexOf("color-text"), hexOf(token))).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
});
