import { waitForSleep } from "@workflow/vitest";
import { expect, test } from "vitest";
import { start } from "workflow/api";
import { getWorld } from "workflow/runtime";
import { optimizeWorkload } from "./generated/workflow.ts";
import { exampleRun } from "./generated/workload.ts";

async function events(runId: string) {
  const world = await getWorld();
  const history = await world.events.list({ runId, pagination: { limit: 100 } });
  return history.data.map(event => event.eventType);
}

test("the generated workflow wakes from search and reaches a zero-cost GEPA review", async () => {
  const run = await start(optimizeWorkload, [exampleRun]);
  const wait = await waitForSleep(run, { timeout: 10_000 });
  await run.wakeUp({ correlationIds: [wait] });
  expect(await run.returnValue).toMatchObject({
    plan_sha256: exampleRun, phase: "gepa", status: "review", source: "gepa",
    dev_score: 0.95, spend_usd: 0, target_met: true,
  });
  const history = await events(run.runId);
  expect(history.filter(type => type === "step_completed")).toHaveLength(3);
  expect(history.filter(type => type === "wait_completed")).toHaveLength(1);
});

test("a different plan digest blocks before the first wait", async () => {
  const run = await start(optimizeWorkload, ["0".repeat(64)]);
  expect(await run.returnValue).toMatchObject({
    phase: "search", status: "blocked", reason: "unauthorized", spend_usd: 0,
  });
  expect(await events(run.runId)).not.toContain("wait_created");
});
