import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import {
  SPEND_APPROVAL_TTL_MS,
  consumeSpendApproval,
  findSpendApproval,
  issueSpendApproval,
  listPendingSpendRequests,
  recordPendingSpendRequest,
  spendRequestDigest,
} from "../dist/config/spend-approval.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "spend-approval-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const envWith = (name) => ({ UNDERSTUDY_SPEND_APPROVALS_FILE: path.join(tmp, name) });
const bin = path.resolve("dist/bin.js");

describe("spend approvals file", () => {
  it("digests requests independent of key order", () => {
    assert.equal(
      spendRequestDigest("queue_run", { slug: "s", models: ["a", "b"] }),
      spendRequestDigest("queue_run", { models: ["a", "b"], slug: "s" }),
    );
    assert.notEqual(
      spendRequestDigest("queue_run", { slug: "s", models: ["a", "b"] }),
      spendRequestDigest("queue_run", { slug: "s", models: ["b", "a"] }),
    );
  });

  it("approvals are single-use, bound to one request, and expire", () => {
    const env = envWith("lifecycle.json");
    const t0 = new Date("2026-12-02T10:00:00Z");
    const args = { slug: "s", models: ["a", "b"] };
    const { digest } = recordPendingSpendRequest("queue_run", args, env, () => t0);
    assert.equal(findSpendApproval("queue_run", args, env, () => t0), null, "recording is not approving");
    issueSpendApproval(digest, env, () => t0);
    assert.equal(listPendingSpendRequests(env, () => t0).length, 0, "approved request leaves the pending list");
    assert.equal(findSpendApproval("update_experiment", args, env, () => t0), null, "bound to the tool");
    assert.ok(findSpendApproval("queue_run", args, env, () => t0));
    assert.ok(consumeSpendApproval("queue_run", args, env, () => t0));
    assert.equal(consumeSpendApproval("queue_run", args, env, () => t0), null, "single use");

    recordPendingSpendRequest("queue_run", args, env, () => t0);
    issueSpendApproval(digest, env, () => t0);
    const late = new Date(t0.getTime() + SPEND_APPROVAL_TTL_MS + 1);
    assert.equal(consumeSpendApproval("queue_run", args, env, () => late), null, "expired");
  });

  it("ignores a file with the wrong schema", () => {
    const env = envWith("junk.json");
    fs.writeFileSync(env.UNDERSTUDY_SPEND_APPROVALS_FILE, JSON.stringify({ approvals: [{ digest: "x" }] }));
    assert.deepEqual(listPendingSpendRequests(env), []);
  });
});

describe("understudy trust approve-spend", () => {
  it("refuses to approve without an interactive terminal", () => {
    const env = envWith("cli.json");
    recordPendingSpendRequest("queue_run", { slug: "s", models: ["a", "b"] }, env);
    const out = spawnSync("node", [bin, "trust", "approve-spend"], {
      env: { ...process.env, ...env },
      input: "yes\n",
      encoding: "utf8",
    });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /interactive terminal/);
    assert.equal(listPendingSpendRequests(env).length, 1, "nothing approved");
    assert.equal(findSpendApproval("queue_run", { slug: "s", models: ["a", "b"] }, env), null);
  });

  it("--list prints pending requests", () => {
    const env = envWith("cli.json");
    const out = spawnSync("node", [bin, "trust", "approve-spend", "--list"], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
    assert.equal(out.status, 0, out.stderr);
    const listed = JSON.parse(out.stdout);
    assert.equal(listed.pending.length, 1);
    assert.equal(listed.pending[0].tool, "queue_run");
  });
});

describe("concurrent use", () => {
  it("one approval is used by exactly one of several processes", async () => {
    const env = envWith("race.json");
    const args = { slug: "s", models: ["a", "b"] };
    const { digest } = recordPendingSpendRequest("queue_run", args, env);
    issueSpendApproval(digest, env);
    const moduleUrl = new URL("../dist/config/spend-approval.js", import.meta.url).href;
    const script =
      `const m = await import(${JSON.stringify(moduleUrl)});` +
      `process.stdout.write(m.consumeSpendApproval("queue_run", ${JSON.stringify(args)}) ? "used" : "none");`;
    const runs = await Promise.all(
      Array.from({ length: 6 }, () =>
        new Promise((resolve, reject) => {
          const child = spawn("node", ["--input-type=module", "-e", script], { env: { ...process.env, ...env } });
          let out = "";
          child.stdout.on("data", (d) => (out += d));
          child.on("error", reject);
          child.on("close", () => resolve(out));
        }),
      ),
    );
    assert.equal(runs.filter((r) => r === "used").length, 1, JSON.stringify(runs));
  });

  it("a left-over stale lock does not block for good", () => {
    const env = envWith("stale.json");
    const lock = `${env.UNDERSTUDY_SPEND_APPROVALS_FILE}.lock`;
    fs.writeFileSync(lock, "");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    recordPendingSpendRequest("queue_run", { slug: "s" }, env);
    assert.equal(listPendingSpendRequests(env).length, 1);
    assert.equal(fs.existsSync(lock), false);
  });
});
