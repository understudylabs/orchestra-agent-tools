export const HARBOR_SCHEMA_VERSION = "1.4" as const;
export const ATIF_SCHEMA_VERSION = "atif.v1" as const;
export const HARBOR_VERDICT_SCHEMA_VERSION = "harbor.verdict.v1" as const;
export const HARBOR_GATE_RECEIPT_SCHEMA_VERSION = "harbor.gate_receipt.v1" as const;

export type HarborSplit = "train" | "dev" | "test" | "sealed_test";

export type HudTriStateVerdict = "pass" | "fail" | "infra_error";

export type HudInfraErrorCode =
  | "HARNESS_ERROR"
  | "TIMEOUT"
  | "RUNTIME_ERROR"
  | "PYTEST_INTERNAL_ERROR"
  | "MISSING_ARTIFACT"
  | "CORRUPT_ARTIFACT";

export interface HudTriStateEvaluation {
  schema_version: typeof HARBOR_VERDICT_SCHEMA_VERSION;
  status: HudTriStateVerdict;
  reward: 1 | 0 | null;
  reason: string;
  exit_code?: number | null;
  infra_error_code?: HudInfraErrorCode;
  partial_credit?: number | null;
}

export interface AtifToolCall {
  id: string;
  name: string;
  arguments: unknown;
  turn_index: number;
  timestamp?: string;
}

export interface AtifToolResult {
  tool_call_id: string | null;
  name: string | null;
  content: unknown;
  turn_index: number;
  timestamp?: string;
}

export interface AtifMessage {
  role: string;
  content: unknown;
  name?: string;
  tool_call_id?: string;
  tool_calls?: AtifToolCall[];
  timestamp?: string;
  [key: string]: unknown;
}

export interface AtifTrace {
  schema: typeof ATIF_SCHEMA_VERSION;
  trace_id: string;
  domain: string;
  full_prompt: string;
  messages: AtifMessage[];
  tool_calls: AtifToolCall[];
  tool_results: AtifToolResult[];
  timestamps: {
    started_at: string | null;
    ended_at: string | null;
    turn_timestamps: string[];
  };
  outcomes: {
    solved: boolean | null;
    status: string;
    failure_reason: string | null;
    reward: number | null;
    expected: string | null;
  };
  payload_stats: {
    raw_bytes: number;
    retained_bytes: number;
    loss_ratio: number;
  };
  raw?: Record<string, unknown>;
}

export interface HarborVerifierCollectSpec {
  source: string;
  destination: string;
  fail_closed?: boolean;
}

export interface HarborVerifierConfig {
  environment_mode: "separate";
  semantics: "hud_tristate";
  timeout_sec?: number;
  collect?: HarborVerifierCollectSpec[];
}

export type HarborCartridgeFamily =
  | "sql-ledger"
  | "git-repo"
  | "document-pack"
  | "mocked-saas-world"
  | "custom";

export interface HarborEnvironmentConfig {
  network_mode: "no-network" | "isolated";
  cartridge_family?: HarborCartridgeFamily;
  tool_surface_mode?: "api" | "zapier" | "cli" | "mcp";
  current_time?: string;
  allowed_services?: string[];
}

export interface HarborTaskFiles {
  "task.toml": string;
  "instruction.md": string;
  "environment/Dockerfile": string;
  "solution/solve.sh": string;
  "tests/test.sh": string;
  "tests/test_state.py": string;
  "environment/seed_fixture.py"?: string;
  "environment/w0_snapshot.json"?: string;
  "environment/allowed_services.json"?: string;
  "environment/cartridge_config.json"?: string;
  "solution/decoy.sh"?: string;
  "decoy/wrong.sh"?: string;
  [relativePath: string]: string | undefined;
}

export interface HarborTaskBundle {
  schema_version: typeof HARBOR_SCHEMA_VERSION;
  task_slug: string;
  title?: string;
  domain: string;
  split: HarborSplit;
  canonical_entity_id: string;
  verifier: HarborVerifierConfig;
  environment: HarborEnvironmentConfig;
  files: HarborTaskFiles;
  sha256: string;
  source_trace_id?: string;
}

export interface HarborLintReport {
  valid: boolean;
  error_count: number;
  warning_count: number;
  errors: string[];
  warnings: string[];
}

export interface ThreePointGateArmResult {
  pass_rate: number | null;
  verdict: HudTriStateVerdict;
  expected_pass_rate: 0 | 1;
  passed: boolean;
  reason?: string;
}

export interface CanonicalGroupSplitGuardResult {
  guard: "CanonicalGroupSplitGuard";
  entity_key_field: string;
  splits_checked: HarborSplit[];
  overlapping_entities: Record<string, string[]>;
  overlapping_task_hashes: Record<string, string[]>;
  sealed_test_sha256: string | null;
  passed: boolean;
}

export interface ThreePointGateReceipt {
  schema_version: typeof HARBOR_GATE_RECEIPT_SCHEMA_VERSION;
  harbor_version: typeof HARBOR_SCHEMA_VERSION;
  task_slug: string;
  bundle_sha256: string;
  sealed_test_sha256: string | null;
  harbor_lint: HarborLintReport;
  three_point_gate: {
    nop: ThreePointGateArmResult;
    oracle: ThreePointGateArmResult;
    decoy: ThreePointGateArmResult;
    passed: boolean;
  };
  split_guard: CanonicalGroupSplitGuardResult;
  passed: boolean;
  blocking_errors: string[];
  warnings: string[];
  created_at: string;
}

export interface SplitRecordInput {
  canonical_entity_id?: string | null;
  task_slug?: string;
  [key: string]: unknown;
}

export interface CanonicalGroupSplitGuardInput {
  splits: Partial<Record<HarborSplit, SplitRecordInput[]>>;
  entity_key_field?: string;
  expected_sealed_test_sha256?: string | null;
}

export interface ThreePointGateInput {
  task_slug: string;
  bundle_sha256: string;
  harbor_lint: HarborLintReport;
  nop: HudTriStateEvaluation;
  oracle: HudTriStateEvaluation;
  decoy: HudTriStateEvaluation;
  split_guard: CanonicalGroupSplitGuardResult;
  created_at?: string;
}

export interface MockedSaasWorldCartridgeSpec {
  cartridge_family: "mocked-saas-world";
  world_state_schema: {
    source_model: string;
    extra: "forbid";
    strict_field_parity: true;
    required_namespaces: string[];
  };
  tool_surface_router: {
    mode: "api" | "zapier";
    allowed_services: string[];
    out_of_scope_behavior: "credentials_error";
  };
  deterministic_clock: {
    env_var: "WORLD_CURRENT_TIME";
    current_time: string;
    freeze_wall_clock: true;
  };
  state_persistence: {
    end_state_path: string;
    atomic_flush: true;
    verifier_collect: HarborVerifierCollectSpec;
    missing_or_corrupt_verdict: "infra_error";
  };
}

export interface PrimeVerifiersAssertionSpec {
  id: string;
  description: string;
  service: string;
  expression: string;
  negative?: boolean;
}

export interface PrimeVerifiersTaskInput {
  task_slug: string;
  title?: string;
  domain: string;
  split?: HarborSplit;
  canonical_entity_id: string;
  prompt: string;
  initial_state: Record<string, unknown>;
  tool_surface_mode?: "api" | "zapier";
  allowed_services: string[];
  current_time: string;
  assertions: PrimeVerifiersAssertionSpec[];
  oracle_commands?: string[];
  decoy_commands?: string[];
  world_state_model?: string;
  timeout_sec?: number;
}

export interface PrimeToHarborConversionResult {
  bundle: HarborTaskBundle;
  cartridge: MockedSaasWorldCartridgeSpec;
  lint: HarborLintReport;
}
