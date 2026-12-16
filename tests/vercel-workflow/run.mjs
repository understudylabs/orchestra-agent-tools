import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

// Keep the generated source, compiler output and local Workflow event log together.
const cwd = mkdtempSync(join(import.meta.dirname, "scaffold-"));
function run(script, ...args) {
  execFileSync(process.execPath, [resolve(import.meta.dirname, script), ...args], {
    cwd, stdio: "inherit", env: { ...process.env, UNDERSTUDY_TELEMETRY: "0" },
  });
}

try {
  run("../../dist/bin.js", "workflows", "init", "optimize-workload", "--dir", "generated");
  for (const file of ["workflow.test.ts", "vitest.config.ts", "tsconfig.json"]) {
    copyFileSync(join(import.meta.dirname, file), join(cwd, file));
  }
  run("node_modules/typescript/bin/tsc", "--noEmit");
  run("node_modules/vitest/vitest.mjs", "run");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
