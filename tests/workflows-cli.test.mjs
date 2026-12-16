import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const cli = resolve("dist/bin.js");
const recipe = "optimize-workload";
const templates = resolve("runtime-assets", "workflows", recipe);

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orchestra-workflows-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  mkdirSync(cwd);
  function init(...args) {
    return spawnSync(process.execPath, [cli, "workflows", "init", ...args], {
      cwd, encoding: "utf8", env: { HOME: root, USERPROFILE: root, UNDERSTUDY_TELEMETRY: "0" },
    });
  }
  return { cwd, root, init };
}

test("workflows init copies only the two bundled files and preserves edits on retry", t => {
  const { cwd, init } = fixture(t);
  const dir = join(cwd, "src", "my workflow");
  const output = init(recipe, "--dir", dir, "--json");
  assert.equal(output.status, 0, output.stderr);
  const files = ["workflow.ts", "workload.ts"];
  assert.deepEqual(JSON.parse(output.stdout), { ok: true, recipe, dir, files });
  assert.deepEqual(readdirSync(dir).sort(), files);
  for (const file of files) assert.deepEqual(readFileSync(join(dir, file)), readFileSync(join(templates, file)));

  writeFileSync(join(dir, "workload.ts"), "// my changes");
  const retry = init(recipe, "--dir", dir, "--json");
  assert.equal(retry.status, 1);
  assert.match(JSON.parse(retry.stderr).error, /already exists/);
  assert.equal(readFileSync(join(dir, "workload.ts"), "utf8"), "// my changes");
});

test("workflows init defaults to a directory named after the recipe", t => {
  const { cwd, init } = fixture(t);
  const output = init(recipe);
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /workflow\.ts and workload\.ts/);
  assert.deepEqual(readdirSync(join(cwd, "workflows", recipe)).sort(), ["workflow.ts", "workload.ts"]);
});

test("workflows init rejects unknown recipes, traversal, and symlink destinations", t => {
  const { cwd, root, init } = fixture(t);
  symlinkSync(root, join(cwd, "linked"), "junction");
  assert.match(init("../other").stderr, /Unknown workflow/);
  assert.match(init(recipe, "--dir", "../outside").stderr, /under the current project/);
  for (const dir of ["linked", "linked/outside"]) {
    const output = init(recipe, "--dir", dir);
    assert.equal(output.status, 1);
    assert.match(output.stderr, /symbolic links/);
  }
  assert.equal(existsSync(join(root, "outside")), false);
  assert.equal(existsSync(join(root, "workflow.ts")), false);
});
