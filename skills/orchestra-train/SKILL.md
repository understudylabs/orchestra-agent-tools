---
name: orchestra-train
description: Operate the hosted Orchestra Train workbench (evals, GEPA, weights training, audit logs) from the CLI or MCP server with user-scoped WorkOS PKCE attribution.
metadata:
  understudy:
    mode: manual
    safety: approval-required
    cli_required: true
---

# Orchestra Train CLI & MCP

Use `orchestra train` (or `understudy train`) to run cloud evaluations, GEPA prompt optimization, training launches, and audit checks on Orchestra Train with full per-user attribution.

## Resolve CLI

Prefer the installed `orchestra` binary (or `understudy` alias) from `@orchestraai/agent-tools`:

```bash
command -v orchestra || command -v understudy
```

## Safety Gates

- **Check active runs first:** Always run `orchestra train runs --project <slug> --running` and `orchestra train audit --limit 10` before launching or stopping jobs so teammates do not step on each other.
- **User-scoped auth only:** Orchestra Train requires a personal WorkOS PKCE token (`orchestra train login`, stored in `~/.config/orchestra-train/credentials.json`) rather than an org-owned API key so every action is attributed to the human operator (`actor_type: "agent"`).
- **Never bypass spend guards:** Paid training launches (`POST /api/train/launches`) enforce server-side spend ceilings and record approver attribution; confirm estimated spend with the user before dispatching paid weights training.
- **No redirect token leaks:** API calls are restricted to `/api/train/*` paths with redirects disabled.

## Authentication

```bash
orchestra train login
orchestra train whoami
```

Credentials refresh automatically on HTTP 401. For a local dev server running with `TRAIN_DEV_AUTH=1`, pass `--base-url http://localhost:3111` or set `ORCHESTRA_TRAIN_URL=http://localhost:3111`.

## Common Commands

```bash
# Inspect active work and audit trail
orchestra train runs --project demo-dad --running
orchestra train audit --limit 20

# List or create shared projects
orchestra train projects list
orchestra train projects create "My Experiment"

# Launch cloud evals or GEPA
orchestra train eval --project demo-dad --model gemini-4-neon --words 300 --effort minimal
orchestra train gepa --project demo-dad --model inkling-2-small --generations 8

# Stop an active run (writes a stop audit event)
orchestra train stop <run-id>

# Start an empty Harbor env, add tasks, run the AI Task Analyst, and freeze an immutable snapshot
orchestra train env create "SQL Migration Bench" --verifier programmatic --project demo-dad
orchestra train env add-task sql-migration-bench --title "Null backfill" --prompt "..." --split train
orchestra train env analyze sql-migration-bench --focus "held-out edge cases"
orchestra train env freeze sql-migration-bench --bump patch

# Inspect failing rollouts or diff two runs task-by-task (all responses include deep UI links)
orchestra train inspect <run-id> --errors
orchestra train diff <baseline-run-id> <candidate-run-id>
```

## MCP Server

Expose all Orchestra Train tools to Claude Code, Codex, Cursor, or any MCP client over stdio:

```bash
orchestra train mcp
```

For the copied setup prompt, find the project with `train_projects`, then call `train_check` once with the supplied project and connection. Open that exact run with `train_open_run`. Navigate immediately to its full private `view_url` in the connected browser and keep the link out of chat. Call `train_onboarding` with the same project, connection and run ID. Confirm the receipt updates and report the run ID. Stop after the $0 check.
