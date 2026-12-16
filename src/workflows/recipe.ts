// Keep this module deterministic and dependency-free. Only opaque hashes,
// counters and aggregate scores cross the durable workflow boundary.
export type Seed = {
  candidate_sha256: string;
  incumbent_dev_score: number;
  dev_score: number;
  family_scores: number[];
  family_floors: number[];
  spend_usd: number;
};

export type Phase = { name: "search" } | { name: "gepa"; seed: Seed };
export type Review = {
  status: "review";
  source: Phase["name"];
  candidate_sha256: string;
  incumbent_dev_score: number;
  dev_score: number;
  target_met: boolean;
  spend_usd: number;
};
export type Blocked = {
  status: "blocked";
  reason: "invalid_plan" | "stale_evidence" | "unauthorized" | "reconcile" |
    "incomplete_search" | "protected_family" | "incomplete_gepa" | "wait_limit";
  spend_usd: number | null;
};
export type StepResult = Review | Blocked | { status: "waiting" } | { status: "optimize"; seed: Seed };
export type OptimizePort = {
  execute(planSha256: string, phase: Phase, poll: number): Promise<StepResult>;
  wait(ms: number): Promise<void>;
};

export async function runOptimizeWorkload(planSha256: string, port: OptimizePort) {
  if (typeof planSha256 !== "string" || !/^[a-f0-9]{64}$/.test(planSha256)) {
    return { status: "blocked" as const, phase: "search" as const, plan_sha256: null,
      reason: "invalid_plan" as const, spend_usd: 0 };
  }
  let phase: Phase = { name: "search" };
  let poll = 0;
  for (;;) {
    const result = await port.execute(planSha256, phase, poll);
    if (result.status === "waiting" && poll < 12) {
      await port.wait(60_000);
      poll++;
      continue;
    }
    if (result.status === "optimize" && phase.name === "search") {
      phase = { name: "gepa", seed: result.seed };
      poll = 0;
      continue;
    }
    const ref = { plan_sha256: planSha256, phase: phase.name };
    if (result.status === "waiting" || result.status === "optimize") {
      return { ...ref, status: "blocked" as const, spend_usd: null,
        reason: result.status === "waiting" ? "wait_limit" as const : "reconcile" as const };
    }
    return { ...ref, ...result };
  }
}
