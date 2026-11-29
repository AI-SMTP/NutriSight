/// <reference types="vitest/config" />
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// 개발 서버는 /api를 실제 백엔드로 프록시한다(`docs/specs/frontend-shell-upload.md` '실행 모드'). 모의 모드(VITE_API_MOCK=1)에서는
// MSW 워커가 요청을 가로채므로 프록시까지 가지 않는다.
const apiTarget = process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000";

// 번들 검사(기본 빌드에 MSW·모의 코드가 없는지 확인)용 보고서 경로. dist 밖(git 무시 대상)에 빌드 모드별로 쓴다.
const BUILD_REPORT_DIR = path.join(import.meta.dirname, ".build-report");

interface ChunkGraphEntry {
  isEntry: boolean;
  imports: string[];
  dynamicImports: string[];
  modules: string[];
}

function writeReport(fileName: string, report: unknown): void {
  writeFileSync(path.join(BUILD_REPORT_DIR, fileName), `${JSON.stringify(report, null, 2)}\n`);
}

/**
 * 빌드 보고서 두 가지를 쓴다.
 * - `modules.<mode>.json`: `{청크 파일명: 모듈 ID[]}`. `scripts/check-bundle.mjs`가 기본 빌드에 MSW·`src/mocks/`가
 *   없는지 확인한다.
 * - `graph.<mode>.json`: `{청크 파일명: {isEntry, imports, dynamicImports, modules}}`(Rollup `OutputChunk`의 같은
 *   이름 필드). `scripts/check-chunk-graph.mjs`가 lazy 경계와 즉시 로드 금지 모듈을 확인한다.
 */
function bundleModuleReport(): Plugin {
  return {
    name: "nutrisight-bundle-module-report",
    apply: "build",
    generateBundle(_options, bundle) {
      const modules: Record<string, string[]> = {};
      const graph: Record<string, ChunkGraphEntry> = {};
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== "chunk") continue;
        const ids = Object.keys(output.modules).sort();
        modules[fileName] = ids;
        graph[fileName] = {
          isEntry: output.isEntry,
          imports: [...output.imports],
          dynamicImports: [...output.dynamicImports],
          modules: ids,
        };
      }
      const mode = process.env.VITE_API_MOCK ? "mock" : "default";
      mkdirSync(BUILD_REPORT_DIR, { recursive: true });
      writeReport(`modules.${mode}.json`, modules);
      writeReport(`graph.${mode}.json`, graph);
    },
  };
}

export default defineConfig({
  plugins: [react(), bundleModuleReport()],
  server: {
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
        // 개발 프록시가 첫 본문 조각 전까지 SSE 헤더를 붙잡아 EventSource open이 백엔드 첫 ping(15초)까지
        // 늦어지는 것을 막는다 (제안). 이 이벤트 직후에 프록시가 상태·헤더를 `res`에 옮기므로, 여기서 바로 보내면
        // 헤더(content-type)가 빠진다. 옮긴 뒤(마이크로태스크)에 보낸다
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes, _req, res) => {
            if (!proxyRes.headers["content-type"]?.startsWith("text/event-stream")) return;
            queueMicrotask(() => {
              if (!res.headersSent) res.flushHeaders();
            });
          });
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      exclude: [
        "src/api/generated/**",
        "src/mocks/**",
        "src/test/**",
        "src/**/*.test.*",
        "src/**/*.d.ts",
        // 진입점은 렌더 호출만 둔다. 분기가 있는 부트스트랩 로직은 테스트되는 모듈에 둔다.
        "src/main.tsx",
      ],
      thresholds: { lines: 80 },
    },
  },
});
