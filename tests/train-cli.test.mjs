import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_TRAIN_BASE_URL,
  createPkcePair,
  isLocalTrainBaseUrl,
  loadTrainCredentials,
  logoutTrain,
  saveTrainCredentials,
  trainRequestJson,
  validateTrainApiPath,
} from "../dist/train/auth.js";
import { TRAIN_MCP_TOOLS } from "../dist/train/mcp.js";
import { buildTrainLinks, createTrainClient } from "../dist/train/client.js";

test("createPkcePair produces valid S256 verifier and challenge", () => {
  const { verifier, challenge } = createPkcePair();
  assert.ok(verifier.length >= 43);
  assert.ok(challenge.length >= 43);
  assert.notEqual(verifier, challenge);
});

test("validateTrainApiPath rejects non-/api/train/ and protocol-relative paths", () => {
  assert.equal(validateTrainApiPath("/api/train/whoami"), "/api/train/whoami");
  assert.equal(validateTrainApiPath("/api/train/runs?project=demo-dad"), "/api/train/runs?project=demo-dad");
  assert.throws(() => validateTrainApiPath("/api/health"));
  assert.throws(() => validateTrainApiPath("https://evil.example/api/train/whoami"));
  assert.throws(() => validateTrainApiPath("//evil.example/api/train/whoami"));
  assert.throws(() => validateTrainApiPath("/api/train/whoami#frag"));
});

test("trainRequestJson refuses redirects so bearer tokens never leak", async () => {
  const dir = mkdtempSync(join(tmpdir(), "train-auth-test-"));
  const storePath = join(dir, "credentials.json");
  try {
    saveTrainCredentials({ access_token: "tok-1", refresh_token: "ref-1" }, storePath);
    await assert.rejects(
      () =>
        trainRequestJson(
          "/api/train/whoami",
          { method: "GET" },
          {
            baseUrl: "https://optimizemyllm.com",
            credentialsPath: storePath,
            fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://other.example" } }),
          },
        ),
      /Refused redirect/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("trainRequestJson refreshes once on HTTP 401 and persists new tokens", async () => {
  const dir = mkdtempSync(join(tmpdir(), "train-auth-refresh-"));
  const storePath = join(dir, "credentials.json");
  try {
    saveTrainCredentials({ access_token: "expired-tok", refresh_token: "ref-1" }, storePath);
    let calls = 0;
    const mockFetch = async (url, init) => {
      calls += 1;
      if (String(url).includes("/user_management/authenticate")) {
        return new Response(JSON.stringify({ access_token: "fresh-tok", refresh_token: "ref-2" }), { status: 200 });
      }
      const auth = init?.headers?.Authorization;
      if (auth === "Bearer expired-tok") {
        return new Response(JSON.stringify({ error: "expired" }), { status: 401 });
      }
      assert.equal(auth, "Bearer fresh-tok");
      return new Response(JSON.stringify({ userId: "user_1", orgId: "org_1", actorType: "agent" }), { status: 200 });
    };

    const me = await trainRequestJson(
      "/api/train/whoami",
      { method: "GET" },
      {
        baseUrl: "https://optimizemyllm.com",
        credentialsPath: storePath,
        fetchImpl: mockFetch,
      },
    );
    assert.equal(me.userId, "user_1");
    assert.equal(calls, 3);
    const saved = loadTrainCredentials(storePath);
    assert.equal(saved?.access_token, "fresh-tok");
    assert.equal(saved?.refresh_token, "ref-2");
    assert.equal(logoutTrain(storePath), true);
    assert.equal(loadTrainCredentials(storePath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isLocalTrainBaseUrl permits unauthenticated localhost dev calls", async () => {
  assert.equal(isLocalTrainBaseUrl("http://localhost:3111"), true);
  assert.equal(isLocalTrainBaseUrl("https://optimizemyllm.com"), false);
  const res = await trainRequestJson(
    "/api/train/whoami",
    { method: "GET" },
    {
      baseUrl: "http://localhost:3111",
      credentialsPath: join(tmpdir(), "nonexistent-train-creds-12345.json"),
      fetchImpl: async () => new Response(JSON.stringify({ userId: "local-developer", orgId: "local", actorType: "human" }), { status: 200 }),
    },
  );
  assert.equal(res.userId, "local-developer");
});

test("TRAIN_MCP_TOOLS exposes core Orchestra Train practitioner tools", () => {
  const names = new Set(TRAIN_MCP_TOOLS.map((t) => t.name));
  for (const required of [
    "train_projects", "train_check", "train_open_run", "train_onboarding",
    "train_whoami",
    "train_list_projects",
    "train_list_runs",
    "train_audit_log",
    "train_launch_eval",
    "train_launch_gepa",
    "train_launch_training",
    "train_stop_run",
    "train_list_environments",
    "train_create_environment",
    "train_list_env_tasks",
    "train_add_env_tasks",
    "train_analyze_environment",
    "train_freeze_environment",
    "train_list_env_snapshots",
    "train_inspect_run",
    "train_diff_runs",
  ]) {
    assert.ok(names.has(required), `Missing MCP tool ${required}`);
  }
});

test("buildTrainLinks generates deep UI links for runs, errors, diffs, and envs", () => {
  const links = buildTrainLinks(DEFAULT_TRAIN_BASE_URL, {
    project: "demo-dad",
    runId: "run-a",
    compareRunId: "run-b",
    envSlug: "sql-bench",
  });
  assert.equal(links.overview, `${DEFAULT_TRAIN_BASE_URL}/train/overview?project=demo-dad`);
  assert.equal(links.run, `${DEFAULT_TRAIN_BASE_URL}/train/evaluation?project=demo-dad&run=run-a`);
  assert.equal(links.runErrors, `${DEFAULT_TRAIN_BASE_URL}/train/evaluation?project=demo-dad&run=run-a&focus=errors`);
  assert.equal(links.diff, `${DEFAULT_TRAIN_BASE_URL}/train/evaluation?project=demo-dad&run=run-a&compare=run-b`);
  assert.equal(links.environment, `${DEFAULT_TRAIN_BASE_URL}/train/environments/sql-bench?project=demo-dad`);
});

test("diffRuns computes gains, regressions, and token delta across shared tasks", async () => {
  const client = createTrainClient({
    baseUrl: "http://localhost:3111",
    credentialsPath: join(tmpdir(), "nonexistent-train-creds-diff.json"),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("run_id=run-a")) {
        return new Response(
          JSON.stringify({
            games: [
              { secret: "crane", solved: true, tokens: 1000 },
              { secret: "slate", solved: false, tokens: 2000 },
              { secret: "abbey", solved: true, tokens: 1200 },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          games: [
            { secret: "crane", solved: true, tokens: 600 },
            { secret: "slate", solved: true, tokens: 800 },
            { secret: "abbey", solved: false, tokens: 1000 },
          ],
        }),
        { status: 200 },
      );
    },
  });
  const diff = await client.diffRuns("run-a", "run-b", { project: "demo-dad" });
  assert.equal(diff.shared_tasks, 3);
  assert.equal(diff.counts.both_solved, 1);
  assert.equal(diff.counts.gains_a_fail_b_pass, 1);
  assert.equal(diff.counts.regressions_a_pass_b_fail, 1);
  assert.equal(diff.gains[0].task, "slate");
  assert.equal(diff.regressions[0].task, "abbey");
  assert.equal(diff.token_delta, -600);
  assert.ok(diff.links.diff?.includes("compare=run-b"));
});

test("production credentials stay on the production origin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "train-origin-"));
  const credentialsPath = join(dir, "credentials.json");
  try {
    saveTrainCredentials({access_token: "production", refresh_token: "refresh"}, credentialsPath);
    for (const baseUrl of ["https://other.example", "http://optimizemyllm.com", "https://optimizemyllm.com:444"]) {
      await assert.rejects(trainRequestJson("/api/train/whoami", {}, {
        baseUrl, credentialsPath, fetchImpl: () => assert.fail("unexpected fetch"),
      }), /production Train origin/);
    }
    let calls = 0;
    await assert.rejects(trainRequestJson("/api/train/whoami", {}, {
      baseUrl: "http://localhost:3111", credentialsPath,
      fetchImpl: async (_url, init) => {
        calls++;
        assert.equal(init.headers.Authorization, undefined);
        return new Response(null, {status: 401});
      },
    }), /401/);
    assert.equal(calls, 1);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
