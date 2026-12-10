---
name: make-harbor-eval
description: Use when a developer wants to author or compile a Harbor 1.4 separate-verifier eval from an idea, traces, or a repo — "make an eval", "build a Harbor 1.4 benchmark", "turn traces into a Harbor environment", "calibrate a verifier with 3 cards", or "convert Prime verifiers to Harbor 1.4".
metadata:
  understudy:
    mode: interactive
    safety: local-first
    cli_required: false
---

# Make a Harbor 1.4 Eval

Author, calibrate, and validate a canonical **Harbor 1.4** (`schema_version = "1.4"`) separate-verifier benchmark bundle with HUD tri-state verdicts (`pass | fail | infra_error`), lossless `atif.v1` multi-turn traces, and a 3-Point Anti-Reward-Inversion Gate receipt.

Harbor 1.4 is Orchestra's single interchange format across simulation, trace ingestion, reliability auditing, difficulty calibration, and RL handoff.

## Safety Gates

- **Synthetic `W0` only.** Seed `environment/w0_snapshot.json` or `environment/seed_fixture.py` with synthetic entities; never embed customer transcripts, secrets, or ground-truth answers in agent-readable files.
- **Separate verifier mandatory.** Every bundle must declare `[verifier] environment_mode = "separate"` and `network_mode = "no-network"` (or `"isolated"`) so `tests/` is sealed away from the agent container.
- **Tri-state fail-closed.** Never collapse timeouts, `pytest` `rc >= 2`, or missing/corrupt `[[verifier.collect]]` artifacts into fake `0.0` scores — emit `status = "infra_error"` with `reward = null`.
- **3-Point Gate before promotion.** Do not promote or publish a task until `harbor lint` has `0` errors, `CanonicalGroupSplitGuard` confirms zero entity/hash overlap across splits, and `nop = 0%`, `oracle = 100%`, `decoy = 0%`.
- **Explicit spend approval.** Local authoring and validation cost `$0.00`. Confirm estimated spend before dispatching any paid hosted eval or training run through Orchestra Train.

## Resolve CLI

Prefer the installed `orchestra` binary (or `understudy` alias) for Orchestra Train MCP/API integration, or use the TypeScript validators in `dist/harbor/index.js`:

```bash
command -v orchestra || command -v understudy
```

## 6-Ingredient Task Capture Contract

Capture these six ingredients before compiling a Harbor 1.4 bundle:

1. **World Cartridge & Goal** — Pick one cartridge family (`sql-ledger`, `git-repo`, `document-pack`, `mocked-saas-world`) and state the task goal in 1–2 plain sentences.
2. **Seed / Gold Reference (`W*`)** — Start from an idea, lossless `atif.v1` traces, or a GitHub repo (`Repo2RLEnv`), defining the target end-state artifact path and schema.
3. **World Snapshot (`W0`)** — Materialize read-only initial state (`environment/w0_snapshot.json` or `environment/seed_fixture.py`) with frozen clock (`WORLD_CURRENT_TIME`) and zero leaked answers.
4. **Hidden Day-1 Context & Invariants** — Embed realistic policies inside `W0` (never in the prompt), separating strict **Hard Invariants** (checked in `tests/test_state.py`) from lenient **Soft Style** notes.
5. **3 Model-Blind Calibration Cards** — Review three unlabeled candidate outputs (**Routine Pass**, **Plausible-Bad Decoy**, **Alternative Valid Approach**) with `Accept` / `Needs Material Fix` / `Missing Context` + 1-line note; inject every accepted rule directly into `tests/test_state.py` until verifier alignment is `3/3`.
6. **Entity Split Key & 3-Point Gate** — Tag every task with `canonical_entity_id` for `CanonicalGroupSplitGuard`, verify `harbor lint` (`0` errors), and record the hash-bound `harbor.gate_receipt.v1` (`nop=0%`, `oracle=100%`, `decoy=0%`).

## RL Prompting Hygiene Rules

Apply these four rules to every `instruction.md`:

- **Minimal prompts** — State only the real task objective and output contract; cut filler and scaffolding.
- **No role prompts** — Omit persona framing ("You are a world-class analyst..."); it adds variance without signal.
- **`instructions == reward`** — Every stated requirement in `instruction.md` must be asserted in `tests/test_state.py`, and every hard assertion must trace back to `instruction.md` or Day-1 `W0` policy.
- **Tool descriptions belong to tools** — Define parameters and usage in the tool schema/MCP surface, never duplicated inside `instruction.md`.

## Orchestra Train `/mcp` & `/api/train/*` Integration

Once local validation passes (`validateHarbor14Bundle`, `evaluateCanonicalGroupSplitGuard`, `evaluateThreePointGate`), connect to Orchestra Train via `orchestra train mcp` (`/mcp`) or authenticated `/api/train/*` endpoints:

- Synthesize or validate bundles via `/api/train/environments/*` (including lossless `atif.v1` `/import-traces`).
- Record hypotheses and promotion/rejection edges via `/api/train/hypotheses` (`tested_by`, `promotes`, `rejects`).
- Log verifier friction or bright ideas via `/api/train/feedback/*`.

See [`reference.md`](reference.md) for the Harbor 1.4 file tree, Prime `verifiers` -> Harbor 1.4 conversion recipe (4 `mocked-saas-world` primitives), and TypeScript validator usage.
