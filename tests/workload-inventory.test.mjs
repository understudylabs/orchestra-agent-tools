import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnderstudyApiError } from "../dist/internal/http.js";
import { listWorkloads, resolveWorkload, setWorkloadRoute } from "../dist/internal/workloads.js";

const gateway = "https://synthetic.example.test";
const auth = { orgId: "org_synthetic" };
const org = { auth, project: null };

async function withFetch(t, routes) {
  const previous = { fetch: globalThis.fetch, key: process.env.UNDERSTUDY_API_KEY, gateway: process.env.UNDERSTUDY_GATEWAY_URL, home: process.env.HOME };
  const root = mkdtempSync(join(tmpdir(), "understudy-workload-inventory-"));
  process.env.HOME = root;
  process.env.UNDERSTUDY_API_KEY = "sk_synthetic_inventory";
  process.env.UNDERSTUDY_GATEWAY_URL = gateway;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(String(url));
    calls.push({ method: init?.method ?? "GET", path: parsed.pathname, search: parsed.search });
    const handler = routes[`${init?.method ?? "GET"} ${parsed.pathname}`];
    const [status, body] = handler ? handler(parsed) : [404, { type: "invalid_request_error", message: "Not found.", request_id: "req_synthetic" }];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  t.after(() => {
    globalThis.fetch = previous.fetch;
    for (const [key, value] of [["UNDERSTUDY_API_KEY", previous.key], ["UNDERSTUDY_GATEWAY_URL", previous.gateway], ["HOME", previous.home]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  return calls;
}

// The default project renamed its "shared" workload and kept the old name as
// an alias; project B has a live workload named "shared".
const defaultShared = { id: "wl_default_shared", name: "shared-renamed", project_id: "proj_default", former_names: [{ project_slug: "main", name: "shared" }] };
const teamShared = { id: "wl_team_shared", name: "shared", project_id: "proj_b" };
const aliasShadow = {
  "GET /admin/v1/orgs/org_synthetic/workloads": () => [200, { workloads: [defaultShared, teamShared], default_project_id: "proj_default" }],
  "GET /admin/v1/orgs/org_synthetic/workloads/shared": () => [200, defaultShared],
  "GET /admin/v1/orgs/org_synthetic/workloads/wl_team_shared": () => [200, teamShared],
  "GET /admin/v1/orgs/org_synthetic/projects": () => [200, { projects: [{ id: "proj_default", slug: "main" }, { id: "proj_b", slug: "team-b" }], cursor: null }],
  "GET /admin/v1/orgs/org_synthetic/projects/proj_b/workloads": () => [200, { workloads: [{ id: teamShared.id, name: teamShared.name }], cursor: null }],
};

test("workloads resolve by name or id through organization routes", async (t) => {
  const calls = await withFetch(t, {
    "GET /admin/v1/orgs/org_synthetic/workloads": () => [200, { workloads: [defaultShared, defaultShared] }],
    "GET /admin/v1/orgs/org_synthetic/workloads/target%2F%2B": () => [200, { id: "wl_target", name: "target/+", project_id: "proj_other" }],
    "GET /admin/v1/orgs/org_synthetic/workloads/no-project": () => [200, { id: "wl_bare", name: "no-project" }],
    "PUT /admin/v1/orgs/org_synthetic/workloads/wl_target/route": () => [200, { workload_id: "wl_target", route_model_id: null }],
  });
  await assert.rejects(() => listWorkloads(auth), /repeated an ID/);

  const resolved = await resolveWorkload(org, "target/+");
  assert.deepEqual({ id: resolved.id, project_id: resolved.project_id }, { id: "wl_target", project_id: "proj_other" });
  assert.equal(calls.at(-1).path, "/admin/v1/orgs/org_synthetic/workloads/target%2F%2B");

  await assert.rejects(() => resolveWorkload(org, "no-project"), /project_id/);
  await assert.rejects(
    () => resolveWorkload(org, "missing"),
    (error) => error instanceof UnderstudyApiError && error.status === 404 && /more than one shares the name/.test(error.message),
  );

  await setWorkloadRoute(auth, resolved, { model_id: null });
  assert.deepEqual(calls.at(-1), { method: "PUT", path: "/admin/v1/orgs/org_synthetic/workloads/wl_target/route", search: "" });
});

test("a name shadowed by another project's alias is refused for changes and honored with a project", async (t) => {
  const calls = await withFetch(t, aliasShadow);

  // Reads follow the gateway: the default project's alias wins.
  assert.equal((await resolveWorkload(org, "shared")).id, "wl_default_shared");

  // A change by bare name could land on the wrong workload, so it is refused.
  await assert.rejects(
    () => resolveWorkload(org, "shared", { forChange: true }),
    /reaches wl_default_shared, but another workload is also named shared \(wl_team_shared\)/,
  );

  // The exact id is unambiguous.
  assert.equal((await resolveWorkload(org, "wl_team_shared", { forChange: true })).id, "wl_team_shared");

  // A named project resolves inside that project through its project route.
  const scoped = await resolveWorkload({ auth, project: { slug: "team-b" } }, "shared", { forChange: true });
  assert.deepEqual({ id: scoped.id, project_id: scoped.project_id }, { id: "wl_team_shared", project_id: "proj_b" });
  assert.ok(calls.some((call) => call.path === "/admin/v1/orgs/org_synthetic/projects/proj_b/workloads"));
  await assert.rejects(
    () => resolveWorkload({ auth, project: { id: "proj_b" } }, "shared-renamed"),
    /No workload named shared-renamed in project proj_b/,
  );
});
