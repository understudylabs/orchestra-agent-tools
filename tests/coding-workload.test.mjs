import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseCodingWorkload, createCodingWorkload, headerProjectFor } from '../dist/onboarding/coding-workload.js';
import { UnderstudyApiError } from '../dist/internal/http.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const auth = { orgId: 'org_example' };
const other = { id: 'w_main', name: 'main', capture_enabled: false };
const dedicated = { id: 'w_claude', name: 'claude-code', capture_enabled: false };
function fixture(choice = '__create__', approved = true, capture = true) {
  const writes = []; let options; let capturePrompts = 0;
  return { writes, get options() { return options; }, get capturePrompts() { return capturePrompts; }, deps: {
    interactive: true,
    select: async choices => { options = choices; return choice; },
    confirm: async () => approved,
    capture: async () => { capturePrompts++; return capture; },
    create: async enabled => { writes.push(enabled); return {...dedicated, capture_enabled: enabled}; },
  } };
}
test('offers Claude-specific creation before unrelated workloads, including nonempty projects', async () => {
  const f = fixture(); const result = await chooseCodingWorkload(auth, [other], undefined, f.deps);
  assert.match(f.options[0].name, /Create claude-code/); assert.equal(f.options[1].value, 'main');
  assert.equal(result.name, 'claude-code'); assert.deepEqual(f.writes, [true]);
});
test('reuses dedicated workload without changing its capture policy', async () => {
  const f = fixture('claude-code');
  assert.equal(await chooseCodingWorkload(auth, [other, dedicated], undefined, f.deps), dedicated);
  assert.equal(f.options[0].value, 'claude-code'); assert.equal(f.writes.length, 0); assert.equal(f.capturePrompts, 0);
});
test('empty project supports capture opt-out and creation cancellation', async () => {
  const f = fixture('__create__', true, false);
  assert.equal((await chooseCodingWorkload(auth, [], undefined, f.deps)).capture_enabled, false);
  const canceled = fixture('__create__', false);
  assert.equal(await chooseCodingWorkload(auth, [], undefined, canceled.deps), undefined);
  assert.equal(canceled.capturePrompts, 0); assert.equal(canceled.writes.length, 0);
});
test('explicit or selected existing workload is preserved; noninteractive never creates', async () => {
  const f = fixture('main');
  assert.equal(await chooseCodingWorkload(auth, [other], undefined, f.deps), other);
  f.deps.interactive = false;
  assert.equal(await chooseCodingWorkload(auth, [other], 'main', f.deps), other);
  await assert.rejects(chooseCodingWorkload(auth, [other], undefined, f.deps), /--workload/);
  assert.equal(f.writes.length, 0);
});
test('create conflicts and permission failures offer an actionable retry path', async () => {
  for (const [status, pattern] of [[409, /just created/], [403, /administrator/]]) {
    const f = fixture();
    f.deps.create = async () => { throw new UnderstudyApiError({ status, errorType: 'test', message: 'failed', requestId: 'synthetic' }); };
    await assert.rejects(chooseCodingWorkload(auth, [], undefined, f.deps), pattern);
  }
});
test('creating claude-code posts to the organization, not a per-user project', async () => {
  const saved = Object.fromEntries(['HOME','UNDERSTUDY_API_KEY','UNDERSTUDY_GATEWAY_URL'].map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch; const root = mkdtempSync(join(tmpdir(), 'orchestra-coding-workload-'));
  const calls = [];
  try {
    process.env.HOME = root; process.env.UNDERSTUDY_API_KEY = 'synthetic-key'; process.env.UNDERSTUDY_GATEWAY_URL = 'https://synthetic.example.test';
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ...dedicated, project_id: 'project_default', capture_enabled: true }), { status: 201, headers: { 'content-type': 'application/json' } });
    };
    const created = await createCodingWorkload(auth, true);
    assert.equal(created.name, 'claude-code');
    assert.deepEqual(calls, [{ url: 'https://synthetic.example.test/admin/v1/orgs/org_example/workloads', method: 'POST', body: { name: 'claude-code', capture_enabled: true } }]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(root, { recursive: true, force: true });
  }
});
test('setup keeps the project header only when the name alone reaches another workload', async () => {
  const chosen = { id: 'usp_team_shared', name: 'shared', project_id: 'proj_b' };
  const slugs = [];
  const deps = (reached) => ({ lookup: async () => { if (reached instanceof Error) throw reached; return reached; }, slug: async id => { slugs.push(id); return 'team-b'; } });
  // The name reaches the chosen workload: save only the name.
  assert.equal(await headerProjectFor(auth, chosen, deps(chosen)), undefined);
  // An alias in the default project shadows the name: keep the chosen workload's project.
  assert.equal(await headerProjectFor(auth, chosen, deps({ id: 'usp_default_shared', name: 'shared-renamed', project_id: 'proj_default' })), 'team-b');
  // The name is ambiguous across projects: keep the project too.
  const ambiguous = new UnderstudyApiError({ status: 404, errorType: 'invalid_request_error', message: 'Workload not found.', requestId: 'synthetic' });
  assert.equal(await headerProjectFor(auth, chosen, deps(ambiguous)), 'team-b');
  assert.deepEqual(slugs, ['proj_b', 'proj_b']);
  // Other failures are not mistaken for a shadowed name.
  const outage = new UnderstudyApiError({ status: 503, errorType: 'server_error', message: 'Unavailable.', requestId: 'synthetic' });
  await assert.rejects(headerProjectFor(auth, chosen, deps(outage)), error => error.status === 503);
});
