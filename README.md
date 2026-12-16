<div align="center">

# Orchestra Agent Tools

**Type `/orchestra:onboard` in Claude Code — or the matching onboarding
command in your agent — and it walks your LLM app from captured traces to a
measured, cheaper — often local — model, with evidence you can trust.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-docs.understudylabs.com-6e56cf)](https://docs.understudylabs.com)
[![Skills](https://img.shields.io/badge/skill%20library-skills%2F-2ea44f)](skills/README.md)
[![Backed by Y Combinator](https://img.shields.io/badge/backed%20by-Y%20Combinator-F0652F)](https://www.ycombinator.com)

Works with **Claude Code** · **Cursor** · **Codex** · **Devin** (OpenCode and Hermes Agent: deprecated)

</div>

---

Orchestra (formerly Understudy) maintains this public, MIT-licensed skill
library plus a thin CLI. It gives your coding agent the playbooks to evaluate
an AI workload locally, optimize it, and route it to a better-value model —
**local-first, with no uploads, no provider calls, and nothing spent by
default**. The CLI and plugin are `orchestra` (`understudy` still works as a
CLI alias, and rerunning the installer replaces the old `understudy` plugin).

## Get started (30 seconds)

```bash
curl -fsSL https://raw.githubusercontent.com/understudylabs/orchestra-agent-tools/main/install.sh | bash
```

You need macOS or Linux (on Windows, use WSL) and Node.js 22.19 or newer. The
installer checks both before it changes anything and tells you the fix for your
machine; with Homebrew it offers to install Node for you. Run `orchestra doctor`
any time to see what Orchestra can find. The installer then installs the CLI
and hands over to `orchestra init`, a short guided setup:

1. **What to set up:** Orchestra account + coding-agent plugin (recommended),
   the same plus the local model lab (Apple Silicon: the Orchestra 2B model,
   about 3.6 GB, downloads in the background; its MLX runtime needs
   [uv](https://docs.astral.sh/uv/), installed with Homebrew only if you say
   yes), choose agents, or just the CLI.
2. **A checklist** that ticks off the CLI, your sign-in (we email a one-time
   code you type right there; an existing sign-in is kept) and the plugin for
   every coding agent it finds: Claude Code, Codex, Cursor, Devin.
3. **Where do you want to start?** Claude Code (or the Codex CLI) opens here
   with Orchestra ready. For the Claude desktop app, ChatGPT (Codex) or Cursor,
   the prompt is copied and the app is opened; paste it into a new chat. Run
   `orchestra start` to get back to this screen any time.

Anything that needs your attention is listed once, at the end.

Codex Desktop does not require the Codex CLI for plugin setup. Without a
`codex` executable, the installer adds Orchestra to your personal plugin
marketplace, preserving other entries. Restart Codex Desktop or ChatGPT, open
Plugins, select your personal marketplace, and install Orchestra; then start a
new chat. This adds skills, not gateway routing. The `orchestra codex` gateway
launcher still requires the Codex CLI. To remove the Desktop plugin, uninstall
it in Plugins and remove only its `orchestra` entry from
`~/.agents/plugins/marketplace.json`.

The CLI comes from the published npm package `@orchestraai/agent-tools`. If
npm has no release yet (or with `--from-source`), the installer builds it from
the GitHub `main` branch instead.

The default install uses the smaller Vercel conversation backend. The optional
Pi backend can be added later without reinstalling:

```bash
npm install -g @earendil-works/pi-ai@0.80.6 @earendil-works/pi-coding-agent@0.80.6
```

Then, in Claude Code:

```text
/reload-plugins
/orchestra:onboard
```

That's it. Onboarding profiles your machine, asks what you're working on, and
points the plugin at your real workload. Local work needs no account. On other
agents the activation command differs slightly — see
[Pick your platform](#pick-your-platform).

> Unless you pick the local model lab, the installer does **not** download
> model weights or set up MLX, and it never makes frontier calls or spends
> money.

<details>
<summary><b>Installer options: non-interactive, resume, agent selection, developer install</b></summary>

Non-interactive installs use option 1 without prompting (sign in later with
`orchestra login`); add `--local-models` for the lab on Apple Silicon or
`--skip-login` to skip the sign-in prompt:

```bash
curl -fsSL https://raw.githubusercontent.com/understudylabs/orchestra-agent-tools/main/install.sh | bash -s -- --yes
```

Override the agent prompt with
`--agents auto|all|claude-code|cursor|codex|opencode|hermes|devin|none`.

The installer is resumable. It writes step markers under
`~/.understudy/agent-tools/install-state`; after a failed run:

```bash
curl -fsSL https://raw.githubusercontent.com/understudylabs/orchestra-agent-tools/main/install.sh | bash -s -- --resume
```

Or jump directly to a step:

```bash
curl -fsSL https://raw.githubusercontent.com/understudylabs/orchestra-agent-tools/main/install.sh | bash -s -- --from-step 2
```

Developer install from a clone:

```bash
npm install
npm run build
node dist/bin.js --help
```

</details>

## Update Orchestra Agent Tools

Rerun the same installer. It installs the newest CLI release and refreshes the
selected agent adapters and skills; your sign-in is kept:

```bash
curl -fsSL https://raw.githubusercontent.com/understudylabs/orchestra-agent-tools/main/install.sh | bash
```

The [`install-agent-adapter`](skills/install-agent-adapter/SKILL.md) skill
repairs or refreshes how an agent discovers the existing skills. It does not
update the underlying checkout by itself. Platforms may still require a
plugin reload, window reload, restart, or new session after an update.

## What it does

- **Captures evidence** from your real LLM traffic — traces, transcripts, or a
  public benchmark — into a local, redacted evidence base.
- **Builds a real eval** — harness, environment, metric, validator, and
  holdout — so improvements are measured, not vibed.
- **Optimizes the workload** — prompt optimization (GEPA/DSPy), local model
  labs, distillation, and RLM training, all runnable on your machine.
- **Picks a route** — compare model sweeps, estimate hosted costs, then ramp a
  percentage of traffic to a cheaper model while the rest stays on your
  current provider.
- **Ships a conservative claim packet** — what changed, how it was measured,
  and what it saves, stated only as strongly as the evidence supports.

The whole OSS loop runs locally and is skill-led:

```mermaid
flowchart LR
    A["Capture<br/>evidence"] --> B["Attach harness +<br/>environment"]
    B --> C["Confirm metric,<br/>validator, holdout"]
    C --> D["Rerun<br/>baseline"]
    D --> E["Optimize<br/>workload"]
    E --> F["Conservative<br/>claim packet"]
```

Registration is not required for that loop. Hosted gateway access is available
after `orchestra login`; browser, channel, daemon, and desktop-runtime
commands remain outside this public CLI until intentionally extracted.

## How it's built

Orchestra Agent Tools is **agent-platform-neutral at the skill layer**. All six
supported coding agents share the same [`skills/`](skills/) tree and differ
only in a thin adapter: manifest, install path, reload step, and onboarding
invocation. The adapter registry lives in
[`docs/agent-platform-adapters.md`](docs/agent-platform-adapters.md) and is
exposed through `orchestra platforms`.

| Spine | Path | Purpose |
| --- | --- | --- |
| CLI | `src/` | Thin TypeScript shortcuts for auth, artifact checks, and durable runs. |
| Skills | `skills/` | MVP progressive-disclosure agent playbooks — **the product**. |
| Docs | `docs/` | Public methodology and release-boundary notes. |
| Platform adapters | `.claude-plugin/`, `.cursor-plugin/`, `.codex-plugin/`, `.opencode/`, `.hermes/`, `.devin/`, `.agents/`, `AGENTS.md` | Thin manifests exposing the same skill tree to each coding-agent surface. |
| Scripts | `scripts/` | Repo hygiene checks, not product CLI code. |

The CLI stays boring on purpose. Workflow judgment belongs in skills; durable
shortcuts belong in TypeScript only when the agent needs reliable execution,
auth injection, artifact writes, or a safety gate.

The hosted surface this CLI consumes is documented at
[docs.understudylabs.com](https://docs.understudylabs.com) — see
[open-source/agent-tools](https://docs.understudylabs.com/open-source/agent-tools)
for how this repo fits the platform and
[open-source/cli](https://docs.understudylabs.com/open-source/cli) for the
command-level CLI reference.

## Pick your platform

The installer autodetects these; each can also be set up by hand. The
[`install-agent-adapter`](skills/install-agent-adapter/SKILL.md) skill contains
the agent-run install/update/verify flow for every platform.

| Agent harness | Default installer behavior | Activation |
| --- | --- | --- |
| Claude Code | Autodetected when `claude` is on `PATH`; installs the local Claude plugin. | Run `/reload-plugins`, then `/orchestra:onboard`. |
| Cursor | Autodetected when Cursor is present; links this repo into `~/.cursor/plugins/local/orchestra`. | Restart Cursor or run **Developer: Reload Window**, then ask Cursor Agent to use the Understudy onboarding skill. |
| Codex | Autodetected when `codex` is on `PATH`; registers the local Codex marketplace from `.agents/plugins/marketplace.json`. | Run `/plugins`, choose `orchestra-skills`, install or enable `orchestra`, then start a new thread if needed. |
| OpenCode (deprecated) | Installed only with `--agents opencode`; links the shared skills into `~/.config/opencode/skills`. | Restart OpenCode or open a new TUI session, then run `/orchestra-onboard`. |
| Hermes Agent (deprecated) | Installed only with `--agents hermes`; registers a stable `~/.understudy/skills` symlink in `skills.external_dirs`. | Run `/reload-skills` (or start a new `hermes` session), then `/onboard` or ask Hermes to use the Orchestra onboarding skill. |
| Devin | Autodetected when the `DEVIN` or `DEVIN_SESSION_ID` env var is set or `~/.devin` exists; the installer builds the GitHub source and links the CLI globally. | Ask Devin: *Use the Understudy onboarding skill for this project.* |

Every path is local-only: installing an adapter does not authenticate, upload
data, download model weights, or make provider calls.

All adapters expose the same skill tree; there are no platform-specific forks.
For manual setup, removal, or adapter internals, see
[`docs/agent-platform-adapters.md`](docs/agent-platform-adapters.md). You can
also inspect the live registry from the CLI:

```bash
orchestra platforms
orchestra platforms --inspect claude-code
orchestra --json platforms
```

## First commands

```bash
orchestra spine              # prints the public workflow
orchestra skills --list      # list every installed skill
orchestra skills --search gateway
orchestra platforms          # supported agent adapters
orchestra doctor             # local environment check
orchestra models runtime doctor  # verify the pinned Apple Silicon VLM engine
```

`spine` prints the public workflow and points agents at
`skills/understudy/SKILL.md`.

Understudy Desktop is deprecated; the remaining `orchestra desktop` commands
print a deprecation warning and will be removed in a future release. See
[`docs/desktop-deprecation.md`](docs/desktop-deprecation.md).

## The skill tree

`skills/understudy/SKILL.md` is the public entrypoint. It routes to exactly
one capability worker per intent, grouped by journey stage; deeper playbooks
live in each skill's `references/` directory:

| Stage | Skills |
| --- | --- |
| **Setup & first run** | install-agent-adapter, compatibility install shims, onboard, ladder (the onboarding "climb") |
| **Understand & capture** | understand-workload, export-trace, ingest-traces (incl. the capture-directory profiler), capture-evidence (incl. the public-benchmark on-ramp), design-simulated-environment |
| **Local models** | manage-local-models, run-local-model-lab, recursive-language-model (incl. RLM pedagogical training) |
| **Compare & diagnose** | compare-model-sweep, compare-trajectories |
| **Plan hosted runs** | plan-hosted-run (provider routing + cost estimation) |
| **Optimize** | optimize-workload, optimize-agentic-workload (read-only search loops and state-mutating API workflows) |
| **Train locally** | curate-trajectories, distill-classifier, local-distillation-lab (incl. the pedagogical arm) |
| **RL handoff** | prepare-verifier-handoff (decide → author env → package → hand off) |
| **Gateway & routing** | use-understudy-gateway (incl. the frontier-keys decision), ramp-and-verify, check-routing-health (self-service diagnostics) |
| **Writing & papers** | deslop, latex-paper-polish |

[`skills/README.md`](skills/README.md) is the authoritative index with
per-skill descriptions — keep it in sync when adding skills. See
[`docs/current-functionality.md`](docs/current-functionality.md) for the
migration ledger.

<details>
<summary><b>Skill design notes: handoff-only skills, optimizer boundary, benchmarks</b></summary>

`prepare-verifier-handoff` is intentionally handoff-only. It is for workloads
that need a future Orchestra verifier/RL-environment release or an external
partner path after local validation and prompt optimization are insufficient.
Prime Intellect Verifiers is the current preferred referral for that rung.

Optimizer implementation stays upstream. Do not vendor GEPA or add the full
private runtime as a dependency. The implementation contract is documented in
[`docs/optimize-workload-contract.md`](docs/optimize-workload-contract.md),
the evidence-ladder methodology behind it in
[`docs/methodology-framework.md`](docs/methodology-framework.md). The
TypeScript-to-`uv` Python bridge pattern is documented in
[`docs/uv-python-bridge.md`](docs/uv-python-bridge.md).

**Public benchmark golden path.** For a public demo or agent smoke test, use
the public-benchmark on-ramp in
[`skills/capture-evidence/references/public-benchmark-path.md`](skills/capture-evidence/references/public-benchmark-path.md).
It points agents at public upstream benchmarks such as
[Zapier AutomationBench](https://github.com/zapier/AutomationBench) and
[Harvey LAB](https://github.com/harveyai/harvey-labs). Keep benchmark harnesses
upstream; use Orchestra for capture, splits, baselines, optimization, and
conservative claims.

</details>

## Going hosted (optional)

Everything above runs without an account. When you want the hosted gateway,
the first auth journey is intentionally narrow:

```bash
orchestra login --email you@company.com   # emails a one-time code
orchestra login --code 123456             # completes sign-in (non-TTY shells)
orchestra doctor --hosted
orchestra workloads list
orchestra workloads create classify --capture
orchestra gateway probe --provider anthropic --workload classify
orchestra captures list --project rehearsal --workload classify
orchestra captures list --project rehearsal --workload classify --from 2026-06-07T10:14:00Z --to 2026-06-07T10:16:00Z --json
orchestra captures export --request-ids-file request-ids.txt --project rehearsal --out .understudy/capture-batch --include-payload --yes
orchestra traces export <trace-id> --project rehearsal --out .understudy/trace-exports --include-payload --yes
orchestra traces export --trace-ids-file trace-ids.txt --project rehearsal --out .understudy/trace-exports --include-payload --yes
orchestra traces export --project rehearsal --workload classify --date 2026-08-29 --out .understudy/trace-exports/day --include-payload --yes
orchestra evals build --project rehearsal --workload classify --name classification-day --out .understudy/evals/classification-day --yes
orchestra routes set classify --project rehearsal --model-id glm-5.1 --traffic-pct 10
orchestra routes show classify --project rehearsal
orchestra routes clear classify --project rehearsal
```

To correlate a database execution with hosted captures when no request ID was
saved, use the timestamp search above. It returns indexed request IDs without
downloading payloads. See [capture time search](docs/capture-time-search.md) for
timezones, inspecting candidates, and exporting selected matches.

`routes set` writes control-plane route config: your application keeps calling
the normal gateway while a percentage of traffic goes to the selected
Orchestra model and the rest remains passthrough/frontier.

<details>
<summary><b>How login, doctor, probes, captures, and routes behave</b></summary>

`login --email` uses the Orchestra email-code registration flow. In an
interactive terminal it prompts for the code inline; in a non-TTY shell (a
coding agent, a script) it sends the code and exits, and `login --code`
completes the pending sign-in — so an agent can drive sign-up as two plain
shell commands. It stores the returned `sk_*` in
`~/.understudy/credentials.json` with mode `600` and writes a repo-local
`.understudy/config.json` when the platform returns a default project. `run`
injects `UNDERSTUDY_API_KEY`, `UNDERSTUDY_GATEWAY_URL`, and the non-secret
`UNDERSTUDY_ORG_ID` when known into the child process; do not copy secrets
into repo files or chat output.

`doctor --hosted` checks credentials, gateway health, projects, keys, models,
and workloads without provider calls. `gateway probe` is an explicit tiny live
call and prints request metadata, not the completion text. If you need BYOK for
the probe, pass `--byok-env ENV_NAME`; the CLI reads the key from the
environment and never persists or prints it. `captures list/get` are
metadata-first and redacted by default. Full capture export is opt-in,
file-only, and requires `--include-payload --yes`. For a customer-owned batch,
put one request id per line in a file and pass `--request-ids-file`; the CLI
retries transient failures, resumes from completed files, and writes
`failed-request-ids.txt`. Redacted batch files use `.summary.json`, keeping
them distinct from full-payload `.payload.json` files. `traces export` can
resolve explicit trace IDs through the customer trace request-ID endpoint, or
download exactly one raw workload day through `--workload`. Workload mode uses
the rolling latest 24 hours by default; `--date YYYY-MM-DD` selects a completed
UTC calendar day. There is no unbounded `--all` trace scan. Explicit traces
write a private `trace.json` membership manifest, per-request files, and batch
failure manifests. Workload days write only a final ordered
`source/index.jsonl` and `source/summary.json` after success. `models list`
shows public Orchestra model IDs and
display names only.

If the coding agent has an approved native email connector, it may complete the
email-code prompt by reading the fresh Understudy sign-in email directly. The
agent should search only for the current login email, use the code once, and
not print the code or retain it in artifacts.

The hosted contracts behind these commands are documented on the docs site: the
[control-plane API](https://docs.understudylabs.com/reference/control-plane)
(what `workloads`, `routes`, and `captures` call), the
[routing](https://docs.understudylabs.com/concepts/routing) and
[capture](https://docs.understudylabs.com/concepts/capture) semantics, the
gateway [request headers](https://docs.understudylabs.com/reference/request-headers)
and [response headers](https://docs.understudylabs.com/reference/response-headers),
and the [CLI command reference](https://docs.understudylabs.com/open-source/cli)
for every command in the journey above.

For agents that read loose `.claude/skills/` directories but not plugins,
`orchestra setup` remains as the legacy fallback: it copies the onboarding
skill into `./.claude/skills/` (`--global` for `~/.claude/skills/`). Either
way, then ask the coding agent to convert the current repo to Orchestra or
add a thin GEPA/DSPy optimizer. The installed onboarding skill starts by
checking `orchestra status --json` and stops with a clear login instruction
if the user is not authenticated.

</details>

## CLI reference

The TypeScript CLI currently owns the public tools surface. Every command
accepts the global `--json` flag (before or after the subcommand) and emits
machine-readable JSON where supported.

<details>
<summary><b>Full command list and CLI boundaries</b></summary>

```text
spine
platforms
skills
doctor
login
logout
status
projects (deprecated: workloads belong to your organization)
keys
models
workloads
captures
gateway
routes
setup
setup-code
run
capture-evidence   (alias: understand)
capture-import
optimize-workload
workflows init optimize-workload
route-decision
value
experiments
next
```

`setup-code` is skill-routed. It does not patch files directly; it tells the
coding agent to use `skills/onboard/setup-code.md` and the matching framework
recipe.

`gateway` is intentionally probe-only: `gateway health` checks healthz and
`gateway probe` sends one explicit tiny request. It is not a daemon, proxy,
browser, chat runtime, or hosted agent surface. Full-runtime command names such
as `browser`, `channels`, `schedule`, `daemon`, `agent`, and `chat` are not
registered in this public CLI. Use `orchestra skills --search <query>` to find
the relevant capability skill instead.

For GEPA/DSPy work, the CLI stays as the guide and gate surface while Python is
used only for small local optimizer environments:

```bash
orchestra optimize-workload adapter run --repo . --adapter dspy-gepa \
  --samples samples.json --input-keys question --output-keys answer \
  --model student-model --reflection-model reflection-model \
  --budget-usd <approved-usd> \
  --input-usd-per-million <conservative-input-price> \
  --output-usd-per-million <conservative-output-price> \
  --num-threads 1 --execute
```

The adapter creates an approval-gated `uv run --no-project --python 3.13`
runtime with exact `dspy==3.4.1`, `gepa[dspy]==0.1.4`, and `cloudpickle==3.1.2`
packages plus `litellm>=1.83,<2`. Climb controls, streaming progress, and the
holdout check are described in
[`docs/dspy-gepa-hill-climbing.md`](docs/dspy-gepa-hill-climbing.md).
Cloudpickle preserves resumable DSPy signature state. That environment, resumable
logs, and owner-only optimizer receipts are local runtime state. They are not
package infrastructure and must not be committed.

For durable model comparison and prompt optimization in a TypeScript app,
run `orchestra workflows init optimize-workload`. The
[Vercel Workflow recipe](docs/optimize-workload-workflow.md) starts with
synthetic data and stops at a dev candidate for review.

For the exact before/after functionality ledger, see
[`docs/current-functionality.md`](docs/current-functionality.md).

</details>

## Privacy

No provider calls, uploads, model downloads, secret-value inspection, or
hosted jobs run by default. After authentication, the CLI emits bounded
product telemetry documented in [`docs/telemetry.md`](docs/telemetry.md);
disable it with `UNDERSTUDY_TELEMETRY=0`.

Read the full policies:

- [`docs/privacy-and-data-boundaries.md`](docs/privacy-and-data-boundaries.md)
- [`docs/security.md`](docs/security.md)
- [`docs/telemetry.md`](docs/telemetry.md)
- [`docs/oss-release-boundary.md`](docs/oss-release-boundary.md)

## Contributing

Agent and contributor conventions live in [`AGENTS.md`](AGENTS.md); the
release process in [`docs/release-checklist.md`](docs/release-checklist.md).
Release archives should pass:

```bash
npm run check
```

**Do not commit:** customer names, domains, prompts, completions, traces, or
datasets; private repo paths or internal-only runbooks; API keys, tokens,
provider secrets, or local env files; hosted production URLs except documented
public defaults.

**Do commit:** local-only TypeScript CLI code, public agent skills, synthetic
templates and docs, and reproducible
command outputs that do not contain private payloads.

## License

MIT.

### Claude Desktop gateway pilot (macOS)

Claude Desktop uses its own third-party inference profile. Quit Desktop before
setup; Orchestra creates the profile on first use without enabling Developer
Mode or opening the configuration screen. Run `orchestra claude-desktop` for the setup,
reconfigure and removal menu; it is also available in `orchestra init` and
`orchestra start`. Guided setup validates your selected scope and offers to open
Desktop when done. For scripted setup:

```sh
orchestra claude-desktop setup --org org_example --project coding --workload desktop --model claude-sonnet-5 --environment test --yes
orchestra claude-desktop status
```

Use an existing project/workload and a Claude model available to your organization.
The profile reads your saved Orchestra sign-in through a credential helper;
it does not embed the API key. Future Desktop inference goes through that scope,
including request/response capture when enabled by its policy. Terminal routing
stays separate. Setup repairs an existing Orchestra terminal hook to prevent it
from overriding Desktop's credentials or attribution.

Open Desktop's Code tab in a test folder and send a small request, then verify
its scope and capture in Orchestra. Configuration alone is **not** verification.
This pilot has no automatic Desktop smoke test and does not claim Cowork,
non-Claude models, or long-session compatibility. Do not run the internal
`credential` subcommand yourself: its stdout is a credential protocol for Desktop.

To restore the previous profile, quit Desktop, run
`orchestra claude-desktop remove`, and restart Desktop. Re-run setup to change
scope or models; externally edited Orchestra profiles are preserved and require
manual reconciliation. Other profiles are left intact.

### Claude Code gateway attribution

Run Claude Code with persistent session and Git attribution using
`orchestra claude`. See [setup, resume, capture/cost reconciliation and PR linking](docs/claude-gateway.md).

### Use Claude Code through Orchestra by default

Run `orchestra claude-setup` once to choose an organization, project, workload,
traffic environment, and capture preferences. Your current model choice is preserved.
The wizard offers a small billable request through Claude before reporting Ready.
The check uses a fixed prompt with no tools or repository files and labels the
traffic as test without changing your saved environment. Capture remains unverified.
After verification, choose **Open Claude Code here**, select a project folder,
or finish with instructions for starting later. Type your request inside Claude,
not at the shell prompt. Use `--no-start` to show instructions without a launch
prompt. Open a new bash/zsh terminal, then use `claude` and `claude --resume` normally;
repository configuration is not required. Requires Claude Code 2.1.309 or later.

Gateway settings live in Orchestra’s private terminal settings file. A managed
bash/zsh function applies them only to terminal launches; Claude Desktop keeps
its own account or gateway authentication. Existing installs should run
`orchestra claude-setup repair` to migrate shared settings (backed up privately).
In an already-open terminal, use `orchestra claude-native-launch` until you open
a new shell. Scripts that bypass shell functions must use that command too.

To check an existing setup, run `orchestra claude-setup verify` (billable).
Noninteractive setup runs the check only with `--verify`; otherwise it reports
configuration as unverified. Failed checks offer retry, sign-in, scope changes,
or removal and restoration.

`orchestra start` offers optional launch, resume, setup status, and session
reports. `orchestra claude-setup remove` restores the settings Orchestra changed
and preserves later user edits. Restart Claude after removal. This is a local
terminal integration; managed policies, disabled mods, and explicit settings or
shell overrides can prevent it. Setup does not change those policies. Repository
or branch changes within a session require a new session to keep attribution
consistent. Captures and prices can arrive later; reports expose those gaps.

Gateway setup adds **Orchestra Flash** to Claude's `/model` picker
without changing the default model. It currently uses the exact
`deepseek-v4.1-flash-1017` model ID; this is a friendly label, not a gateway alias.
Existing custom picker entries are preserved.
After upgrading an existing setup, run `orchestra claude-setup models` (also
available in the setup menu), then restart Claude. Managed model restrictions
still apply. Select the model explicitly with `/model deepseek-v4.1-flash-1017`
if your custom picker slot is already in use.

### Codex gateway pilot

Run Codex CLI through Orchestra’s native OpenAI Responses route in a separate
Codex home. Your normal Codex configuration, sign-in, and desktop sessions stay
unchanged. Sign in with `orchestra login` first, then choose your scope and a
native OpenAI model:

```sh
orchestra codex --org org_example --project coding --workload codex --environment test --model <openai-model-id>
```

For automation, append `-- exec --json "your task"`. The launcher prints an
Orchestra session ID; resume from the same directory and branch with
`orchestra codex --resume <session-id>` (or append `-- exec "follow-up"`).
Credentials are passed through the child environment, not saved in Codex’s
configuration. Requests carry scope, session, and available Git attribution.
Request compression is disabled to preserve request capture.

This pilot does not install a global default or copy your existing plugins,
MCP configuration, or conversations. Launch `codex` normally to use your prior
setup. Native Responses does not translate requests to open models. Codex may
warn about missing model metadata or its optional plugin catalog when running
without a ChatGPT login; a successful gateway response does not validate those
features. Capture and pricing must be verified separately.
