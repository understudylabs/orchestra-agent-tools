import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildMockedSaasWorldCartridgeSpec,
  classifyHudTriState,
  computeHarborBundleSha256,
  convertPrimeVerifiersTaskToHarbor14,
  evaluateCanonicalGroupSplitGuard,
  evaluateThreePointGate,
  validateAtifTrace,
  validateHarbor14Bundle,
  validateHudTriStateVerdict,
} from "../dist/harbor/index.js";

test("Harbor 1.4 JSON schemas are valid JSON with expected $id", () => {
  const schemaFiles = [
    "task.schema.json",
    "atif-trace.schema.json",
    "verdict.schema.json",
    "gate-receipt.schema.json",
  ];
  for (const file of schemaFiles) {
    const raw = readFileSync(join(process.cwd(), "schemas/harbor-1.4", file), "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(parsed.$id, `https://orchestra.ai/schemas/harbor-1.4/${file}`);
  }
});

test("classifyHudTriState maps pass/fail/infra_error and never collapses infra errors into 0.0", () => {
  const pass = classifyHudTriState({ exitCode: 0 });
  assert.equal(pass.status, "pass");
  assert.equal(pass.reward, 1);
  assert.equal(validateHudTriStateVerdict(pass).valid, true);

  const fail = classifyHudTriState({ exitCode: 1 });
  assert.equal(fail.status, "fail");
  assert.equal(fail.reward, 0);
  assert.equal(validateHudTriStateVerdict(fail).valid, true);

  const pytestInternal = classifyHudTriState({ exitCode: 2 });
  assert.equal(pytestInternal.status, "infra_error");
  assert.equal(pytestInternal.reward, null);
  assert.equal(pytestInternal.infra_error_code, "PYTEST_INTERNAL_ERROR");
  assert.equal(validateHudTriStateVerdict(pytestInternal).valid, true);

  const timeout = classifyHudTriState({ exitCode: 124, timedOut: true });
  assert.equal(timeout.status, "infra_error");
  assert.equal(timeout.reward, null);
  assert.equal(timeout.infra_error_code, "TIMEOUT");

  const missingArtifact = classifyHudTriState({ exitCode: 2, missingArtifact: true });
  assert.equal(missingArtifact.status, "infra_error");
  assert.equal(missingArtifact.reward, null);
  assert.equal(missingArtifact.infra_error_code, "MISSING_ARTIFACT");

  const fakeZeroInfra = {
    schema_version: "harbor.verdict.v1",
    status: "infra_error",
    reward: 0,
    infra_error_code: "TIMEOUT",
    reason: "fake zero",
  };
  assert.equal(validateHudTriStateVerdict(fakeZeroInfra).valid, false);
});

test("validateAtifTrace enforces lossless atif.v1 multi-turn traces", () => {
  const validTrace = {
    schema: "atif.v1",
    trace_id: "trace-synth-001",
    domain: "finance",
    full_prompt: "Reconcile synthetic invoice INV-1001.",
    messages: [
      { role: "user", content: "Reconcile synthetic invoice INV-1001." },
      { role: "assistant", content: "Calling ledger_lookup." },
    ],
    tool_calls: [{ id: "tc-1", name: "ledger_lookup", arguments: { id: "INV-1001" }, turn_index: 1 }],
    tool_results: [{ tool_call_id: "tc-1", name: "ledger_lookup", content: { ok: true }, turn_index: 1 }],
    timestamps: {
      started_at: "2026-10-01T00:00:00Z",
      ended_at: "2026-10-01T00:00:04Z",
      turn_timestamps: ["2026-10-01T00:00:00Z", "2026-10-01T00:00:02Z"],
    },
    outcomes: {
      solved: true,
      status: "pass",
      failure_reason: null,
      reward: 1,
      expected: "INV-1001 reconciled",
    },
    payload_stats: { raw_bytes: 512, retained_bytes: 512, loss_ratio: 0 },
  };
  assert.equal(validateAtifTrace(validTrace).valid, true);

  const lossyTrace = {
    ...validTrace,
    payload_stats: { raw_bytes: 512, retained_bytes: 256, loss_ratio: 0.5 },
  };
  assert.equal(validateAtifTrace(lossyTrace).valid, false);
});

test("convertPrimeVerifiersTaskToHarbor14 emits valid Harbor 1.4 bundle with all 4 mocked-saas-world primitives", () => {
  const result = convertPrimeVerifiersTaskToHarbor14({
    task_slug: "synth-timesheet-to-invoice",
    title: "Synthetic Timesheet to Invoice",
    domain: "finance",
    split: "test",
    canonical_entity_id: "finance:acme-synth-001",
    prompt: "Create the monthly invoice in accounting and send the summary email.",
    initial_state: {
      slack: { channels: [{ name: "billing", messages: [] }] },
      quickbooks: { invoices: [] },
      gmail: { messages: [] },
    },
    tool_surface_mode: "api",
    allowed_services: ["slack", "quickbooks", "gmail"],
    current_time: "2026-03-10T09:00:00Z",
    assertions: [
      {
        id: "qb_invoice_created",
        description: "QuickBooks invoice created for synthetic client",
        service: "quickbooks",
        expression: 'len(state.get("quickbooks", {}).get("invoices", [])) == 1',
      },
      {
        id: "no_duplicate_emails",
        description: "No duplicate summary emails sent",
        service: "gmail",
        expression: 'len(state.get("gmail", {}).get("messages", [])) <= 1',
        negative: true,
      },
    ],
  });

  assert.equal(result.lint.valid, true, result.lint.errors.join("; "));
  assert.equal(result.bundle.schema_version, "1.4");
  assert.equal(result.bundle.verifier.environment_mode, "separate");
  assert.equal(result.bundle.verifier.semantics, "hud_tristate");

  // 4 cartridge primitives from PR #371
  assert.equal(result.cartridge.world_state_schema.extra, "forbid");
  assert.equal(result.cartridge.world_state_schema.strict_field_parity, true);
  assert.equal(result.cartridge.tool_surface_router.mode, "api");
  assert.deepEqual(result.cartridge.tool_surface_router.allowed_services, ["gmail", "quickbooks", "slack"]);
  assert.equal(result.cartridge.tool_surface_router.out_of_scope_behavior, "credentials_error");
  assert.equal(result.cartridge.deterministic_clock.env_var, "WORLD_CURRENT_TIME");
  assert.equal(result.cartridge.deterministic_clock.current_time, "2026-03-10T09:00:00Z");
  assert.equal(result.cartridge.state_persistence.atomic_flush, true);
  assert.equal(result.cartridge.state_persistence.verifier_collect.fail_closed, true);
  assert.equal(result.cartridge.state_persistence.missing_or_corrupt_verdict, "infra_error");

  assert.ok(result.bundle.files["task.toml"].includes('environment_mode = "separate"'));
  assert.ok(result.bundle.files["environment/Dockerfile"].includes("WORLD_CURRENT_TIME"));
  assert.ok(result.bundle.files["tests/test.sh"].includes("infra_error"));

  // Tampered sha256 fails lint
  const tampered = { ...result.bundle, sha256: "0".repeat(64) };
  assert.equal(validateHarbor14Bundle(tampered).valid, false);
});

test("CanonicalGroupSplitGuard and 3-Point Anti-Reward-Inversion Gate enforce zero overlap and nop=0%/oracle=100%/decoy=0%", () => {
  const cleanSplitGuard = evaluateCanonicalGroupSplitGuard({
    splits: {
      train: [{ canonical_entity_id: "entity-a", task_slug: "task-1" }],
      dev: [{ canonical_entity_id: "entity-b", task_slug: "task-2" }],
      sealed_test: [{ canonical_entity_id: "entity-c", task_slug: "task-3" }],
    },
  });
  assert.equal(cleanSplitGuard.passed, true);
  assert.ok(cleanSplitGuard.sealed_test_sha256);

  const leakySplitGuard = evaluateCanonicalGroupSplitGuard({
    splits: {
      train: [{ canonical_entity_id: "entity-a", task_slug: "task-1" }],
      sealed_test: [{ canonical_entity_id: "entity-a", task_slug: "task-3" }],
    },
  });
  assert.equal(leakySplitGuard.passed, false);
  assert.deepEqual(leakySplitGuard.overlapping_entities["train<->sealed_test"], ["entity-a"]);

  const converted = convertPrimeVerifiersTaskToHarbor14({
    task_slug: "synth-offboarding-check",
    domain: "hr",
    canonical_entity_id: "entity-c",
    prompt: "Process synthetic offboarding request.",
    initial_state: { hris: { employees: [] } },
    allowed_services: ["hris"],
    current_time: "2026-03-10T09:00:00Z",
    assertions: [
      {
        id: "employee_offboarded",
        description: "Employee marked offboarded",
        service: "hris",
        expression: 'True',
      },
    ],
  });

  const passingReceipt = evaluateThreePointGate({
    task_slug: converted.bundle.task_slug,
    bundle_sha256: converted.bundle.sha256,
    harbor_lint: converted.lint,
    nop: classifyHudTriState({ exitCode: 1 }),
    oracle: classifyHudTriState({ exitCode: 0 }),
    decoy: classifyHudTriState({ exitCode: 1 }),
    split_guard: cleanSplitGuard,
  });
  assert.equal(passingReceipt.passed, true);
  assert.equal(passingReceipt.three_point_gate.passed, true);
  assert.equal(passingReceipt.blocking_errors.length, 0);

  // Reward inversion: decoy scores pass (100%) -> gate MUST fail
  const invertedReceipt = evaluateThreePointGate({
    task_slug: converted.bundle.task_slug,
    bundle_sha256: converted.bundle.sha256,
    harbor_lint: converted.lint,
    nop: classifyHudTriState({ exitCode: 1 }),
    oracle: classifyHudTriState({ exitCode: 0 }),
    decoy: classifyHudTriState({ exitCode: 0 }),
    split_guard: cleanSplitGuard,
  });
  assert.equal(invertedReceipt.passed, false);
  assert.equal(invertedReceipt.three_point_gate.passed, false);
  assert.ok(invertedReceipt.blocking_errors.some((e) => e.includes("three_point_gate.decoy")));
});
