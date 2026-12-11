import { createHash } from "node:crypto";
import {
  ATIF_SCHEMA_VERSION,
  HARBOR_GATE_RECEIPT_SCHEMA_VERSION,
  HARBOR_SCHEMA_VERSION,
  HARBOR_VERDICT_SCHEMA_VERSION,
  type AtifTrace,
  type CanonicalGroupSplitGuardInput,
  type CanonicalGroupSplitGuardResult,
  type HarborLintReport,
  type HarborSplit,
  type HarborTaskBundle,
  type HudInfraErrorCode,
  type HudTriStateEvaluation,
  type SplitRecordInput,
  type ThreePointGateArmResult,
  type ThreePointGateInput,
  type ThreePointGateReceipt,
} from "./types.js";

const TASK_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,79}$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const REQUIRED_HARBOR_FILES = [
  "task.toml",
  "instruction.md",
  "environment/Dockerfile",
  "solution/solve.sh",
  "tests/test.sh",
  "tests/test_state.py",
] as const;

const SPLIT_ORDER: HarborSplit[] = ["train", "dev", "test", "sealed_test"];
const SPLIT_PAIRS: Array<[HarborSplit, HarborSplit]> = [
  ["train", "dev"],
  ["train", "test"],
  ["dev", "test"],
  ["train", "sealed_test"],
  ["dev", "sealed_test"],
];

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== "split" && key !== "split_name" && key !== "source_split")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`;
}

export function canonicalTaskHash(record: unknown): string {
  return createHash("sha256").update(stableStringify(record)).digest("hex");
}

export function computeHarborBundleSha256(files: Record<string, string | undefined>): string {
  const hash = createHash("sha256");
  const sortedPaths = Object.keys(files)
    .filter((filePath) => typeof files[filePath] === "string")
    .sort();
  for (const filePath of sortedPaths) {
    hash.update(filePath);
    hash.update("\0");
    hash.update(files[filePath] as string);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * HUD-style tri-state verifier classifier.
 * Never collapses infrastructure/harness errors (timeouts, pytest rc>=2,
 * missing/corrupt artifacts, runtime crashes) into fake 0.0 task failures.
 */
export function classifyHudTriState(input: {
  exitCode: number | null;
  timedOut?: boolean;
  harnessError?: string | null;
  missingArtifact?: boolean;
  corruptArtifact?: boolean;
  partialCredit?: number | null;
}): HudTriStateEvaluation {
  const makeInfra = (code: HudInfraErrorCode, reason: string): HudTriStateEvaluation => ({
    schema_version: HARBOR_VERDICT_SCHEMA_VERSION,
    status: "infra_error",
    reward: null,
    reason,
    exit_code: input.exitCode,
    infra_error_code: code,
    partial_credit: null,
  });

  if (input.harnessError && input.harnessError.trim()) {
    return makeInfra("HARNESS_ERROR", input.harnessError.trim());
  }
  if (input.missingArtifact) {
    return makeInfra("MISSING_ARTIFACT", "Required verifier collect artifact is missing (fail-closed)");
  }
  if (input.corruptArtifact) {
    return makeInfra("CORRUPT_ARTIFACT", "Required verifier collect artifact is corrupt or unparseable (fail-closed)");
  }
  if (input.timedOut || input.exitCode === 124) {
    return makeInfra("TIMEOUT", "Verifier execution timed out (not a model 0.0 failure)");
  }
  if (input.exitCode === null || input.exitCode === 126 || input.exitCode === 127 || input.exitCode >= 128) {
    return makeInfra(
      "RUNTIME_ERROR",
      `Verifier runtime/environment error (exit_code=${String(input.exitCode)})`,
    );
  }
  if (input.exitCode >= 2) {
    return makeInfra(
      "PYTEST_INTERNAL_ERROR",
      `Verifier exited with internal/usage/collection error (exit_code=${input.exitCode})`,
    );
  }
  if (input.exitCode === 0) {
    return {
      schema_version: HARBOR_VERDICT_SCHEMA_VERSION,
      status: "pass",
      reward: 1,
      reason: "All verifier assertions passed",
      exit_code: 0,
      partial_credit: input.partialCredit ?? 1,
    };
  }
  return {
    schema_version: HARBOR_VERDICT_SCHEMA_VERSION,
    status: "fail",
    reward: 0,
    reason: "Task assertions failed (exit_code=1)",
    exit_code: 1,
    partial_credit: input.partialCredit ?? 0,
  };
}

export function validateHudTriStateVerdict(verdict: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!verdict || typeof verdict !== "object") {
    return { valid: false, errors: ["Verdict must be an object"] };
  }
  const v = verdict as Record<string, unknown>;
  if (v.schema_version !== HARBOR_VERDICT_SCHEMA_VERSION) {
    errors.push(`schema_version must be "${HARBOR_VERDICT_SCHEMA_VERSION}"`);
  }
  if (v.status !== "pass" && v.status !== "fail" && v.status !== "infra_error") {
    errors.push(`status must be one of "pass" | "fail" | "infra_error"`);
  }
  if (v.status === "pass" && v.reward !== 1) {
    errors.push(`status="pass" requires reward=1`);
  }
  if (v.status === "fail" && v.reward !== 0) {
    errors.push(`status="fail" requires reward=0`);
  }
  if (v.status === "infra_error") {
    if (v.reward !== null) {
      errors.push(`status="infra_error" requires reward=null (never collapse infra errors into fake 0.0)`);
    }
    if (typeof v.infra_error_code !== "string" || !v.infra_error_code.trim()) {
      errors.push(`status="infra_error" requires non-empty infra_error_code`);
    }
  }
  if (typeof v.reason !== "string" || !v.reason.trim()) {
    errors.push("reason must be a non-empty string");
  }
  return { valid: errors.length === 0, errors };
}

export function validateHarbor14Bundle(bundle: Partial<HarborTaskBundle> | null | undefined): HarborLintReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!bundle || typeof bundle !== "object") {
    return {
      valid: false,
      error_count: 1,
      warning_count: 0,
      errors: ["Harbor 1.4 bundle must be an object"],
      warnings: [],
    };
  }

  if (bundle.schema_version !== HARBOR_SCHEMA_VERSION) {
    errors.push(`schema_version must be "${HARBOR_SCHEMA_VERSION}" (got ${JSON.stringify(bundle.schema_version)})`);
  }
  if (!bundle.task_slug || !TASK_SLUG_REGEX.test(bundle.task_slug)) {
    errors.push(`task_slug must match ${TASK_SLUG_REGEX.source}`);
  }
  if (!bundle.domain || !bundle.domain.trim()) {
    errors.push("domain must be a non-empty string");
  }
  if (!bundle.split || !SPLIT_ORDER.includes(bundle.split)) {
    errors.push(`split must be one of ${SPLIT_ORDER.join(" | ")}`);
  }
  if (!bundle.canonical_entity_id || !bundle.canonical_entity_id.trim()) {
    errors.push("canonical_entity_id is required for CanonicalGroupSplitGuard");
  }

  if (!bundle.verifier || typeof bundle.verifier !== "object") {
    errors.push("verifier configuration is required");
  } else {
    if (bundle.verifier.environment_mode !== "separate") {
      errors.push(`verifier.environment_mode must be "separate" (Harbor 1.4 contract)`);
    }
    if (bundle.verifier.semantics !== "hud_tristate") {
      errors.push(`verifier.semantics must be "hud_tristate"`);
    }
  }

  if (!bundle.environment || typeof bundle.environment !== "object") {
    errors.push("environment configuration is required");
  } else if (bundle.environment.network_mode !== "no-network" && bundle.environment.network_mode !== "isolated") {
    errors.push(`environment.network_mode must be "no-network" or "isolated"`);
  }

  const files = bundle.files;
  if (!files || typeof files !== "object") {
    errors.push("files map is required");
  } else {
    for (const requiredFile of REQUIRED_HARBOR_FILES) {
      const content = files[requiredFile];
      if (typeof content !== "string" || !content.trim()) {
        errors.push(`Missing or empty required Harbor 1.4 file: ${requiredFile}`);
      }
    }

    const taskToml = files["task.toml"] ?? "";
    if (taskToml) {
      if (!/schema_version\s*=\s*"1\.4"/.test(taskToml)) {
        errors.push(`task.toml must declare schema_version = "1.4"`);
      }
      if (!/environment_mode\s*=\s*"separate"/.test(taskToml)) {
        errors.push(`task.toml must declare verifier environment_mode = "separate"`);
      }
    }

    const testSh = files["tests/test.sh"] ?? "";
    if (testSh && !testSh.includes("infra_error")) {
      errors.push(`tests/test.sh must implement HUD tri-state handling including "infra_error"`);
    }

    const hasDecoy =
      (typeof files["solution/decoy.sh"] === "string" && files["solution/decoy.sh"].trim().length > 0) ||
      (typeof files["decoy/wrong.sh"] === "string" && files["decoy/wrong.sh"].trim().length > 0);
    if (!hasDecoy) {
      warnings.push("Bundle omits solution/decoy.sh (or decoy/wrong.sh); 3-Point Gate requires a plausible decoy");
    }

    const computedSha = computeHarborBundleSha256(files);
    if (!bundle.sha256 || !SHA256_HEX_REGEX.test(bundle.sha256)) {
      errors.push("sha256 must be a valid 64-char lowercase hex digest");
    } else if (bundle.sha256 !== computedSha) {
      errors.push(`sha256 mismatch: expected ${computedSha}, got ${bundle.sha256}`);
    }
  }

  return {
    valid: errors.length === 0,
    error_count: errors.length,
    warning_count: warnings.length,
    errors,
    warnings,
  };
}

export function validateAtifTrace(trace: Partial<AtifTrace> | null | undefined): {
  valid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!trace || typeof trace !== "object") {
    return { valid: false, errors: ["ATIF trace must be an object"], warnings: [] };
  }
  if (trace.schema !== ATIF_SCHEMA_VERSION) {
    errors.push(`ATIF trace schema must be "${ATIF_SCHEMA_VERSION}"`);
  }
  if (!trace.trace_id || !trace.trace_id.trim()) {
    errors.push("ATIF trace_id must be a non-empty string");
  }
  if (!trace.domain || !trace.domain.trim()) {
    errors.push("ATIF domain must be a non-empty string");
  }
  if (typeof trace.full_prompt !== "string" || !trace.full_prompt.trim()) {
    errors.push("ATIF full_prompt must be a non-empty string");
  }
  if (!Array.isArray(trace.messages) || trace.messages.length === 0) {
    errors.push("ATIF messages must be a non-empty array");
  }
  if (!Array.isArray(trace.tool_calls)) {
    errors.push("ATIF tool_calls must be an array");
  }
  if (!Array.isArray(trace.tool_results)) {
    errors.push("ATIF tool_results must be an array");
  }
  if (!trace.payload_stats || typeof trace.payload_stats !== "object") {
    errors.push("ATIF payload_stats is required");
  } else {
    if (trace.payload_stats.loss_ratio > 0) {
      errors.push(
        `ATIF trace must be lossless (loss_ratio=${trace.payload_stats.loss_ratio} > 0)`,
      );
    }
    if (trace.payload_stats.retained_bytes < trace.payload_stats.raw_bytes) {
      errors.push(
        `ATIF retained_bytes (${trace.payload_stats.retained_bytes}) < raw_bytes (${trace.payload_stats.raw_bytes})`,
      );
    }
  }
  if (!trace.outcomes || typeof trace.outcomes !== "object") {
    errors.push("ATIF outcomes object is required");
  }
  if (!trace.timestamps || typeof trace.timestamps !== "object") {
    errors.push("ATIF timestamps object is required");
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function evaluateCanonicalGroupSplitGuard(
  input: CanonicalGroupSplitGuardInput,
): CanonicalGroupSplitGuardResult {
  const entityKeyField = input.entity_key_field?.trim() || "canonical_entity_id";
  const splitsChecked: HarborSplit[] = [];
  const entitySets = new Map<HarborSplit, Set<string>>();
  const hashSets = new Map<HarborSplit, Set<string>>();
  let missingEntityCount = 0;

  for (const splitName of SPLIT_ORDER) {
    const records = input.splits?.[splitName];
    if (!Array.isArray(records)) continue;
    splitsChecked.push(splitName);
    const entities = new Set<string>();
    const hashes = new Set<string>();
    for (const record of records) {
      const entityVal = (record as SplitRecordInput)?.[entityKeyField];
      if (typeof entityVal === "string" && entityVal.trim()) {
        entities.add(entityVal.trim().toLowerCase());
      } else {
        missingEntityCount += 1;
      }
      hashes.add(canonicalTaskHash(record));
    }
    entitySets.set(splitName, entities);
    hashSets.set(splitName, hashes);
  }

  const overlappingEntities: Record<string, string[]> = {};
  const overlappingTaskHashes: Record<string, string[]> = {};

  for (const [splitA, splitB] of SPLIT_PAIRS) {
    const entitiesA = entitySets.get(splitA);
    const entitiesB = entitySets.get(splitB);
    if (entitiesA && entitiesB) {
      const sharedEntities = [...entitiesA].filter((entity) => entitiesB.has(entity)).sort();
      if (sharedEntities.length > 0) {
        overlappingEntities[`${splitA}<->${splitB}`] = sharedEntities.slice(0, 20);
      }
    }

    const hashesA = hashSets.get(splitA);
    const hashesB = hashSets.get(splitB);
    if (hashesA && hashesB) {
      const sharedHashes = [...hashesA].filter((digest) => hashesB.has(digest)).sort();
      if (sharedHashes.length > 0) {
        overlappingTaskHashes[`${splitA}<->${splitB}`] = sharedHashes.slice(0, 20);
      }
    }
  }

  const sealedSet = hashSets.get("sealed_test") ?? hashSets.get("test") ?? null;
  const sealedTestSha256 =
    sealedSet && sealedSet.size > 0
      ? createHash("sha256").update([...sealedSet].sort().join("\n")).digest("hex")
      : null;

  let sealedHashMatches = true;
  if (input.expected_sealed_test_sha256) {
    const expected = input.expected_sealed_test_sha256.trim().toLowerCase();
    sealedHashMatches = SHA256_HEX_REGEX.test(expected) && sealedTestSha256 === expected;
  }

  const passed =
    missingEntityCount === 0 &&
    Object.keys(overlappingEntities).length === 0 &&
    Object.keys(overlappingTaskHashes).length === 0 &&
    sealedTestSha256 !== null &&
    sealedHashMatches;

  return {
    guard: "CanonicalGroupSplitGuard",
    entity_key_field: entityKeyField,
    splits_checked: splitsChecked,
    overlapping_entities: overlappingEntities,
    overlapping_task_hashes: overlappingTaskHashes,
    sealed_test_sha256: sealedTestSha256,
    passed,
  };
}

function evaluateGateArm(
  evaluation: HudTriStateEvaluation,
  expectedPassRate: 0 | 1,
): ThreePointGateArmResult {
  const passRate = evaluation.status === "pass" ? 1 : evaluation.status === "fail" ? 0 : null;
  const passed = evaluation.status !== "infra_error" && passRate === expectedPassRate;
  return {
    pass_rate: passRate,
    verdict: evaluation.status,
    expected_pass_rate: expectedPassRate,
    passed,
    reason: evaluation.reason,
  };
}

/**
 * Evaluates the 3-Point Anti-Reward-Inversion Gate (nop=0%, oracle=100%, decoy=0%),
 * Harbor 1.4 lint (0 errors), and CanonicalGroupSplitGuard zero-overlap.
 */
export function evaluateThreePointGate(input: ThreePointGateInput): ThreePointGateReceipt {
  const nopArm = evaluateGateArm(input.nop, 0);
  const oracleArm = evaluateGateArm(input.oracle, 1);
  const decoyArm = evaluateGateArm(input.decoy, 0);
  const threePointPassed = nopArm.passed && oracleArm.passed && decoyArm.passed;

  const blockingErrors: string[] = [];
  const warnings: string[] = [...input.harbor_lint.warnings];

  if (!input.harbor_lint.valid || input.harbor_lint.error_count > 0) {
    blockingErrors.push(
      `[harbor_lint] ${input.harbor_lint.error_count} error(s): ${input.harbor_lint.errors.join("; ")}`,
    );
  }
  if (!nopArm.passed) {
    blockingErrors.push(
      `[three_point_gate.nop] Expected nop=0% (fail), got verdict=${nopArm.verdict} pass_rate=${String(nopArm.pass_rate)}`,
    );
  }
  if (!oracleArm.passed) {
    blockingErrors.push(
      `[three_point_gate.oracle] Expected oracle=100% (pass), got verdict=${oracleArm.verdict} pass_rate=${String(oracleArm.pass_rate)}`,
    );
  }
  if (!decoyArm.passed) {
    blockingErrors.push(
      `[three_point_gate.decoy] Expected decoy=0% (fail), got verdict=${decoyArm.verdict} pass_rate=${String(decoyArm.pass_rate)}`,
    );
  }
  if (!input.split_guard.passed) {
    blockingErrors.push(
      `[CanonicalGroupSplitGuard] Split leakage or missing entity key/sealed_test detected`,
    );
  }

  return {
    schema_version: HARBOR_GATE_RECEIPT_SCHEMA_VERSION,
    harbor_version: HARBOR_SCHEMA_VERSION,
    task_slug: input.task_slug,
    bundle_sha256: input.bundle_sha256,
    sealed_test_sha256: input.split_guard.sealed_test_sha256,
    harbor_lint: input.harbor_lint,
    three_point_gate: {
      nop: nopArm,
      oracle: oracleArm,
      decoy: decoyArm,
      passed: threePointPassed,
    },
    split_guard: input.split_guard,
    passed: blockingErrors.length === 0,
    blocking_errors: blockingErrors,
    warnings,
    created_at: input.created_at ?? new Date().toISOString(),
  };
}
