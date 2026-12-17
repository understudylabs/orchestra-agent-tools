import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listWorkloads, resolveWorkload, setWorkloadRoute } from "../dist/internal/workloads.js";

test("workloads resolve by id or name through organization routes", async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.UNDERSTUDY_API_KEY;
  const previousGateway = process.env.UNDERSTUDY_GATEWAY_URL;
  const previousHome = process.env.HOME;
  const root = mkdtempSync(join(tmpdir(), "understudy-workload-inventory-"));
  const auth = { orgId: "org_synthetic" };
  let responses;
  let calls;
  const setup = (next) => {
    responses = next;
    calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      const [status, body] = responses.shift();
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
  };
  const first = { id: "wl_first", name: "first", project_id: "proj_synthetic" };
  const target = { id: "wl_target", name: "target/+", project_id: "proj_other" };
  try {
    process.env.HOME = root;
    process.env.UNDERSTUDY_API_KEY = "sk_synthetic_inventory";
    process.env.UNDERSTUDY_GATEWAY_URL = "https://synthetic.example.test";

    setup([[200, { workloads: [first, target], default_project_id: "proj_synthetic" }]]);
    assert.deepEqual((await listWorkloads(auth)).map((workload) => workload.id), [first.id, target.id]);
    assert.equal(calls[0].url, "https://synthetic.example.test/admin/v1/orgs/org_synthetic/workloads");

    setup([[200, { workloads: [first, first] }]]);
    await assert.rejects(() => listWorkloads(auth), /repeated an ID/);

    setup([[200, target]]);
    const resolved = await resolveWorkload(auth, target.name);
    assert.equal(resolved.id, target.id);
    assert.equal(resolved.project_id, "proj_other");
    assert.equal(calls[0].url, "https://synthetic.example.test/admin/v1/orgs/org_synthetic/workloads/target%2F%2B");

    setup([[404, { type: "invalid_request_error", message: "Workload not found.", request_id: "req_synthetic" }]]);
    await assert.rejects(() => resolveWorkload(auth, "missing"), /No workload named missing in this organization/);

    setup([[200, { id: first.id, name: first.name }]]);
    await assert.rejects(() => resolveWorkload(auth, first.id), /project_id/);

    setup([[200, { workload_id: first.id, route_model_id: null, route_traffic_pct: null }]]);
    await setWorkloadRoute(auth, first, { model_id: null });
    assert.deepEqual(calls, [{ method: "PUT", url: "https://synthetic.example.test/admin/v1/orgs/org_synthetic/workloads/wl_first/route" }]);
    assert.ok(calls.every((call) => !call.url.includes("/projects/")));
  } finally {
    globalThis.fetch = previousFetch;
    for (const [key, value] of [["UNDERSTUDY_API_KEY", previousKey], ["UNDERSTUDY_GATEWAY_URL", previousGateway], ["HOME", previousHome]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
