# Optimize a workload with Vercel Workflow

Compare the incumbent and candidate models on the same dev rows. If the
highest-scoring eligible candidate meets your target, return it for review.
Otherwise use that candidate to seed a bounded GEPA prompt search on train
and dev. The result includes the candidate hash, both dev scores, whether
the target was met, and reported spend. Holdout evaluation, savings claims
and route changes remain separate decisions.

## Try the example

In a TypeScript project with a local installation of
`@orchestraai/agent-tools` containing this recipe, run

```sh
npm install workflow@5.12.0
npx understudy workflows init optimize-workload
```

The CLI creates `workflows/optimize-workload/workflow.ts` and `workload.ts`.
Use `--dir src/workflows/optimize-workload` for another new directory inside
the project. The command refuses existing destinations and symlinks. It
doesn't install dependencies, start a job or send workload data.

Configure the [Workflow SDK for Next.js](https://workflow-sdk.dev/docs/getting-started/next)
by wrapping your existing Next config with `withWorkflow` from `workflow/next`.
The SDK compiles the directives in the generated source. Keep the following
code server-side, for example in a file next to `workflow.ts`.

```ts
import { start } from "workflow/api";
import { optimizeWorkload } from "./workflow";
import { exampleRun } from "./workload";

export async function startExample() {
  const run = await start(optimizeWorkload, [exampleRun]);
  return run.runId;
}
```

From your local dev server, call `startExample()` once. The synthetic
workload waits one minute for its simulated inputs, then runs both
executors with fixed responses and zero model charges. Use
[`getRun(runId)`](https://workflow-sdk.dev/docs/api-reference/workflow-api/get-run)
from `workflow/api` in a later server request. Check `await run.status`
and read `await run.returnValue` on completion. The expected result includes
`status: "review"`, `source: "gepa"`, `target_met: true` and `spend_usd: 0`.

From an Agent Tools checkout you can also exercise the compiled workflow
without a Next.js app, credentials or deployment. The test wakes the timer
early and checks the SDK event history.

```sh
npm ci
npm --prefix tests/vercel-workflow ci --ignore-scripts
npm --prefix tests/vercel-workflow test
```

## Resume after a local server restart

The SDK's [Local World](https://workflow-sdk.dev/docs/worlds/local)
persists run history but keeps timers in memory. To restore pending waits
on a single Next.js dev server, add this startup hook to `instrumentation.ts`
beside `app/`. Merge it into `register` if your app already has one.

```ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "development") {
    const { getWorld } = await import("workflow/runtime");
    const world = await getWorld();
    await world.start?.();
  }
}
```

Start the example, save its run ID and stop the dev server during the wait.
Restart with the same data directory and inspect the **original** run ID.
Calling `startExample()` again creates a separate run. Keep one local
worker per data directory. If the process exited during a provider call,
reconcile that call before retrying.

## Connect a real workload

Keep `workflow.ts` and replace the entire synthetic `workload.ts` module.
The workflow only needs the approved plan's SHA-256 digest. Validate and
authorize it on the server **before** calling `start`. Workflow arguments,
step results and errors can enter durable history. Keep prompts, row IDs,
credentials, provider responses and artifact locations in private storage.

1. **Prepare the evidence.** Follow the [optimization gates](../skills/optimize-workload/SKILL.md),
   including the check for promptable failures. Run
   `understudy optimize-workload check --repo .` where the evidence lives.
   Bind the plan to the four hashes from `optimizeWorkloadCheck(repo)` in
   `@orchestraai/agent-tools/dist/optimize-workload.js`. Use the same
   `splits.json` digest for `search.split_manifest_sha256`. Verify row membership,
   labels, model identities, prompts and the grader against the frozen artifacts
   when resolving each reference. Keep holdout rows out of the adapters.
2. **Activate one bounded plan.** Use `planOptimizeWorkload` from the
   generated example. Assign a unique `search.run_id`. Bind `scope_sha256`
   to the authenticated tenant, allowed destinations, data and retention
   policy, exact adapter versions and pricing. Show the developer the scope,
   expected spend and `max_spend_usd` (the sum of the two phase ceilings).
   Store the activated digest and immutable plan privately. Changing the plan
   requires a new grant. A budget alone grants no permission.
3. **Load and claim each phase.** Implement `LoadWorkload` to resolve the
   authorized plan and a fresh evidence check on every step. Return `null`
   to deny access, or `"waiting"` while inputs are pending **before dispatch**.
   The recipe waits at most twelve times per phase. In a single durable
   transaction, `claim` must verify the active grant and phase order, reserve
   the phase ceiling and insert the unique idempotency key. Return `"claimed"`
   only for a new reservation, `"denied"` for refused work and `"unknown"`
   for a duplicate or uncertain dispatch. The example's unconditional claim
   is for synthetic data only.
4. **Supply the adapters.** Implement `score`, `propose`, `evaluate` and
   `verifyEvaluationReceipt` using the [executor contracts](../skills/operate-benchmark-lab/references/outcome-executors.md).
   Pass the executor keys through to providers, honor cancellation, store
   the winning configuration by hash, and settle reservations from trusted
   receipts. Use checkpoint hooks for private recovery records. Each phase
   runs inside a step, so set its wall-clock limit below the host timeout.
   The SDK persists completed steps. It cannot resume midway through an
   adapter call or guarantee a provider billed once.

A `blocked` result is terminal. For `reconcile`, missing spend or an
interrupted step, check the host's reservation and provider receipts before
allowing further work. Step retries are disabled. A `review` with
`target_met: false` reports the best eligible dev result within the limits.
Use the [claim packet contract](optimize-workload-contract.md) before
making any performance claim.
