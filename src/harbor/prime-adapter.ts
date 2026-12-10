import {
  HARBOR_SCHEMA_VERSION,
  type HarborTaskBundle,
  type HarborTaskFiles,
  type MockedSaasWorldCartridgeSpec,
  type PrimeToHarborConversionResult,
  type PrimeVerifiersAssertionSpec,
  type PrimeVerifiersTaskInput,
} from "./types.js";
import { computeHarborBundleSha256, validateHarbor14Bundle } from "./validator.js";

export const DEFAULT_WORLD_END_STATE_PATH = "/app/workspace/world_end_state.json";
export const DEFAULT_WORLD_STATE_MODEL = "automationbench.schema.world.WorldState";

/**
 * Builds the 4 mocked-saas-world cartridge primitives required for 100% parity
 * when converting Prime `verifiers` (AutomationBench-style) tasks into Harbor 1.4:
 *
 * 1. Strict WorldState parity (`extra="forbid"`, zero schema drift)
 * 2. Dual tool-surface router (`api` vs `zapier`) enforcing `allowed_services`
 * 3. Frozen deterministic clock (`meta.current_time` -> `WORLD_CURRENT_TIME`)
 * 4. Atomic state persistence + `[[verifier.collect]]` fail-closed guard (`infra_error`)
 */
export function buildMockedSaasWorldCartridgeSpec(
  input: PrimeVerifiersTaskInput,
): MockedSaasWorldCartridgeSpec {
  const allowedServices = [...new Set(input.allowed_services.map((s) => s.trim()).filter(Boolean))].sort();
  const namespaces = Object.keys(input.initial_state ?? {}).sort();

  return {
    cartridge_family: "mocked-saas-world",
    world_state_schema: {
      source_model: input.world_state_model ?? DEFAULT_WORLD_STATE_MODEL,
      extra: "forbid",
      strict_field_parity: true,
      required_namespaces: namespaces,
    },
    tool_surface_router: {
      mode: input.tool_surface_mode ?? "api",
      allowed_services: allowedServices,
      out_of_scope_behavior: "credentials_error",
    },
    deterministic_clock: {
      env_var: "WORLD_CURRENT_TIME",
      current_time: input.current_time,
      freeze_wall_clock: true,
    },
    state_persistence: {
      end_state_path: DEFAULT_WORLD_END_STATE_PATH,
      atomic_flush: true,
      verifier_collect: {
        source: DEFAULT_WORLD_END_STATE_PATH,
        destination: "world_end_state.json",
        fail_closed: true,
      },
      missing_or_corrupt_verdict: "infra_error",
    },
  };
}

function renderTaskToml(
  input: PrimeVerifiersTaskInput,
  cartridge: MockedSaasWorldCartridgeSpec,
): string {
  const timeoutSec = input.timeout_sec ?? 180;
  const servicesList = cartridge.tool_surface_router.allowed_services
    .map((s) => JSON.stringify(s))
    .join(", ");

  return [
    `schema_version = "1.4"`,
    ``,
    `[metadata]`,
    `task_slug = ${JSON.stringify(input.task_slug)}`,
    `title = ${JSON.stringify(input.title ?? input.task_slug)}`,
    `domain = ${JSON.stringify(input.domain)}`,
    `canonical_entity_id = ${JSON.stringify(input.canonical_entity_id)}`,
    `source_format = "prime-verifiers"`,
    `cartridge_family = "mocked-saas-world"`,
    `tool_surface_mode = ${JSON.stringify(cartridge.tool_surface_router.mode)}`,
    `current_time = ${JSON.stringify(cartridge.deterministic_clock.current_time)}`,
    `allowed_services = [${servicesList}]`,
    ``,
    `[environment]`,
    `network_mode = "no-network"`,
    `user = "agent"`,
    ``,
    `[verifier]`,
    `environment_mode = "separate"`,
    `semantics = "hud_tristate"`,
    `timeout_sec = ${timeoutSec}`,
    ``,
    `[[verifier.collect]]`,
    `source = ${JSON.stringify(cartridge.state_persistence.verifier_collect.source)}`,
    `destination = ${JSON.stringify(cartridge.state_persistence.verifier_collect.destination)}`,
    `fail_closed = true`,
    ``,
  ].join("\n");
}

function renderDockerfile(cartridge: MockedSaasWorldCartridgeSpec): string {
  return [
    `FROM python:3.12-slim`,
    ``,
    `ENV PYTHONDONTWRITEBYTECODE=1 \\`,
    `    PYTHONUNBUFFERED=1 \\`,
    `    WORLD_CURRENT_TIME=${JSON.stringify(cartridge.deterministic_clock.current_time)} \\`,
    `    WORLD_TOOL_SURFACE=${JSON.stringify(cartridge.tool_surface_router.mode)} \\`,
    `    WORLD_END_STATE_PATH=${JSON.stringify(cartridge.state_persistence.end_state_path)} \\`,
    `    WORLD_STRICT_SCHEMA=forbid`,
    ``,
    `RUN useradd -m -u 1000 agent && mkdir -p /app/workspace /app/environment && chown -R agent:agent /app`,
    `WORKDIR /app`,
    ``,
    `COPY environment/w0_snapshot.json /app/environment/w0_snapshot.json`,
    `COPY environment/allowed_services.json /app/environment/allowed_services.json`,
    `COPY environment/cartridge_config.json /app/environment/cartridge_config.json`,
    `RUN cp /app/environment/w0_snapshot.json ${cartridge.state_persistence.end_state_path} && chown -R agent:agent /app`,
    ``,
    `USER agent`,
    ``,
  ].join("\n");
}

function renderHudTriStateTestSh(): string {
  return [
    `#!/usr/bin/env bash`,
    `set -uo pipefail`,
    ``,
    `VERDICT_DIR="/logs/verifier"`,
    `mkdir -p "\${VERDICT_DIR}"`,
    ``,
    `STATE_FILE="\${VERIFIER_COLLECT_DIR:-/verifier/collected}/world_end_state.json"`,
    `if [[ ! -f "\${STATE_FILE}" ]]; then`,
    `  cat <<'JSON' > "\${VERDICT_DIR}/verdict.json"`,
    `{"schema_version":"harbor.verdict.v1","status":"infra_error","reward":null,"infra_error_code":"MISSING_ARTIFACT","reason":"Required world_end_state.json artifact missing (fail-closed)"}`,
    `JSON`,
    `  exit 2`,
    `fi`,
    ``,
    `python3 -m pytest -q /tests/test_state.py`,
    `RC=$?`,
    ``,
    `if [[ "\${RC}" -eq 0 ]]; then`,
    `  echo "1" > "\${VERDICT_DIR}/reward.txt"`,
    `  cat <<'JSON' > "\${VERDICT_DIR}/verdict.json"`,
    `{"schema_version":"harbor.verdict.v1","status":"pass","reward":1,"exit_code":0,"reason":"All end-state assertions passed"}`,
    `JSON`,
    `  exit 0`,
    `elif [[ "\${RC}" -eq 1 ]]; then`,
    `  echo "0" > "\${VERDICT_DIR}/reward.txt"`,
    `  cat <<'JSON' > "\${VERDICT_DIR}/verdict.json"`,
    `{"schema_version":"harbor.verdict.v1","status":"fail","reward":0,"exit_code":1,"reason":"One or more end-state assertions failed"}`,
    `JSON`,
    `  exit 0`,
    `else`,
    `  rm -f "\${VERDICT_DIR}/reward.txt"`,
    `  cat <<JSON > "\${VERDICT_DIR}/verdict.json"`,
    `{"schema_version":"harbor.verdict.v1","status":"infra_error","reward":null,"exit_code":\${RC},"infra_error_code":"PYTEST_INTERNAL_ERROR","reason":"Verifier exited with rc=\${RC} (infra_error, never fake 0.0)"}`,
    `JSON`,
    `  exit "\${RC}"`,
    `fi`,
    ``,
  ].join("\n");
}

function sanitizePythonIdentifier(raw: string, index: number): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned ? `test_${index}_${cleaned}` : `test_${index}_assertion`;
}

function renderTestStatePy(
  assertions: PrimeVerifiersAssertionSpec[],
  cartridge: MockedSaasWorldCartridgeSpec,
): string {
  const lines = [
    `import json`,
    `import os`,
    `from pathlib import Path`,
    `import pytest`,
    ``,
    `COLLECT_DIR = Path(os.environ.get("VERIFIER_COLLECT_DIR", "/verifier/collected"))`,
    `STATE_PATH = COLLECT_DIR / "world_end_state.json"`,
    `ALLOWED_SERVICES = ${JSON.stringify(cartridge.tool_surface_router.allowed_services)}`,
    `EXPECTED_CURRENT_TIME = ${JSON.stringify(cartridge.deterministic_clock.current_time)}`,
    ``,
    ``,
    `def _load_end_state():`,
    `    if not STATE_PATH.exists():`,
    `        pytest.exit("MISSING_ARTIFACT: world_end_state.json missing", returncode=2)`,
    `    try:`,
    `        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))`,
    `    except Exception as exc:`,
    `        pytest.exit(f"CORRUPT_ARTIFACT: invalid JSON in world_end_state.json: {exc}", returncode=2)`,
    `    if not isinstance(data, dict):`,
    `        pytest.exit("CORRUPT_ARTIFACT: world_end_state.json root must be a JSON object", returncode=2)`,
    `    return data`,
    ``,
    ``,
    `def test_world_state_contract_and_clock():`,
    `    state = _load_end_state()`,
    `    meta = state.get("meta", {})`,
    `    if isinstance(meta, dict) and "current_time" in meta:`,
    `        assert meta["current_time"] == EXPECTED_CURRENT_TIME`,
    ``,
  ];

  assertions.forEach((assertion, index) => {
    const fnName = sanitizePythonIdentifier(assertion.id, index + 1);
    const kind = assertion.negative ? "negative guard" : "positive invariant";
    lines.push(`def ${fnName}():`);
    lines.push(`    """[${kind}] (${assertion.service}) ${assertion.description.replace(/"""/g, "'''")}"""`);
    lines.push(`    state = _load_end_state()`);
    lines.push(`    assert ${assertion.expression}, ${JSON.stringify(assertion.description)}`);
    lines.push(``);
  });

  return lines.join("\n");
}

function renderShellScript(commands: string[], fallbackComment: string): string {
  const body = commands.length > 0 ? commands : [`# ${fallbackComment}`, `exit 0`];
  return [`#!/usr/bin/env bash`, `set -euo pipefail`, ``, ...body, ``].join("\n");
}

/**
 * Deterministically converts a Prime `verifiers` task specification into a
 * canonical Harbor 1.4 separate-verifier bundle with the 4 mocked-saas-world
 * cartridge primitives and HUD tri-state verdict handling.
 */
export function convertPrimeVerifiersTaskToHarbor14(
  input: PrimeVerifiersTaskInput,
): PrimeToHarborConversionResult {
  const cartridge = buildMockedSaasWorldCartridgeSpec(input);
  const split = input.split ?? "test";

  const w0Snapshot = {
    ...input.initial_state,
    meta: {
      ...(typeof input.initial_state.meta === "object" && input.initial_state.meta !== null
        ? (input.initial_state.meta as Record<string, unknown>)
        : {}),
      current_time: cartridge.deterministic_clock.current_time,
    },
  };

  const files: HarborTaskFiles = {
    "task.toml": renderTaskToml(input, cartridge),
    "instruction.md": `${input.prompt.trim()}\n`,
    "environment/Dockerfile": renderDockerfile(cartridge),
    "environment/w0_snapshot.json": `${JSON.stringify(w0Snapshot, null, 2)}\n`,
    "environment/allowed_services.json": `${JSON.stringify(
      {
        mode: cartridge.tool_surface_router.mode,
        allowed_services: cartridge.tool_surface_router.allowed_services,
        out_of_scope_behavior: cartridge.tool_surface_router.out_of_scope_behavior,
      },
      null,
      2,
    )}\n`,
    "environment/cartridge_config.json": `${JSON.stringify(cartridge, null, 2)}\n`,
    "solution/solve.sh": renderShellScript(
      input.oracle_commands ?? [],
      "Oracle trajectory applying all required WorldState mutations atomically",
    ),
    "solution/decoy.sh": renderShellScript(
      input.decoy_commands ?? [],
      "Plausible-but-incomplete decoy trajectory (must score 0.0 on 3-Point Gate)",
    ),
    "tests/test.sh": renderHudTriStateTestSh(),
    "tests/test_state.py": renderTestStatePy(input.assertions, cartridge),
  };

  const bundle: HarborTaskBundle = {
    schema_version: HARBOR_SCHEMA_VERSION,
    task_slug: input.task_slug,
    title: input.title ?? input.task_slug,
    domain: input.domain,
    split,
    canonical_entity_id: input.canonical_entity_id,
    verifier: {
      environment_mode: "separate",
      semantics: "hud_tristate",
      timeout_sec: input.timeout_sec ?? 180,
      collect: [cartridge.state_persistence.verifier_collect],
    },
    environment: {
      network_mode: "no-network",
      cartridge_family: "mocked-saas-world",
      tool_surface_mode: cartridge.tool_surface_router.mode,
      current_time: cartridge.deterministic_clock.current_time,
      allowed_services: cartridge.tool_surface_router.allowed_services,
    },
    files,
    sha256: computeHarborBundleSha256(files),
  };

  const lint = validateHarbor14Bundle(bundle);
  return { bundle, cartridge, lint };
}
