import assert from "node:assert/strict";
import { test } from "node:test";
import { BASELINE_FANOUT_SCHEMA, sha256 } from "../dist/outcome-executors/index.js";
import { planOptimizeWorkload, executeOptimizeStep } from "../dist/workflows/optimize-workload.js";
import { runOptimizeWorkload } from "../dist/workflows/recipe.js";

const candidate = id => ({ candidate_id: id, candidate_sha256: sha256(id) });
const receipt = { status: "ok", cost_usd: 0.25, latency_ms: 1 };

function fixture() {
  const evidence = {
    harness_sha256: sha256("harness"), metric_sha256: sha256("metric"),
    splits_sha256: sha256("splits"), baseline_sha256: sha256("baseline"),
  };
  const fuse = {
    max_concurrency: 1, max_metric_calls: 4, max_episodes: 4, max_reflections: 1,
    max_wallclock_ms: 5000, max_cost_per_call_usd: 1, max_spend_usd: 4,
  };
  const plan = {
    schema_version: "understudy.optimize_workload_workflow.v1",
    scope_sha256: sha256("scope"), evidence,
    search: {
      schema_version: BASELINE_FANOUT_SCHEMA, run_id: "run", workload_id: "private-name",
      source_binding_sha256: sha256("source"), verifier_calibration_sha256: sha256("verifier"),
      benchmark_sha256: sha256("benchmark"), split_manifest_sha256: evidence.splits_sha256,
      train_sha256: sha256("train"), dev_sha256: sha256("dev"), holdout_sha256: null,
      rows: [
        { id: "private-a", family: "direct", split: "dev", frozen: false },
        { id: "private-b", family: "edge", split: "dev", frozen: false },
      ],
      incumbent: candidate("original"), candidates: [candidate("student")],
      protected_families: [{ family: "edge", target_score: 0.5, max_regression: 0.125 }],
      target_score: 0.95, fuse,
    },
    train_rows: [{ id: "private-c", family: "direct", split: "train", frozen: false }],
    gepa: { ...fuse },
  };
  const claims = [];
  const calls = [];
  const host = {
    plan, evidence: { ok: true, hashes: { ...evidence } },
    async claim(key) {
      if (claims.some(c => c.idempotency_key === key.idempotency_key)) return "unknown";
      claims.push(key);
      return "claimed";
    },
    async score(arm, row, ctx) {
      calls.push(ctx.idempotency_key);
      return { ...receipt, metric: row.family === "edge" ? 1 : arm.candidate_id === "original" ? 0.8 : 0.5 };
    },
    gepa: {
      async propose(ctx) {
        calls.push(ctx.idempotency_key);
        return { ...receipt, candidate: candidate("revised") };
      },
      async evaluate(ctx) {
        calls.push(ctx.idempotency_key);
        return { ...receipt, rows: ctx.dev_rows.map(row => {
          const body = {
            controller_sha256: ctx.controller_sha256, candidate_sha256: ctx.candidate.candidate_sha256,
            wave: ctx.wave, dev_sha256: ctx.dev_sha256, verifier_calibration_sha256: ctx.verifier_calibration_sha256,
            row_id: row.id, family: row.family, status: "ok", metric: 1,
          };
          return { ...body, receipt_sha256: sha256(body) };
        }) };
      },
      verifyEvaluationReceipt: () => true,
    },
  };
  const history = [];
  const run = (digest = planOptimizeWorkload(plan).plan_sha256) => runOptimizeWorkload(digest, {
    async execute(...args) {
      const result = await executeOptimizeStep(...args, async () => host);
      history.push({ args, result });
      return result;
    },
    wait: () => assert.fail("Unexpected wait"),
  });
  return { plan, host, run, claims, calls, history };
}

test("uses independent reservations, sums receipts, and exposes only aggregates and hashes", async () => {
  const { plan, run, claims, calls, history } = fixture();
  const { plan_sha256, max_spend_usd } = planOptimizeWorkload(plan);
  assert.equal(max_spend_usd, 8);
  assert.deepEqual(await run(), {
    status: "review", source: "gepa", phase: "gepa", plan_sha256,
    candidate_sha256: sha256("revised"), incumbent_dev_score: 0.9, dev_score: 1, target_met: true, spend_usd: 1.5,
  });
  assert.deepEqual(claims.map(c => [c.phase, c.max_spend_usd]), [["search", 4], ["gepa", 4]]);
  assert.equal(new Set(calls).size, 6);
  assert.doesNotMatch(JSON.stringify(history), /private-|student|original|revised|edge|direct/);
  assert.equal((await run()).reason, "reconcile");
  assert.equal(calls.length, 6);
  plan.scope_sha256 = sha256("another-scope");
  await run();
  assert.equal(new Set(calls).size, 12);
});

test("skips GEPA when the best eligible search arm meets the target", async () => {
  const { plan, host, run, claims } = fixture();
  plan.search.candidates.push(candidate("other"));
  plan.search.fuse.max_metric_calls = plan.search.fuse.max_episodes = 6;
  plan.search.target_score = 0.7;
  const score = host.score;
  host.score = (arm, row, ctx) => arm.candidate_id === "other" ? { ...receipt, metric: 1 } : score(arm, row, ctx);
  const result = await run();
  assert.equal(result.source, "search");
  assert.equal(result.candidate_sha256, sha256("other"));
  assert.equal(result.target_met, true);
  assert.equal(claims.length, 1);
});

test("preflight rejects frozen, overlapping, or misbound rows and impossible search limits", async () => {
  for (const change of [
    p => { p.search.rows[0].split = "holdout"; },
    p => { p.train_rows[0].frozen = true; },
    p => { p.train_rows[0].id = p.search.rows[0].id; },
    p => { p.search.split_manifest_sha256 = sha256("other"); },
    p => { p.search.fuse.max_metric_calls = 3; },
    p => { p.search.fuse.max_episodes = 3; },
    p => { p.search.protected_families[0].family = "absent"; },
  ]) {
    const { plan, run, claims } = fixture();
    change(plan);
    assert.throws(() => planOptimizeWorkload(plan));
    assert.equal((await run(sha256(plan))).reason, "invalid_plan");
    assert.equal(claims.length, 0);
  }
});

test("checks the approved digest and fresh evidence before claiming each phase", async () => {
  const { run, host, claims, plan, calls } = fixture();
  assert.equal((await run(sha256("foreign"))).reason, "invalid_plan");
  host.evidence.ok = false;
  assert.equal((await run()).reason, "stale_evidence");
  host.evidence.ok = true;
  assert.equal(claims.length, 0);
  const score = host.score;
  host.score = (...args) => {
    host.evidence.hashes.metric_sha256 = sha256("changed");
    return score(...args);
  };
  assert.equal((await run()).reason, "stale_evidence");
  assert.equal(claims.length, 1);
  host.evidence.hashes = plan.evidence;
  host.claim = async () => "denied";
  assert.equal((await run()).reason, "unauthorized");
  assert.equal(calls.length, 4);
});

test("does not spend on GEPA after a partial search, failed family gate, or zero capacity", async () => {
  for (const reason of ["incomplete_search", "protected_family", "incomplete_gepa"]) {
    const { host, run, claims, plan } = fixture();
    if (reason === "incomplete_search") host.score = async () => ({ ...receipt, status: "failed" });
    if (reason === "protected_family") host.score = async () => ({ ...receipt, metric: 0.4 });
    if (reason === "incomplete_gepa") plan.gepa.max_reflections = 0;
    assert.equal((await run()).reason, reason);
    assert.equal(claims.length, 1);
  }
});

test("does not compound the allowed family regression across phases", async () => {
  const { host, run } = fixture();
  const score = host.score;
  host.score = (arm, row, ctx) => arm.candidate_id === "student" && row.family === "edge"
    ? { ...receipt, metric: 0.875 } : score(arm, row, ctx);
  const evaluate = host.gepa.evaluate;
  host.gepa.evaluate = async ctx => {
    const result = await evaluate(ctx);
    const { receipt_sha256, ...edge } = result.rows[1];
    edge.metric = 0.75;
    result.rows[1] = { ...edge, receipt_sha256: sha256(edge) };
    return result;
  };
  const result = await run();
  assert.equal(result.candidate_sha256, sha256("student"));
  assert.equal(result.target_met, false);
});

test("unknown dispatch and in-flight evaluation charges stop with redacted, unknown spend", async () => {
  for (const fault of ["claim", "score", "evaluation"]) {
    const { host, run, plan, history } = fixture();
    const fail = async () => { throw new Error("private-detail"); };
    if (fault === "claim") host.claim = fail;
    if (fault === "score") host.score = fail;
    if (fault === "evaluation") {
      plan.gepa.max_concurrency = plan.gepa.max_reflections = 2;
      host.gepa.evaluate = async ({ branch, signal }) => {
        if (branch === 0) return { ...receipt, rows: [{}] };
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("private-detail"))));
      };
    }
    const result = await run();
    assert.equal(result.reason, "reconcile");
    assert.equal(result.spend_usd, null);
    assert.doesNotMatch(JSON.stringify(history), /private-detail/);
  }
});

test("bounds durable waits and rejects malformed references without echoing raw input", async () => {
  const waits = [];
  const port = { execute: async () => ({ status: "waiting" }), wait: async ms => waits.push(ms) };
  const invalid = await runOptimizeWorkload("sensitive", port);
  assert.equal(invalid.plan_sha256, null);
  assert.equal(waits.length, 0);
  assert.equal((await runOptimizeWorkload(sha256("valid"), port)).reason, "wait_limit");
  assert.deepEqual(waits, Array(12).fill(60_000));
});
