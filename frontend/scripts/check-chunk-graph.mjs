// 빌드 청크 그래프 보고서(.build-report/graph.*.json)로 lazy 경계와 즉시 로드 금지 모듈을 검사한다.
//   node scripts/check-chunk-graph.mjs --report <경로> [--lazy <모듈 경로>]… [--forbid-eager <패턴>]…
//
// - 정적 폐포: 엔트리 청크(isEntry)에서 `imports`만 따라가 닿는 청크. 첫 화면이 정적으로 내려받는 청크다
//   (공유 청크의 공유 청크 같은 간접 청크 포함).
// - --lazy: 그 모듈이 어떤 청크에 있고, 정적 폐포에는 없으며, 정적 폐포의 `dynamicImports`로 닿는 청크
//   (그 청크가 정적으로 import하는 청크 포함)에 있어야 한다. 동적 청크 안에서 다시 동적 import하는 청크는
//   따라가지 않는다. 모듈 경로는 모듈 ID의 끝부분과 비교한다.
// - --forbid-eager: 정적 폐포의 모든 모듈 ID에 그 패턴(부분 문자열)이 없어야 한다.
// - --report만 주면 보고서 형식(필드 모양, 엔트리 존재, 참조한 청크가 보고서에 있음)만 확인한다. 실패 사유는 stderr, 종료 코드 1이다.
// 모듈 ID의 Windows 역슬래시는 `/`로 바꿔 비교한다(check-bundle.mjs와 같다).
import { readFileSync } from "node:fs";
import process from "node:process";

const USAGE =
  "사용법: check-chunk-graph.mjs --report <보고서 경로> [--lazy <모듈 경로>]… [--forbid-eager <패턴>]…";

function parseArgs(argv) {
  const options = { reportPath: undefined, lazy: [], forbidEager: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (value === undefined || value.startsWith("--")) throw new Error(USAGE);
    if (flag === "--report") options.reportPath = value;
    else if (flag === "--lazy") options.lazy.push(normalize(value));
    else if (flag === "--forbid-eager") options.forbidEager.push(normalize(value));
    else throw new Error(USAGE);
  }
  if (options.reportPath === undefined) throw new Error(USAGE);
  return options;
}

function normalize(id) {
  return id.replaceAll("\\", "/");
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** 보고서 형식 오류 목록. 비어 있으면 형식이 맞다 */
function formatErrors(graph) {
  if (graph === null || typeof graph !== "object" || Array.isArray(graph)) {
    return ["보고서 형식이 틀렸다: 최상위가 객체가 아니다"];
  }
  const errors = [];
  for (const [name, chunk] of Object.entries(graph)) {
    const valid =
      chunk !== null &&
      typeof chunk === "object" &&
      typeof chunk.isEntry === "boolean" &&
      ["imports", "dynamicImports", "modules"].every((key) => isStringArray(chunk[key]));
    if (!valid) errors.push(`보고서 형식이 틀렸다: ${name}`);
  }
  if (errors.length > 0) return errors;
  if (!Object.values(graph).some((chunk) => chunk.isEntry)) {
    return ["보고서에 엔트리 청크(isEntry)가 없다"];
  }
  return danglingErrors(graph);
}

/** `imports`·`dynamicImports`가 보고서에 없는 청크를 가리키면 폐포가 작게 잡히므로 형식 오류로 본다 */
function danglingErrors(graph) {
  return Object.entries(graph).flatMap(([name, chunk]) =>
    [...chunk.imports, ...chunk.dynamicImports]
      .filter((target) => !Object.hasOwn(graph, target))
      .map((target) => `보고서 형식이 틀렸다: ${name}가 없는 청크 ${target}를 참조한다`),
  );
}

/** 시작 청크들에서 `imports`만 따라 닿는 청크 이름 집합 */
function staticClosure(graph, starts) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length > 0) {
    const name = stack.pop();
    if (seen.has(name) || graph[name] === undefined) continue;
    seen.add(name);
    stack.push(...graph[name].imports);
  }
  return seen;
}

/** 청크 집합 안에서 조건에 맞는 모듈을 `{chunk, id}`로 모은다 */
function findModules(graph, chunks, matches) {
  const found = [];
  for (const name of chunks) {
    for (const rawId of graph[name].modules) {
      const id = normalize(rawId);
      if (matches(id)) found.push({ chunk: name, id });
    }
  }
  return found;
}

function lazyErrors(graph, eager, lazyReach, modulePath) {
  const matches = (id) => id === modulePath || id.endsWith(`/${modulePath}`);
  const everywhere = findModules(graph, Object.keys(graph), matches);
  if (everywhere.length === 0) return [`[lazy] ${modulePath}: 어느 청크에도 없다`];
  const errors = findModules(graph, eager, matches).map(
    (f) => `[lazy] ${modulePath}: 엔트리 정적 폐포의 ${f.chunk}에 있다`,
  );
  if (findModules(graph, lazyReach, matches).length === 0) {
    errors.push(`[lazy] ${modulePath}: 동적 import로 닿는 청크에 없다`);
  }
  return errors;
}

function check(graph, { lazy, forbidEager }) {
  const entries = Object.keys(graph).filter((name) => graph[name].isEntry);
  const eager = staticClosure(graph, entries);
  const dynamicStarts = [...eager].flatMap((name) => graph[name].dynamicImports);
  const lazyReach = [...staticClosure(graph, dynamicStarts)].filter((name) => !eager.has(name));
  const errors = lazy.flatMap((modulePath) => lazyErrors(graph, eager, lazyReach, modulePath));
  for (const pattern of forbidEager) {
    for (const f of findModules(graph, eager, (id) => id.includes(pattern))) {
      errors.push(`[forbid-eager] ${pattern}: 엔트리 정적 폐포의 ${f.chunk}에 ${f.id}가 있다`);
    }
  }
  return errors;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const graph = JSON.parse(readFileSync(options.reportPath, "utf8"));
  const errors = formatErrors(graph);
  if (errors.length === 0) errors.push(...check(graph, options));
  if (errors.length > 0) {
    for (const message of errors) process.stderr.write(`${message}\n`);
    return 1;
  }
  const checked = options.lazy.length + options.forbidEager.length;
  process.stdout.write(`청크 그래프 확인: 검사 ${checked}건 통과 (${options.reportPath})\n`);
  return 0;
}

process.exitCode = main();
