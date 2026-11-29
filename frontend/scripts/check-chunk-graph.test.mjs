// check-chunk-graph.mjs를 가짜 청크 그래프로 검사한다. 실행: node --test scripts/check-chunk-graph.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const SCRIPT = path.join(import.meta.dirname, "check-chunk-graph.mjs");
const ROOT = "/repo/frontend";
const DOCTOR = `${ROOT}/src/features/doctor/DoctorPage.tsx`;
const STATUS = `${ROOT}/src/features/status/StatusPage.tsx`;
const CHART = `${ROOT}/node_modules/recharts/es6/index.js`;
const LAZY_ARGS = [
  "--lazy",
  "src/features/doctor/DoctorPage.tsx",
  "--forbid-eager",
  "/node_modules/recharts/",
];

const workDir = mkdtempSync(path.join(tmpdir(), "chunk-graph-"));
after(() => rmSync(workDir, { recursive: true, force: true }));

function chunk({ isEntry = false, imports = [], dynamicImports = [], modules = [] }) {
  return { isEntry, imports, dynamicImports, modules };
}

/** 그래프를 임시 파일에 쓰고 CLI를 실행한다 */
function run(name, graph, args = LAZY_ARGS) {
  const reportPath = path.join(workDir, `${name}.json`);
  writeFileSync(reportPath, JSON.stringify(graph));
  const result = spawnSync(process.execPath, [SCRIPT, "--report", reportPath, ...args], {
    encoding: "utf8",
  });
  return { code: result.status, stderr: result.stderr };
}

/** 엔트리 → 공유 청크 → 공유 청크의 공유 청크. 의사 화면은 동적 import로만 닿는다 */
function passingGraph() {
  return {
    "assets/index.js": chunk({
      isEntry: true,
      imports: ["assets/shared.js"],
      dynamicImports: ["assets/DoctorPage.js"],
      modules: [`${ROOT}/src/main.tsx`, STATUS],
    }),
    "assets/shared.js": chunk({
      imports: ["assets/vendor.js"],
      modules: [`${ROOT}/src/api/client.ts`],
    }),
    "assets/vendor.js": chunk({ modules: [`${ROOT}/node_modules/react/index.js`] }),
    "assets/DoctorPage.js": chunk({
      imports: ["assets/shared.js", "assets/chart.js"],
      modules: [DOCTOR],
    }),
    "assets/chart.js": chunk({ modules: [CHART] }),
  };
}

describe("check-chunk-graph", () => {
  it("통과: lazy 모듈이 동적 청크에만 있고 정적 폐포에 금지 모듈이 없다", () => {
    const { code, stderr } = run("pass", passingGraph());
    assert.equal(code, 0, stderr);
    assert.equal(stderr, "");
  });

  it("--report만 주면 형식만 확인하고 통과한다", () => {
    assert.equal(run("format-only", passingGraph(), []).code, 0);
  });

  it("실패: --lazy 모듈이 어느 청크에도 없다", () => {
    const graph = passingGraph();
    graph["assets/DoctorPage.js"] = { ...graph["assets/DoctorPage.js"], modules: [] };
    const { code, stderr } = run("lazy-missing", graph);
    assert.equal(code, 1);
    assert.match(stderr, /src\/features\/doctor\/DoctorPage\.tsx/);
    assert.match(stderr, /어느 청크에도 없다/);
  });

  it("실패: --lazy 모듈이 엔트리 정적 폐포 안에 있다", () => {
    const graph = passingGraph();
    graph["assets/shared.js"] = {
      ...graph["assets/shared.js"],
      modules: [...graph["assets/shared.js"].modules, DOCTOR],
    };
    const { code, stderr } = run("lazy-eager", graph);
    assert.equal(code, 1);
    assert.match(stderr, /정적 폐포/);
    assert.match(stderr, /assets\/shared\.js/);
  });

  it("실패: 2단계 간접 공유 청크에 --forbid-eager 모듈이 있다", () => {
    const graph = passingGraph();
    graph["assets/vendor.js"] = {
      ...graph["assets/vendor.js"],
      modules: [...graph["assets/vendor.js"].modules, CHART],
    };
    const { code, stderr } = run("forbid-indirect", graph);
    assert.equal(code, 1);
    assert.match(stderr, /\/node_modules\/recharts\//);
    assert.match(stderr, /assets\/vendor\.js/);
  });

  it("Windows 역슬래시 모듈 경로도 같은 규칙으로 판정한다", () => {
    const graph = passingGraph();
    graph["assets/index.js"] = {
      ...graph["assets/index.js"],
      modules: [
        ...graph["assets/index.js"].modules,
        "C:\\repo\\node_modules\\recharts\\es6\\index.js",
      ],
    };
    const { code, stderr } = run("windows", graph);
    assert.equal(code, 1);
    assert.match(stderr, /\[forbid-eager\]/);
    assert.match(stderr, /C:\/repo\/node_modules\/recharts\/es6\/index\.js/);
  });

  it("실패: --lazy 모듈이 정적 폐포에도 동적 import로 닿는 청크에도 없다(고아 청크)", () => {
    const graph = passingGraph();
    graph["assets/index.js"] = { ...graph["assets/index.js"], dynamicImports: [] };
    const { code, stderr } = run("lazy-orphan", graph);
    assert.equal(code, 1);
    assert.match(stderr, /동적 import로 닿는 청크에 없다/);
    assert.doesNotMatch(stderr, /정적 폐포/);
  });

  it("실패: imports·dynamicImports가 보고서에 없는 청크를 가리킨다", () => {
    const graph = passingGraph();
    graph["assets/shared.js"] = { ...graph["assets/shared.js"], imports: ["assets/missing.js"] };
    const { code, stderr } = run("dangling", graph, []);
    assert.equal(code, 1);
    assert.match(stderr, /assets\/shared\.js가 없는 청크 assets\/missing\.js를 참조한다/);
  });

  it("실패: 플래그 값 자리에 다른 플래그가 오면 사용법 오류다", () => {
    const { code, stderr } = run("flag-value", passingGraph(), ["--lazy", "--forbid-eager", "x"]);
    assert.equal(code, 1);
    assert.match(stderr, /사용법/);
  });

  it("실패: 보고서 형식이 틀리면(엔트리 없음·배열 아님) 종료 코드 1이다", () => {
    const noEntry = run("no-entry", { "a.js": chunk({}) }, []);
    assert.equal(noEntry.code, 1);
    assert.match(noEntry.stderr, /엔트리/);
    const badField = run("bad-field", { "a.js": { isEntry: true, imports: "x" } }, []);
    assert.equal(badField.code, 1);
    assert.match(badField.stderr, /형식/);
  });
});
