# Make a Harbor 1.4 Eval — Reference

## Canonical Harbor 1.4 Bundle Layout

Every task compiles to a self-contained Harbor 1.4 (`schema_version = "1.4"`) directory:

```text
<task_slug>/
  task.toml                       # schema_version="1.4", [verifier] environment_mode="separate", [[verifier.collect]]
  instruction.md                  # Minimal task prompt (no role prompts, instructions == reward)
  environment/
    Dockerfile                    # network_mode="no-network", USER agent, WORLD_CURRENT_TIME
    w0_snapshot.json              # Read-only initial world state W0 (or seed_fixture.py)
    allowed_services.json         # Tool-surface mode (api | zapier) + allowed_services list
    cartridge_config.json         # Cartridge contract metadata
  solution/
    solve.sh                      # Oracle trajectory (must score 100%)
    decoy.sh                      # Plausible-but-wrong shortcut (must score 0%)
  tests/
    test.sh                       # HUD tri-state wrapper (pass=1, fail=0, rc>=2 or missing artifact -> infra_error/null)
    test_state.py                 # End-state assertions (positive invariants + negative guards)
```

## Schemas & TypeScript Validators

Canonical JSON Schemas live in `schemas/harbor-1.4/`:

- `schemas/harbor-1.4/task.schema.json` — Harbor 1.4 task bundle contract
- `schemas/harbor-1.4/atif-trace.schema.json` — Lossless multi-turn `atif.v1` trace contract (`loss_ratio == 0`)
- `schemas/harbor-1.4/verdict.schema.json` — HUD tri-state verdict (`pass | fail | infra_error`)
- `schemas/harbor-1.4/gate-receipt.schema.json` — 3-Point Anti-Reward-Inversion Gate + `CanonicalGroupSplitGuard` receipt

Import the validators from `dist/harbor/index.js`:

- `validateHarbor14Bundle(bundle)` — checks `schema_version = "1.4"`, `verifier.environment_mode = "separate"`, `semantics = "hud_tristate"`, required files, and SHA-256 integrity.
- `validateAtifTrace(trace)` — enforces lossless `atif.v1` multi-turn payload preservation.
- `classifyHudTriState(input)` / `validateHudTriStateVerdict(verdict)` — enforces `pass -> 1`, `fail -> 0`, `infra_error -> null`.
- `evaluateCanonicalGroupSplitGuard(input)` — enforces zero entity (`canonical_entity_id`) and task-hash overlap across `train`, `dev`, `test`, `sealed_test` plus `sealed_test_sha256` verification.
- `evaluateThreePointGate(input)` — produces a hash-bound `harbor.gate_receipt.v1` requiring `nop = 0%`, `oracle = 100%`, `decoy = 0%`, `0` lint errors, and clean `CanonicalGroupSplitGuard`.

## Prime `verifiers` -> Harbor 1.4 Conversion (4 `mocked-saas-world` Primitives)

Use `convertPrimeVerifiersTaskToHarbor14(input)` from `dist/harbor/index.js` when migrating Prime `verifiers` (AutomationBench-style) tasks into Harbor 1.4. It encodes all four required cartridge primitives:

1. **Strict `WorldState` schema parity (`extra = "forbid"`)** — pin exact field names to the upstream `WorldState` model so invalid keys raise validation errors instead of drifting silently.
2. **Dual tool-surface router (`api` vs. `zapier`)** — enforce `allowed_services` inside the container so out-of-scope app calls return a credentials error rather than mutating untracked state.
3. **Frozen deterministic clock (`meta.current_time`)** — inject `WORLD_CURRENT_TIME` in `environment/Dockerfile` and `w0_snapshot.json` instead of reading wall-clock `datetime.now()`.
4. **Atomic state persistence + fail-closed `[[verifier.collect]]`** — flush every tool mutation atomically to `/app/workspace/world_end_state.json`; missing or corrupt artifacts emit `infra_error` (`reward = null`), never a fake `0.0`.
