// Node-only step implementation. Never import this module into workflow logic.
import { z } from "zod";
import {
  BaselineInput, Fuse, GEPA_CONTROLLER_SCHEMA, Row, executeBaselineFanout,
  planBaselineFanout, protectedFamiliesPass, runGepaHillclimb, sha256,
  type ExecutionAdapter, type GepaInput, type Hooks,
} from "../outcome-executors/index.js";
import type { Blocked, Phase, Seed, StepResult } from "./recipe.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const Evidence = z.object({
  harness_sha256: hash, metric_sha256: hash, splits_sha256: hash, baseline_sha256: hash,
}).strict();
const Plan = z.object({
  schema_version: z.literal("understudy.optimize_workload_workflow.v1"),
  scope_sha256: hash,
  evidence: Evidence,
  search: BaselineInput.extend({ target_score: z.number().min(0).max(1) }),
  train_rows: z.array(Row).min(1),
  gepa: Fuse,
}).strict();
export type OptimizePlan = z.infer<typeof Plan>;

export function planOptimizeWorkload(input: unknown) {
  const plan = Plan.parse(input);
  const { search, train_rows } = plan;
  // Namespace the executors' own call keys by the entire approved scope.
  const plan_sha256 = sha256(plan);
  const baseline = planBaselineFanout({ ...search, run_id: plan_sha256 });
  const { fuse } = search;
  if (baseline.calls_planned > Math.min(fuse.max_metric_calls, fuse.max_episodes)
      || fuse.max_cost_per_call_usd > fuse.max_spend_usd) {
    throw new Error("Search limits cannot cover this comparison");
  }
  const ids = new Set(search.rows.map(row => row.id));
  for (const row of train_rows) {
    if (row.split !== "train" || ids.has(row.id)) throw new Error("Expected disjoint train and dev rows");
    ids.add(row.id);
  }
  const families = new Set(search.rows.map(row => row.family));
  for (const gate of search.protected_families) {
    if (!families.delete(gate.family)) throw new Error("Expected unique protected families present in dev");
  }
  const max_spend_usd = search.fuse.max_spend_usd + plan.gepa.max_spend_usd;
  if (!Number.isFinite(max_spend_usd) || plan.evidence.splits_sha256 !== search.split_manifest_sha256) {
    throw new Error("Invalid spend limit or mismatched split manifest");
  }
  return { plan, baseline, plan_sha256, max_spend_usd };
}

type Claim = {
  plan_sha256: string;
  phase: Phase["name"];
  idempotency_key: string;
  max_spend_usd: number;
};
export type Workload = {
  plan: OptimizePlan;
  evidence: { ok: boolean; hashes: Partial<OptimizePlan["evidence"]> };
  // Atomically check the activated grant, reserve this phase and insert its
  // unique claim. A lost acknowledgement must never allow a second dispatch.
  claim(request: Claim): Promise<"claimed" | "denied" | "unknown">;
  score: ExecutionAdapter;
  gepa: Pick<Parameters<typeof runGepaHillclimb>[0], "propose" | "evaluate" | "verifyEvaluationReceipt">;
  hooks?: Hooks;
};
export type LoadWorkload = (
  planSha256: string, phase: Phase["name"], poll: number,
) => Promise<Workload | "waiting" | null>;

function blocked(reason: Blocked["reason"], spend_usd: number | null): Blocked {
  return { status: "blocked", reason, spend_usd };
}

type Planned = ReturnType<typeof planOptimizeWorkload>;

async function searchModels({ baseline, plan }: Planned, workload: Workload): Promise<StepResult> {
  const result = await executeBaselineFanout(baseline, workload.score, workload.hooks);
  const { spend_usd, spend_complete } = result.usage;
  if (!spend_complete) return blocked("reconcile", null);
  if (result.state === "failed" || result.results.some(arm => arm.status !== "ok")) {
    return blocked("incomplete_search", spend_usd);
  }
  const [incumbent, ...candidates] = result.results;
  const gates = baseline.protected_families;
  const best = candidates.filter(arm => protectedFamiliesPass(arm, incumbent, gates))
    .sort((a, b) => b.quality! - a.quality!)[0];
  if (!best) return blocked("protected_family", spend_usd);
  const summary = {
    candidate_sha256: best.candidate_sha256, dev_score: best.quality!,
    incumbent_dev_score: incumbent.quality!, spend_usd,
  };
  if (summary.dev_score >= plan.search.target_score) {
    return { status: "review", source: "search", target_met: true, ...summary };
  }
  // Align numeric arrays with the frozen gate order. Family names stay private.
  return { status: "optimize", seed: {
    ...summary,
    family_scores: gates.map(g => best.family_scores[g.family]),
    family_floors: gates.map(g => Math.max(g.target_score, incumbent.family_scores[g.family] - g.max_regression)),
  } };
}

async function optimizePrompt({ plan, plan_sha256 }: Planned, seed: Seed, workload: Workload): Promise<StepResult> {
  const { rows, candidates, incumbent, protected_families, ...binding } = plan.search;
  const input: GepaInput = {
    ...binding,
    schema_version: GEPA_CONTROLLER_SCHEMA,
    run_id: plan_sha256,
    train_rows: plan.train_rows,
    dev_rows: rows,
    seed: candidates.find(c => c.candidate_sha256 === seed.candidate_sha256)!,
    seed_dev_quality: seed.dev_score,
    seed_family_scores: Object.fromEntries(protected_families.map((g, i) => [g.family, seed.family_scores[i]])),
    // Applying the allowed regression twice could violate the original gate.
    protected_families: protected_families.map((g, i) => ({ ...g, target_score: seed.family_floors[i] })),
    fuse: plan.gepa,
  };
  const { propose, evaluate, verifyEvaluationReceipt } = workload.gepa;
  const result = await runGepaHillclimb({ input, propose, evaluate, verifyEvaluationReceipt, hooks: workload.hooks });
  const spend_usd = seed.spend_usd + result.spend_usd;
  if (!result.spend_complete) return blocked("reconcile", null);
  if (result.state === "failed" || !result.checkpoint.history.some(entry => entry.status === "ok")) {
    return blocked("incomplete_gepa", spend_usd);
  }
  return {
    status: "review", source: result.best_dev_quality > seed.dev_score ? "gepa" : "search",
    candidate_sha256: result.incumbent.candidate_sha256, dev_score: result.best_dev_quality,
    incumbent_dev_score: seed.incumbent_dev_score, target_met: result.state === "target_reached", spend_usd,
  };
}

export async function executeOptimizeStep(
  digest: string, phase: Phase, poll: number, load: LoadWorkload,
): Promise<StepResult> {
  const spent = phase.name === "gepa" ? phase.seed.spend_usd : 0;
  if (!hash.safeParse(digest).success) return blocked("invalid_plan", spent);
  try {
    const workload = await load(digest, phase.name, poll);
    if (workload === "waiting") return { status: "waiting" };
    if (!workload) return blocked("unauthorized", spent);
    let prepared: Planned;
    try {
      prepared = planOptimizeWorkload(workload.plan);
    } catch {
      return blocked("invalid_plan", spent);
    }
    if (prepared.plan_sha256 !== digest) return blocked("invalid_plan", spent);
    const { plan } = prepared;
    if (workload.evidence.ok !== true || sha256(workload.evidence.hashes) !== sha256(plan.evidence)) {
      return blocked("stale_evidence", spent);
    }
    if (phase.name === "gepa" && (!plan.gepa.max_reflections ||
        plan.gepa.max_spend_usd < 2 * plan.gepa.max_cost_per_call_usd)) {
      return blocked("incomplete_gepa", spent);
    }
    const key = { plan_sha256: digest, phase: phase.name };
    const claim = await workload.claim({
      ...key, idempotency_key: sha256(key),
      max_spend_usd: phase.name === "search" ? plan.search.fuse.max_spend_usd : plan.gepa.max_spend_usd,
    });
    if (claim === "denied") return blocked("unauthorized", spent);
    if (claim !== "claimed") return blocked("reconcile", null);
    return await (phase.name === "search"
      ? searchModels(prepared, workload)
      : optimizePrompt(prepared, phase.seed, workload));
  } catch {
    // Never serialize an adapter exception or guess whether a call was billed.
    return blocked("reconcile", null);
  }
}
