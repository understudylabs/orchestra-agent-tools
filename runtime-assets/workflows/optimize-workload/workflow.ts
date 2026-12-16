import { sleep } from "workflow";
import { runOptimizeWorkload, type Phase } from "@orchestraai/agent-tools/dist/workflows/recipe.js";
import { executeOptimizeStep } from "@orchestraai/agent-tools/dist/workflows/optimize-workload.js";
import { loadWorkload } from "./workload";

export async function optimizeWorkload(planSha256: string) {
  "use workflow";
  return runOptimizeWorkload(planSha256, {
    execute: (digest, phase, poll) => runPhase(digest, phase, poll),
    async wait(ms) { await sleep(ms); },
  });
}

async function runPhase(planSha256: string, phase: Phase, poll: number) {
  "use step";
  return executeOptimizeStep(planSha256, phase, poll, loadWorkload);
}
// An ambiguous dispatch needs reconciliation with the host's claim store.
runPhase.maxRetries = 0;
