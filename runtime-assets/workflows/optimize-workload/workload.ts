// Zero-cost example only. Replace this module as a unit for a real workload.
// Keep the plan, evidence, adapters and credentials on the server.
import { BASELINE_FANOUT_SCHEMA, sha256 } from "@orchestraai/agent-tools/dist/outcome-executors/index.js";
import {
  planOptimizeWorkload, type LoadWorkload, type OptimizePlan,
} from "@orchestraai/agent-tools/dist/workflows/optimize-workload.js";

const candidate = (id: string) => ({ candidate_id: id, candidate_sha256: sha256(id) });
const rows = [
  { id: "a", family: "direct", split: "dev", frozen: false },
  { id: "b", family: "edge", split: "dev", frozen: false },
] satisfies OptimizePlan["search"]["rows"];
const train = [{ id: "c", family: "direct", split: "train", frozen: false }] satisfies OptimizePlan["train_rows"];
const evidence = {
  harness_sha256: sha256("synthetic-harness"), metric_sha256: sha256("synthetic-metric"),
  splits_sha256: sha256({ rows, train }), baseline_sha256: sha256("synthetic-baseline"),
};
// The executors reserve a positive ceiling per call. Every fixture receipt bills zero.
const fuse = {
  max_concurrency: 1, max_metric_calls: 4, max_episodes: 4, max_reflections: 1,
  max_wallclock_ms: 10_000, max_cost_per_call_usd: 0.01, max_spend_usd: 0.04,
};
const plan: OptimizePlan = {
  schema_version: "understudy.optimize_workload_workflow.v1",
  scope_sha256: sha256("local-synthetic-v1"),
  evidence,
  search: {
    schema_version: BASELINE_FANOUT_SCHEMA,
    run_id: "example-1", workload_id: "synthetic",
    source_binding_sha256: sha256("source"), verifier_calibration_sha256: sha256("calibration"),
    benchmark_sha256: sha256("benchmark"), split_manifest_sha256: evidence.splits_sha256,
    train_sha256: sha256(train), dev_sha256: sha256(rows), holdout_sha256: null,
    rows, incumbent: candidate("current"), candidates: [candidate("small")],
    protected_families: [{ family: "edge", target_score: 1, max_regression: 0 }],
    target_score: 0.95, fuse,
  },
  train_rows: train,
  gepa: { ...fuse, max_spend_usd: 0.02 },
};
export const exampleRun = planOptimizeWorkload(plan).plan_sha256;

export const loadWorkload: LoadWorkload = async (digest, phase, poll) => {
  if (digest !== exampleRun) return null;
  // Simulate evidence arriving late. Only wait before making a claim.
  if (phase === "search" && poll === 0) return "waiting";
  const issued = new Set<string>();
  const usage = { cost_usd: 0, latency_ms: 1 };
  return {
    plan,
    evidence: { ok: true, hashes: evidence },
    // Safe only for these local fixtures. Live adapters require an atomic grant
    // check and a durable, unique reservation for the phase idempotency key.
    claim: async () => "claimed",
    score: async (arm, row) => ({
      status: "ok", ...usage,
      metric: row.family === "edge" ? 1 : arm.candidate_id === "current" ? 0.8 : 0.7,
    }),
    gepa: {
      propose: async () => ({ status: "ok", candidate: candidate("revised"), ...usage }),
      evaluate: async ctx => ({
        status: "ok", ...usage,
        rows: ctx.dev_rows.map(row => {
          const body = {
            controller_sha256: ctx.controller_sha256, candidate_sha256: ctx.candidate.candidate_sha256,
            wave: ctx.wave, dev_sha256: ctx.dev_sha256, verifier_calibration_sha256: ctx.verifier_calibration_sha256,
            row_id: row.id, family: row.family, status: "ok" as const, metric: row.family === "edge" ? 1 : 0.9,
          };
          const receipt_sha256 = sha256(body);
          issued.add(receipt_sha256);
          return { ...body, receipt_sha256 };
        }),
      }),
      verifyEvaluationReceipt: receipt => issued.has(receipt.receipt_sha256),
    },
  };
};
