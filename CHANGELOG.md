# Changelog

Notable, user-facing changes to the Orchestra skills + CLI. Versions track the
plugin: `package.json`, `.claude-plugin/plugin.json`,
`.claude-plugin/marketplace.json`, `.cursor-plugin/plugin.json`,
`.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`,
`.opencode/adapter.json`, `.hermes/adapter.json`, and `.devin/adapter.json` are
bumped together on any release that changes the skill catalog, CLI surface, or
agent-platform adapter surface, because an installed plugin has no other
staleness signal. After upgrading, reload or enable the plugin in your coding
agent.

The format follows [Keep a Changelog](https://keepachangelog.com/); this project
uses semantic-ish versioning (minor = new skill or new capability, patch = fixes).

## [0.12.0] — 2026-12-28

### Removed

- The command `orchestra`. This package now installs only `understudy`, which does everything `orchestra` did. The name `orchestra` belongs to the Orchestra CLI (`@orchestraai/cli`). After updating, use `understudy <command>` wherever you used `orchestra <command>`, including in scripts and aliases. If you saved an MCP server entry that runs `orchestra benchmarks mcp`, `orchestra train mcp` or `orchestra explore mcp`, change its command to `understudy`. Hooks, shell launchers and Claude Desktop settings written by `understudy claude-setup` and `claude-desktop` call the package file by its full path, so they keep working. To update an existing Claude Code setup created with `claude-setup`, run `understudy claude-setup repair` after updating, then restart Claude. Until you run the repair, `understudy claude-setup status` reports that the Orchestra hook needs attention.
- `understudy evals create`, `understudy evals cohort create` and `understudy evals cohort export`. The hosted cohort service they called has been retired, so they could only fail. Use `understudy evals build` to download a workload day for a local eval. `understudy evals catalog` and `understudy evals publish` are unchanged.

### Changed

- The installer accepts an npm release only if it declares `understudy`, and says once that the command is now `understudy` when the installed release has only that command. It removes an `orchestra` command only when it is a link to this package's executable; any other `orchestra` command, file or link, is kept. Because npm can delete that command while uninstalling an earlier release, the installer copies it first and puts it back afterwards. If the copy or the restore fails, the installer stops without installing anything else, and after a failed restore it says where the copy is. It also stops, changing nothing, when `understudy` in npm's global bin folder is not a link to this package, and asks you to move that file first. A `~/.local/bin/orchestra` link that still starts agent-tools is left in place, and the installer says how to remove it. `understudy --help` also names the change.
- The model catalog and default download URLs now use `https://models.orchestra.ai` (#600).
- Workload commands no longer need a project. `workloads`, `routes`, `captures`, `traces export`, `evals build`, `evals catalog`, `evals publish` and `reporting` call organization routes. A workload name resolves the way the gateway resolves it: first in the organization's default project (including old names kept after a rename), then to the one workload with that name.
- A project is still honored when you name one with `--project` or `--project-id`, or when `.understudy/config.json` pins one. The workload is then looked up inside that project, and reports cover that project.
- Commands that change a workload (`routes set`, `clear`, `rollback` and `promote`, `workloads route` and `workloads update`) act on the workload id. They refuse a bare name that another workload also uses and ask for the id or `--project`.
- `understudy claude-setup` and Claude Desktop setup pick or create a workload in your organization instead of creating a coding project for each person. A setup saves only the workload name when that name reaches the chosen workload. Otherwise it keeps the workload's project and sends it with each request. Saved setups that name a project keep working.
- `understudy claude` and `understudy codex` start without `--project`. When given, `--project` is sent with each request and used for session accounting, and sessions saved with a project are accounted inside that project.
- `understudy captures list` needs `--workload`, or a named or pinned project. `captures get` and `captures export` without `--workload` find the workload that served each request, or read through the named or pinned project.
- `understudy traces export` downloads only calls that have a stored capture. Calls that ran with capture off are listed under `not_captured` in `trace.json` and counted in `calls_not_captured`, and no longer count as failures.
- `understudy reporting cost-breakdown` needs `--workload-id <name-or-id>` unless a project is named or pinned. `reporting usage` and `workload-status` cover the organization unless a project is named or pinned.
- `understudy workloads list --json` adds `org_id`. `project_id` and `project_slug` are null when the list covers the organization.
- `understudy gateway probe` sends `--project` whenever it is given, and the supervision tiebreaker sends the project of its confirmed route.
- `understudy doctor --hosted` checks a project only when one is named or pinned. `understudy login --api-key` no longer requires `--project`, and a sign-in that names no project leaves the repository config alone.
- `understudy traces review-rollout` lists workloads through the organization route. Both sides of a review still have to be in the spec's project.

### Deprecated

- `understudy projects`. Workloads now belong to your organization. The commands still work and print a one-line notice on stderr, except in `--json` mode.

## [0.11.2] — 2026-12-21

### Changed

- The CLI and skills now default to the API host `https://api.orchestra.ai` (#599). `https://api.understudylabs.com` keeps working, and you don't have to change anything: credentials and Claude or Codex sessions saved with it keep using it, and both addresses count as the same gateway, so nobody has to sign in or run setup again.

## [0.11.1] — 2026-12-16

### Fixed

- The command guard closes four more gaps by effect, the same way 0.10.21 did for destructive commands (#591):
  - Tool options that run another program: `rg --hostname-bin` and `rg --pre` (both forms), and the same kind of option in other tools (`ag`/`ack --pager`, `man -P`, `zip -TT`, `rsync -e` other than plain `ssh`, `ssh -o ProxyCommand`, editor command flags, and environment variables such as `GIT_SSH_COMMAND` or `LD_PRELOAD`).
  - Shadowed programs: a trusted reader such as `rg`, `grep` or `git` run from an untrusted path (`/tmp/rg`, `./rg`), or by bare name after `PATH` or another search path is changed on the same line (including empty `PATH` entries). Writing a trusted tool's name into a program directory is refused too. New rule `shell.shadowed-program`.
  - Writes into Git's executable configuration: `.git/config`, `.git/hooks/*`, `.git/info/attributes` and other `.git` control files, by redirection, copy, move, link or `git config` of a key that runs a program (including `core.hooksPath`). `git -C`, `--git-dir` and `GIT_DIR` pointing elsewhere are followed or refused.
  - Raw device reads: `grep --devices=read`/`-D read` and reads of disk devices under `/dev`, checked on the resolved path. New rule `storage.raw-device-read`.
- `git log --output=<file>` and other output options are decided like any other write, in the directory `git -C` moves to.
- Search patterns, `uniq -w`, `awk` comparisons, `sed` bracket expressions, `rsync` dry runs and `git log --grep` are read by role, so everyday commands that look like the refused forms still work.

## [0.11.0] — 2026-12-15

### Added

- Run `orchestra workflows init optimize-workload` to generate a Vercel Workflow and a zero-cost synthetic example in a TypeScript app. The recipe compares models on the same dev rows, runs bounded GEPA prompt optimization if needed, and returns a candidate for review. It leaves holdout and production routes untouched. See the [setup and local restart guide](https://github.com/understudylabs/orchestra-agent-tools/blob/v0.11.0/docs/optimize-workload-workflow.md) for connecting your own adapters (#592).

### Fixed

- GEPA now marks spend as unknown when a parallel branch interrupts an evaluation that already started and has no cost receipt. The workflow stops for reconciliation (#592).

## [0.10.21] — 2026-12-15

### Fixed

- The command guard refuses destructive effects, not only their usual spelling, both directly and through every wrapper it unwraps (`find -exec`, `xargs`, `parallel`, `sh -c`, `sudo`, `env`, `ssh`, and unknown wrappers such as `docker exec` or `npx` whose arguments name a known program) (#589):
  - Recursive or bulk deletion: any recursive `rm` (with or without `-f`), `rimraf`, and `rm`/`unlink`/`rmdir` run once per file by `find -exec`, `xargs` or `parallel`. Rule `filesystem.rm-recursive-force`.
  - Zeroing or shredding files: shrinking `truncate`, `shred`/`wipe`/`srm`, `dd of=` a file, `fallocate --punch-hole`, copying `/dev/null` over a file, `: > file`, `tee` with no input, and `sed -i d`. New rule `filesystem.destroy-data`.
  - Git operations that rewrite or delete history: `filter-repo`, `reflog expire`, `gc --prune=now` and `update-ref -d` (new rule `git.rewrite-history`). Also refused: `push --mirror`/`--delete`/`:branch`, and `checkout .` and `switch -f`.
  - Cloud, cluster and hosting CLIs (aws, gsutil, gcloud, az, kubectl, helm, terraform, pulumi, wrangler, gh, vercel, fly, heroku and more) whose command words include a destructive verb such as `delete`, `destroy`, `terminate`, `remove`, `rm`, `rb`, `purge`, `prune` or `uninstall`. Deleting syncs and HTTP `DELETE` requests to remote hosts are refused too. New rule `cloud.delete-resource`, plus `infrastructure.destroy`.
  - Database clients, inline code, and text piped into a database client that runs `DROP`, `TRUNCATE`, `FLUSHALL`, or `DELETE`/`UPDATE` without a real `WHERE` clause.
- Behaviour changes for agents: `rm -r dir`, `find … -exec rm {} +`, `dd … of=file`, `: > file`, any cloud or cluster delete (however small), and `curl -X DELETE` to a remote host are now refused. Deleting one named file (`rm f`), writing files (`echo x > f`), and read-only cloud commands still work.

## [0.10.20] — 2026-12-11

### Fixed

- The command guard refuses commands whose options or arguments are built at run time: variables and parameter expansion (`$a`, `${a:-x}`, `$1`, `$@`), command substitution, arithmetic, process substitution, `eval`/`exec`/`sh -c` of dynamic text, unexpanded brace expansion, globs in options, `xargs`, and pipes or redirects into a shell (rule `shell.unresolved-argument`). Read-only commands such as `echo`, `cat`, `ls`, `cd`, `grep` and `test` can still take variables, as can `export` assignments, positional arguments to a single-quoted `bash -c` script, and a double-quoted `git commit -m "$(...)"`. Other programs now need literal options and arguments: write `mkdir -p build`, not `mkdir -p "$DIR"` (#584).
- The command guard also refuses indirect ways to run a destructive command: a shell or interpreter reading its program from a pipe (`... | base64 -d | sh`), running a file written earlier in the same command line, inline interpreter code that deletes trees, runs programs or decodes code (`python -c "shutil.rmtree(...)"`, `node -e "require('child_process')..."`), `alias`, `hash -p` and copies of system programs under a new name, redirect targets built at run time (`> "$OUT"`), leading globs that can match a file named like an option (`rm *`; write `rm ./*`), `find -delete`, and `rsync --delete` (#586).

### Removed

- The hosted remote-training API (`https://train.understudylabs.com/api/train/v1`) is shut down, so the CLI no longer uses it.
- `orchestra training doctor` is removed, along with the `UNDERSTUDY_TRAIN_API_BASE` override. It checked training plans written by the retired desktop app and the remote run against that API. Use `orchestra training goal-card` and `orchestra training validate-environment-proposal` to check a local plan.
- `orchestra training compile-backend` no longer accepts `--backend fireworks` (the managed remote-training backend). `mlx-local` and `tinker` work as before.

## [0.10.19] — 2026-12-03

### Changed

- Benchmark spend below the `bounded_experiments` trust posture now requires operator approval. Multi-arm or multi-rollout `queue_run` calls, implicit all-task runs, and `update_experiment` changes to approval, status or verdict stay blocked below that posture, in the embedded chat and on the benchmarks MCP server. The `confirm` argument is removed from `queue_run` and `update_experiment`; extra arguments no longer affect the check.
- The block message names the posture change: `orchestra trust set bounded_experiments`.

### Added

- `orchestra trust approve-spend` lets the operator approve one blocked benchmark request from an interactive terminal without raising the posture. The approval is single-use, expires after 15 minutes, and applies only to the exact request shown. `--list` lists pending requests and `--request <id>` picks one. Pending requests and approvals are stored in `~/.understudy/spend-approvals.json` (override with `UNDERSTUDY_SPEND_APPROVALS_FILE`).
- The command guard blocks `trust approve-spend` and writes to the spend approvals file from agent shell commands.

## [0.10.18] — 2026-12-02

### Fixed

- Apply command guard rules to redirect targets and to files written by common copy and write tools (`tee`, `dd`, `cp`, `mv`, `install`, `ln`).
- Treat the `GIT_PAGER`, `PAGER` and `MANPAGER` environment variables like the `core.pager` config option.

## [0.10.17] — 2026-12-01

### Fixed

- Tighten command guard parsing and flag handling.

### Changed

- Update dependencies flagged by npm audit.

## [0.10.16] — 2026-11-06

- Register the Orchestra plugin for Codex Desktop without requiring the Codex CLI. Preserve existing personal marketplace entries and explain the remaining Desktop activation step.

## [0.10.15] — 2026-11-04

- Add an isolated `orchestra codex` gateway launcher with explicit scope/model selection, session resume, and Git attribution, without changing normal Codex settings.

## [0.10.14] — 2026-11-04

- Isolate terminal Claude gateway settings from Claude Desktop account authentication. Setup installs a reversible bash/zsh launcher; repair migrates earlier shared settings with private backups.
- Keep setup verification and post-setup launches on the isolated terminal configuration.

## [0.10.13] — 2026-11-04

- Initialize Claude Desktop’s gateway profile on first setup, removing the manual Developer Mode and configuration-screen prerequisite. Preserve existing profiles and stop if their metadata is missing or invalid.

## [0.10.12] — 2026-11-03

### Fixed

- Finish verified Claude setup with an explicit launch or next-step choice. Open Claude in the current or selected project folder, explain where to type, and show shell commands after exit. Respect `--no-start` and noninteractive use; repeated setup and unverified exits retain actionable next steps.

## [0.10.11] — 2026-11-03

### Added

- Verify Claude setup through the installed integration with a disclosed small billable request, isolated from repository files and tools and labeled as test traffic. Readiness requires a successful response; capture remains explicitly unverified. Recover with retry, sign-in, scope changes, or restoration.

### Changed

- Label the managed Claude custom model option Orchestra Flash. Refresh updates unchanged managed labels and preserves user customization; requests still use the existing versioned model ID.

### Fixed

- Recover denied organization access inside Claude setup: sign in again, reload organizations and continue without rerunning the installer. Saved credentials are no longer presented as verified sign-in.

- Download the npm replacement before removing an installed CLI, preserving it if a just-published tarball is unavailable. Run source fallback dependency installation from its checkout to avoid npm prefix/lockfile resolution errors.

## [0.10.10] — 2026-11-02

### Added

- Repair existing Claude integrations in place, including missing or corrupted generated plugin manifests, while preserving routing, model choices, user edits, and the original uninstall backup. Status separates configuration from unverified inference and capture.
- Add a DeepSeek V4.1 Flash 1017-specific compaction window, preserving explicit user settings and restoring owned settings on removal.
- Reconcile native interactive Claude transcripts with `claude-session reconcile --transcript-format native`, counting completed responses once across content blocks and resumed snapshots. Conflicting usage, incomplete responses, and mixed-session or subagent evidence fail explicitly.
- Inspect gateway-reported limits and features with `orchestra models capabilities [model]`. Missing metadata stays unknown, invalid metadata is identified without hiding the model, and existing harness settings remain unchanged.

### Fixed

- Scope the DeepSeek context hint to its model selection rather than setting a global window for every unknown model. Refresh migrates unchanged Orchestra-owned settings and preserves explicit user context overrides.
- Keep unknown capture state separate from explicitly disabled capture in session accounting reports.

## [0.10.5] — 2026-11-02

### Fixed

- Keep bearer-token authentication throughout native Claude gateway initialization, fixing the first-prompt “Not logged in” error without requiring an Anthropic login.
- Existing installations must run `orchestra claude-setup`, choose **Remove current setup and configure again**, and restart Claude after upgrading. Updating the CLI alone does not replace the installed session hook.

## [0.10.4] — 2026-11-02

### Fixed

- Complete Claude's first-run profile state during Orchestra gateway setup so reconfiguration opens Claude without account onboarding or approval of the inert startup credential. Workspace trust and tool permissions remain unchanged. Removal restores the previous onboarding flag and preserves other profile fields.

## [0.10.3] — 2026-11-02

### Added

- Add DeepSeek V4.1 Flash 1017 to Claude Code's model picker during gateway setup without changing the default model or built-in choices. Existing custom entries are preserved.
- Existing setups can add the picker entry from the setup menu or with `orchestra claude-setup models`, without removing their integration. Removal restores Orchestra-owned picker settings and preserves subsequent user edits.

## [0.10.2] — 2026-11-02

### Fixed

- Accept Claude Code 2.1.309 for persistent gateway setup instead of requiring 2.1.312. The native mod’s launch/resume and session-header flow was verified with the real 2.1.309 binary against a local synthetic gateway, so compatible Homebrew stable users do not need to switch release channels.

## [0.10.1] — 2026-11-02

### Fixed

- Recover from outdated Claude Code with installation-aware updates, version rechecks, and a skip option. Homebrew casks use their matching upgrade command.
- Use the selected organization's saved credential, show organization names when available, and offer recovery for authorization failures without stack traces.
- Detect existing Claude setup before onboarding and offer keep, remove, or confirmed reconfiguration.
- Preserve Claude's native model picker instead of mapping every model family to one model. Existing 0.10.0 setups should remove and reconfigure to clear old model overrides.

### Changed

- Recommend a personal coding project and a dedicated `claude-code` workload, with explicit resource creation and capture consent.
- Recommend production labeling for everyday coding and persistent setup for future sessions, with a visible removal path.

## [0.10.0] — 2026-11-02

### Added

- Opt in to persistent Claude Code gateway setup from `orchestra init` or `orchestra claude-setup`; normal `claude` launches and resumes retain session attribution through a native mod.
- Inspect setup and session reports from the optional `orchestra start` menu. Remove the default with `orchestra claude-setup remove`, restoring prior settings while preserving subsequent user edits.
- Account for sessions outside GitHub repositories without inventing repository or commit attribution. Persistent setup requires Claude Code 2.1.312 or later and uses saved organization credentials without copying keys into Claude settings.

## [0.9.0] — 2026-11-02

### Added

- Launch and resume Claude Code through Orchestra with persistent repository, branch, session, and W3C trace attribution.
- Account for session requests through existing customer trace and billing APIs without exported transcripts. Failed calls, missing prices, capture gaps, and unknown attribution remain explicit.
- Link sessions to GitHub pull requests and refresh merge evidence automatically; optionally verify captured request and response payloads in private local files.

### Fixed

- Run protected private-term scans before npm publication, matching the existing maintainer release requirements.
- Handle large bundled-package manifests and validate public dependencies against their lockfile identities without applying first-party content rules to upstream examples.

## [0.8.2] — 2026-10-28

### Added

- **The installer checks prerequisites before it changes anything.** It needs
  macOS or Linux and Node 22.19 or newer with npm; anything missing is listed
  in one "Before you install" block with the fix for this machine (Homebrew,
  nvm, fnm, Volta, or nodejs.org), and the installer stops with nothing
  installed. A person at a terminal with Homebrew is offered `brew install node`
  (or `brew upgrade node`); `--yes` and scripts never install Node.
- **`orchestra doctor` lists prerequisites:** Node (version and minimum), npm,
  git, the coding agents it can find, local-model support and uv, and a
  clipboard tool. They are informational and do not fail the doctor.

### Fixed

- **On a Node older than 22.19 the CLI says so instead of crashing.** npm only
  warns about the engines field, so an old Node still got the CLI installed and
  every command then failed with a stack trace (`node:sqlite` needs Node 22.5).
  The CLI now checks the version first and names the update command.
- The installer said "Install Node.js 20+"; Orchestra needs Node 22.19.
- After the Codex link opens, the steps say what to do if the chat opens
  without the prompt: paste it from the box (it is on the clipboard too).

## [0.8.1] — 2026-10-28

### Changed

- **Starting in ChatGPT · Codex opens a new Codex chat in your project with the
  prompt filled in.** `orchestra start` uses the `codex://new` link the ChatGPT
  app supports, so you only press Enter; if the link can't open, it falls back
  to opening the app with paste steps.
- **The prompt sits in a box.** For desktop apps and "Another app", the prompt
  is shown in a bordered block under the clipboard note, so it stands apart
  from the steps and is easy to copy by hand.

### Fixed

- The installer no longer stops with "too many arguments" when npm still serves
  a CLI without `orchestra init`. It now checks that the CLI lists an `init`
  command before handing off, and falls back to its own steps otherwise.
- Starting Claude Code from the installer no longer crashes with
  `EINVAL: invalid argument, kqueue` on macOS. The installer now hands
  `orchestra init`, `orchestra login`, Claude Code and Codex the terminal's real
  device instead of the `/dev/tty` alias, which Bun programs cannot watch.

## [0.8.0] — 2026-10-28

### Added

- **`orchestra init` and `orchestra start`.** For a person at a terminal the
  installer now installs the CLI and hands over to `orchestra init`: an
  arrow-key menu, a checklist that ticks off the CLI, the sign-in and the
  plugin in place, problems collected into one "Needs attention" list, and a
  "Where do you want to start?" picker. Claude Code (and the Codex CLI) open
  in your project with the onboarding prompt as the first message; for the
  Claude desktop app, ChatGPT (where the Codex app now lives) and Cursor the
  prompt is copied and the app is opened. Started from your home folder, it
  asks for the project first. `orchestra start` shows that picker any time.
  Scripts, CI, `--yes` and partial runs keep the installer's own steps.

### Changed

- **Shorter installer output.** In an interactive terminal the installer now
  prints one line per step and keeps problems for a single "Needs attention"
  block at the end; the detail goes to the install log (`--verbose` shows
  everything, and scripts and CI keep the full output). It ends with one
  "Start onboarding" box: the prompt to paste into any coding agent (copied to
  the clipboard), what each installed agent needs first, and an offer to start
  Claude Code or Codex here with that prompt. Existing
  OpenCode skill folders the installer did not create get one summary warning
  with a move-aside command instead of a line each, and links to folders that
  no longer exist (OpenCode skills, Hermes `~/.understudy/skills`) are
  repointed.

### Deprecated

- **OpenCode and Hermes Agent adapters.** The installer no longer installs
  them by default or with `--agents all`; `--agents opencode` or
  `--agents hermes` still does, with a deprecation notice, and existing
  installs are left alone. `orchestra platforms` reports them as
  `deprecated`. They will be removed in a future release.

### Fixed

- **Installer and npm stand-ins.** The installer only installs an npm release
  that ships the `orchestra` command, so a staged-publish stand-in
  (`0.0.0-stage`) or another pre-release can no longer replace a working
  install; it builds from source instead.
- **Package provenance.** `package.json` names the GitHub repository, which
  npm requires to accept a provenance-signed publish; the package smoke check
  now fails without it.
- **Experimental-SQLite warning.** CLI commands no longer print Node's
  "SQLite is an experimental feature" warning.

## [0.7.0] — 2026-10-27

First release as Orchestra, and the first published to npm as
`@orchestraai/agent-tools`. It covers everything since 0.6.0: the 0.6.x
versions in between shipped without changelog headings.

### Added

- **npm release workflow.** Pushing a `v*` tag that matches `package.json`
  runs the full check and publishes `@orchestraai/agent-tools` with
  provenance (npm trusted publishing, or an `NPM_TOKEN` environment secret).


- **`@orchestraai/agent-tools` package and `orchestra-agent-tools` repo.** The
  package is now `@orchestraai/agent-tools` (was
  `@understudylabs/understudy-agent-tools`, and briefly the unscoped
  `orchestra-agent-tools`) and the repo is
  `understudylabs/orchestra-agent-tools`; old GitHub URLs redirect.
  Rerunning the installer removes earlier global packages and their commands,
  and moves the Claude Code and Codex marketplaces, Cursor link, OpenCode
  skills and Hermes skills link to the new package folder. Paths that aren't an
  Orchestra install are left alone. The Devin adapter now installs with the
  installer instead of `npm install -g` (the package was never on the npm
  registry).
- **`orchestra` plugin.** The coding-agent plugin is now `orchestra`
  (marketplace `orchestra-skills`), so onboarding is `/orchestra:onboard` in
  Claude Code and `/orchestra-onboard` in OpenCode; the Cursor plugin links at
  `~/.cursor/plugins/local/orchestra`. Rerunning the installer removes the old
  `understudy@understudy-skills` plugin and marketplace, the old Cursor link
  and the old OpenCode command when they point at an Orchestra checkout, so
  skills aren't loaded twice. Skill names are unchanged.
- **`~/.orchestra` home directory.** Rerunning the installer moves
  `~/.understudy` to `~/.orchestra` and leaves a `~/.understudy` symlink,
  so Python helpers, skills, older CLIs, and scripts keep working
  unchanged. The move only happens when the installer asks for it
  (`UNDERSTUDY_HOME_MIGRATION=1`); a plain `npm i -g` upgrade keeps using
  `~/.understudy`. It is skipped when another tool already owns
  `~/.orchestra`, when `~/.understudy` is a user-managed symlink, and on
  Windows. If a real `~/.understudy` reappears beside a migrated home, its
  contents are merged across without overwriting anything. Project-level
  `.understudy/` folders are unchanged.
- **`orchestra` command.** The CLI now installs as `orchestra`; `understudy`
  stays installed as an alias and behaves identically. Help, hints, the
  installer, skills, and docs now say `orchestra <command>`. Environment
  variables stay `UNDERSTUDY_*` (`ORCHESTRA_API_KEY` belongs to
  getorchestra.io and is never read or set). Paths (`~/.understudy`,
  `.understudy/`), plugin and skill names, and gateway headers are
  unchanged.


- **`dspy-gepa` multi-predictor task specs.** `--task-spec PATH`
  (`understudy.dspy_gepa_task_spec.v1`) declares several typed predictors over
  shared inputs, the shape of DSPy's GEPA Facility Support Analyzer tutorial,
  without user Python: `label` outputs become `Literal[...]`, `label-set`
  outputs `list[Literal[...]]`, and `text` stays a matched string. Gold values
  are checked against the spec before any provider call (a label set may be a
  label list or the tutorial's `{label: bool}` object; errors name the row
  index, never its content). The metric averages per-predictor scores, returns
  them as `objective_scores`, and routes tutorial-style feedback to the
  predictor GEPA is rewriting. New `--frontier-type
  instance|objective|hybrid|cartesian` (objective modes need a spec);
  `--component-selector` and the frontier are recorded in `search` and the
  config hash, as is the spec's content. Candidates and holdout evaluations
  report instructions and scores per predictor, and `--seed-instructions`
  accepts spec names. The Facility Support spec ships as
  `docs/dspy-gepa-facility-support-task-spec.json`; see
  `docs/dspy-gepa-hill-climbing.md`.
- **`dspy-gepa` streams and can climb.** Runs now stream
  `dspy-gepa/events.jsonl`, a live `run-state.json` (`status: running` plus the
  current `phase`), and `best-so-far.json` instead of writing everything at the
  end; `--progress` prints live lines and `touch dspy-gepa/STOP` stops a run
  gracefully. Climb controls: `--rounds`/`--min-round-gain` (each round in its
  own resume log), `--seed-instructions`, `--stop-after-stale`,
  `--stop-at-score`, `--max-minutes`, `--proposals-per-iteration`, and
  `--proposer-skill`/`--proposer-note`/`--proposer-max-chars`, all hash-bound
  into the resume config. Spend: `--reflection-max-tokens`, reflection prices,
  repeatable `--model-price`, `--prices-from-gateway auto|off|require` for
  gateway-routed roles, and an observe-only `--no-spend-ledger` for plain
  sample runs. `--evaluate-holdout` scores baseline and optimized once after
  `candidate.json` is frozen and writes `dspy-gepa/holdout-evaluation.json`;
  `--match-mode case-insensitive` fixes a metric trap found in a live run,
  where exact match read 29.4% to 77.9% on a task whose baseline was already
  88.2% once casing was ignored. Holdout results always report both scores.
  Candidates record the evolved instruction text, `instructions_changed`,
  `gepa_stats`, rounds, and search settings. Measured results and the flag
  map are in `docs/dspy-gepa-hill-climbing.md`.
- **Trace-level hosted capture exports.** `understudy traces export <trace-id>`
  calls the customer trace request-ID lookup and hands every returned ID to the
  existing resumable request capture exporter. Explicit `--trace-ids-file`
  batches are supported; the CLI never scans project capture history and has no
  unbounded all-traces mode. Full payloads remain file-only behind
  `--include-payload --yes`, with per-request and per-trace retry manifests.
- **Hosted trace retrieval skill.** The new `export-trace` worker owns requests
  such as "get this trace" when the developer supplies a `trace_id`, then hands
  private local files to `ingest-traces` or the trace viewer. Its intent was
  checked against `use-understudy-gateway` (auth/routing) and `ingest-traces`
  (already-local processing) before adding a new top-level skill.
- **Resumable customer capture batches.** `understudy captures export` now
  accepts `--request-ids-file` for one-request-id-per-line exports using the
  signed-in customer's existing capture access. Batch downloads use bounded
  concurrency, retry transient failures, skip completed files by default, and
  write `failed-request-ids.txt` for a clean retry handoff. Payload export
  remains file-only and requires `--include-payload --yes`. Shared
  authorization failures stop the batch immediately, and failed forced
  refreshes quarantine the previous file so a later resume cannot trust it.
  Summary and payload modes use disjoint filename suffixes. Temporary files are
  randomized and created exclusively before replacement.
- **The benchmark lab comes to the Desktop.** Desktop/runtime 0.3.41 and CLI
  0.6.38 bridge the app to the benchmark/experiment spine: experiment lineage
  cards trace every result back to the run, dataset, and prompt that produced
  it; the drag-drop training flow gains an upload approval gate so nothing
  leaves your machine without an explicit yes; a benchmark linkage pane shows
  which benchmark and split each experiment scored against; and the embedded
  Pi chat gets benchmark tools alongside the new `operate-benchmark-lab`
  skill for driving the whole lab conversationally.
- **A tidier sidebar.** New chat is unnested to the top level, clipped and
  overlapping items are fixed, and leftover UI artifacts are removed.
- **Smart defaults instead of per-call nagging.** The bundled CLI replaces
  repeated per-call approval prompts with a one-time trust posture you set
  once and can revisit.
- **The full benchmark CLI spine.** `benchmarks from-dataset` turns labeled
  datasets into first-class benchmarks; the partner report produces the
  honest benchmark-and-savings deliverable; trivial-agent calibration arms,
  majority-class floors, and the ABC rigor report keep scores honest; and
  GEPA-style prompt evolution runs over prompt-override experiment arms.

- **Sign in as yourself, right from the app.** Desktop/runtime 0.3.40 and CLI
  0.6.37 add browser-based user sign-in (WorkOS AuthKit, PKCE): Account →
  "Sign in with browser" opens your default browser, and the app picks up the
  session with no keys to paste. Signed-in users regain workload-scoped
  capture browsing and get a "signed in as" identity ahead of in-app
  management edits; the existing org API-key flow keeps working unchanged
  for headless and reporting-only use.
- **A calmer, clearer Desktop.** The app now follows the Understudy design
  language across every pane — mint as the single operational accent (the
  legacy orange is retired to vendor identity), cyan for live trace flow,
  violet for search/lineage views, amber for training and data-taking. The
  sidebar consolidates into Capture / Training / Chats / Manage, opens by
  default, shows your organization at bottom-left, and the Workloads view is
  one table with error rate and traffic allocation alongside cost and cache
  reads. Pane scrolling on tall views works again, and abandoned training
  runs no longer linger in the sidebar.

- **See and manage your whole Understudy account from the app.** Desktop/runtime
  0.3.39 and CLI 0.6.36 bring the management control plane into Understudy
  Desktop: without leaving the app you can see your organization and project at
  a glance, read analytics and reporting on usage, cost, and errors, inspect
  each workload's configuration and its live traffic dial, browse captures,
  list your API keys and models, and reach billing, setup, and settings. This
  first release is view-oriented — it surfaces what your account is doing today
  in one place, ahead of in-app editing — and it sits alongside the on-your-own-
  data training work described below, which carries forward unchanged.
- **Train on your own data, end to end.** Desktop/runtime 0.3.38 and CLI
  0.6.35 let you drop a spreadsheet (`.xlsx` workbooks now work, alongside CSV
  and other tables) onto Understudy Desktop and go all the way to a trained
  model: the app reads your file, proposes a training plan in plain language,
  and — only after you approve — runs the training in the cloud. Before
  anything is uploaded or any money is spent, a consent receipts card shows
  exactly what will leave your machine and what it will cost, and you choose
  between training locally or in the cloud. Messy data is handled gracefully:
  empty or ambiguous rows are set aside with a note instead of failing the
  whole import.
- **Dataset focus mode.** While you prepare and launch a training run, the
  training card becomes the whole window — no sidebars or clutter — and the
  window sizes itself to the content.
- **One decision at a time.** Training is now a notebook of quick questions —
  "Does this look like your data?", "Is this the plan you want?" — one card
  at a time with a progress rail below. Your answered cards stay on screen as
  a running record, you can go back and change any answer, and the training
  goal itself is editable, including how accurate the model must be before
  it counts as done. When rows had to be set aside (empty or conflicting
  labels), a review card shows you what and why.
- **Training threads.** Every training run lives in the left-hand sidebar
  like a chat: active runs resume exactly where you left off — even after
  quitting the app — and finished runs reopen as a complete, read-only record
  of every decision you made.
- **Start Moraine from inside the app.** If the local trace explorer is
  down, a Start button in the Explore pane brings it back — no terminal
  needed.
- **Watch your training run, step by step.** A live timeline shows each
  readiness gate as it is checked (with honest results, not spinners), and once
  training starts you get granular status: a loss curve sparkline, a header
  that names the current phase, and a running plain-language narration of what
  is happening. When the run finishes, a training outcome summary connects the
  results back to your evals.
- **`understudy training doctor`.** One CLI command walks the whole
  remote-training chain and reports the first broken link, so "why isn't my
  training working" has a one-step answer.
- **Sturdier app plumbing.** The Desktop's local API server is now supervised:
  it reports why it stopped, restarts itself with capped backoff, and
  health-checks itself, so background features recover without an app restart.
- **Truthful model cards in Chat.** One quiet info action beside the selected
  model now shows its QAT source, MLX conversion, decode contract, scoped
  certification, footprint, routing hints, and current slot state without
  leaving the conversation. The four `-understudy` cards explicitly distinguish
  compression and runtime certification from SFT or RL, and unknown provider or
  local routes stay neutral instead of receiving invented provenance.
- **Truthful native Rust migration baseline.** `understudy runtime conformance
  --backend native` now uses the owner-only authenticated Desktop API to force
  the one-release Rust fallback against a named warm slot. It passes only the
  exact prompt-only case the legacy headless boundary actually supports and
  records richer frozen scenarios as explicit gaps, preventing synthetic
  wrapper events from overstating image, tool, cancellation, compaction,
  restart, or supervision parity.
- **Understudy Desktop agent control plane.** The public CLI now discovers the
  owner-only Desktop capability file and exposes a versioned OpenAPI 3.1
  contract for capabilities, models, downloads, residency, canonical turns,
  exact cancellation/replay, and supervisor feedback. Agent turns can pair a
  small local slot with a distinct local supervisor slot while preserving
  student, supervisor, and teacher events and usage. A frozen synthetic
  grocery-marketplace proof compares small, main, and supervised routes without
  uploads, provider calls, or an LLM judge.
- **Supervisor-decision labeling.** Runtime 0.3.1 gives every supervisor verdict
  a stable marker, including accepted `continue` and `stop` decisions, so human
  feedback can measure missed errors as well as bad nudges and takeovers.

### Changed

- **Lighter installer.** One question up front: (1) Orchestra account + plugin
  for your coding agents, (2) the same plus the local model lab on Apple
  Silicon, or (3) CLI only; `a`/`--advanced` picks agents, and the default is
  every detected agent. You sign in right in the terminal (an emailed one-time
  code), and an existing sign-in is kept instead of being reset
  (`--fresh-login` restores the old reset for demos; `--skip-login` skips).
  The local model lab (`--local-models`) starts the managed MLX runtime install
  and the Orchestra 2B model download in the background; uv is never installed
  without asking. The CLI installs from the npm release
  `@orchestraai/agent-tools`, falling back to the source build when npm has
  none (`--from-source` forces it). Claude Code opens only if you say yes, in
  your own permission mode, with a one-line prompt and no session recording.
- **Onboarding without the download.** The onboarding skill no longer pulls a
  model first. It checks the sign-in, reports the installer's local model lab
  if one is running, interviews once, and moves to your real workload; local
  models are opt-in and Mac-only.


- **Orchestra wording.** Installer messages, CLI help and messages, and skill
  copy now say Orchestra instead of Understudy, and say "specialist model"
  where they meant the trained model. Schema IDs, `UNDERSTUDY_*` env vars,
  skill names, `~/.understudy` paths and "Understudy Desktop" are unchanged;
  onboarding and product questions still recognize the old name. The Devin
  hint now says to run the installer in the environment blueprint instead of
  an `npm install` that never worked.


- **`dspy-gepa` runs on DSPy 3.4.1 and GEPA 0.1.4.** The v2 runtime now pins
  `dspy==3.4.1`, `gepa[dspy]==0.1.4`, and `cloudpickle==3.1.2` with a bounded
  `litellm>=1.83,<2` on Python 3.13, and records all four in its package
  receipt. Spend is metered at DSPy's engine seam (`complete(Request)`), which
  survives DSPy 3.5's removal of `BaseLM.forward()` overrides; zero input and
  zero output usage fails closed as missing usage, a budget or usage failure
  that DSPy wraps is still reported as `budget-blocked` or
  `spend-evidence-error`, and no later call in that run reaches a provider. The
  student `--max-tokens` default rises from 256 to 2048 and reflection gets its
  own `--reflection-max-tokens` (default 2048): a 256-token reflection cap
  truncated GEPA's JSON proposals and silently left the seed prompt unchanged.
  The ledger now settles each completed call's reservation to a conservative
  billable bound; only in-flight and usage-ambiguous calls hold their worst
  case. Holding every call at its full output cap blocked a live run at $5.91
  reserved against $0.23 spent.
- **`check-routing-health` now leads with the new reporting endpoints.**
  The skill's primary path is one org-wide grounding call to
  `/admin/v1/orgs/:org_id/reporting` (usage/cost series across all projects,
  `group_by` project|workload|model, windows to 30d or custom date ranges to
  366d) followed by `workload-status` (per-workload health with declared
  config vs observed route shares, `rerouted_pct`, served-model shares,
  error rate, example request ids). The skill teaches the canonical routing
  vocabulary (`primary` / `understudy` / `fallback` route outcomes;
  `pin`/`steer`/`none` declared config; `anthropic`/`openai`/`managed`
  provider labels), requires grounding every diagnosis in the org-wide
  spend/requests ranking, and calls out declared-vs-observed drift (declared
  split with ~0 observed `understudy` share) as a finding. The rest of the
  `sk_*` self-service surface stays documented as project-scoped
  alternatives: `usage-summary` (computed `cache_read_pct`, per-group error
  rate, multi-dimension grouping) and the captures metadata list (request
  ids/timestamps only — capture content stays behind the dashboard login).
  The legacy `routing-status` / `provider-health` / `status` endpoints stay
  documented as deprecated for older deployments.

### Deprecated

- **`understudy desktop ...` commands.** The command group still works against
  an already-installed app but now prints a one-line deprecation warning to
  stderr and will be removed in a future release. stdout is unchanged.

### Removed

- **Understudy Desktop.** The Tauri app in `apps/homescreen`, its
  `desktop-release` workflow, the `desktop:*` and `runtime:desktop-readiness`
  npm scripts, the release tooling under `scripts/`, and the tests that covered
  only the app are removed. The last release is `desktop-v0.3.44-mvp`; the
  updater pointer no longer advances, so installed apps will not receive
  updates. See `docs/desktop-deprecation.md`.

### Fixed

- **`dspy-gepa` spend settles to what may have been billed.** A completed call
  used to settle to the price of its reported input and output tokens, but
  DSPy's usage counters are provider-verbatim: Gemini and xAI leave reasoning
  out of `output_tokens` and Anthropic leaves cache writes out of
  `input_tokens`. Settling now keeps the larger of output and `total_tokens`
  minus input, adds separately reported reasoning when the total adds nothing,
  and adds reported cache writes (attribute or nested dict usage), capped at
  the reservation and recorded per entry as `settled_upper_bound_usd`; the
  overrun check reads `total_tokens` too. The fail-closed latch and the refusal
  that sets it now happen under the reservation lock, so a concurrent call can
  no longer reserve in between. Gateway prices apply only to roles whose bound
  base URL is the gateway's, not to any bridge route that names itself
  `understudy-gateway`.
- **`dspy-gepa` task specs read values, not methods, and survive parse
  failures.** Spec outputs and inputs are read by key, since attribute access
  on `dspy.Example`/`Prediction` returns methods for names such as `labels` or
  `items`; those member names, `_`-prefixed names, `model_*`, `signature`,
  `instructions`, `fields`, and the arguments `dspy.Predict` consumes
  (`config`, `demos`, `lm`, `prediction`) are refused in the CLI and the
  runtime, which also rechecks the installed DSPy's members. A predictor whose
  answer fails to parse (`Low` for the label `low`) now scores 0 for that
  predictor with format feedback instead of failing the whole row, so every row
  reports all `objective_scores` and objective frontiers no longer favor
  candidates that fail most rows. Spec rows are validated before the gateway
  price lookup. The docs now say `--match-mode` applies to `text` predictors
  only.
- **`dspy-gepa` keeps the holdout unseen and its artifacts honest.** A train or
  dev split naming the holdout (`--dev-split Holdout`), or equal train and dev
  splits, is refused in the CLI and the runtime, which also asserts holdout rows
  are disjoint from train and dev before any provider call. A seed inside
  `.understudy/optimize-workload/` or the `--log-dir` is refused, since the run
  rewrites it and the identical command could never resume; copy it out first.
  `holdout-evaluation.json` is removed when optimizing starts and listed only
  when this run wrote it, and `best-so-far.json` now carries `run_id` and
  `config_sha256` and is removed unless it belongs to the same config. A
  bridge's context-window gate must report `max_tokens` at least the run's
  student or reflection output cap.
- **Honest backend readiness for the same training plan.** Compiling a portable
  plan no longer claims a backend can run a recipe it has no executor for:
  `adapter_implemented` now comes from the local MLX and Tinker executor
  registries, and the blocked reason names the command that would have to grow
  the recipe. Managed (Fireworks) compilation reports the train API request
  bounds it would be rejected for — model profile, output model name, epochs,
  LoRA rank, context length, runtime, and the 5–500 evaluation-example range —
  instead of implying the plan only needs consent and a live check. Tinker
  compilation blocks on an expired bundled price basis, sends its LoRA scope
  explicitly, rejects a run receipt that reports a different scope, and
  discloses in the new `portability_notes` that a `train_unembed` adapter cannot
  be hosted as a Fireworks LoRA addon. See
  [`docs/training-backend-portability.md`](docs/training-backend-portability.md).

- **Desktop window controls are simpler and updates are easier to verify.**
  Desktop/runtime 0.3.18 and CLI 0.6.15 remove the persisted always-on-top
  titlebar pin and its native capability. The macOS application menu and
  menu-bar tray now both expose **Check for Updates…**, with current,
  available, and failed checks reported through the shared operation notice.
  Automatic availability checks still run at launch and every 15 minutes.

- **Desktop chat is direct by default and releases can update in place.**
  Desktop/runtime 0.3.17 and CLI 0.6.14 stop attaching the experimental
  supervisor to ordinary model-picker turns. Explicit evaluation and agent API
  supervision remain available. This release also bootstraps Tauri's signed
  updater: future Desktop releases can download, verify, install, and restart
  through the shared in-app operation notice, with a manual signed-download
  fallback if an update cannot be applied.

- **Desktop installation no longer depends on npm or a machine-local Node.**
  Desktop/runtime 0.3.16 and CLI 0.6.13 ship one version-coupled cohort: a
  pinned Node 22.23.0 runtime, bundled CLI, Pi conversation sidecar, public
  package resources, and the two external runtime modules needed for HTTP and
  image handling. In-app repair verifies that signed local cohort instead of
  downloading an installer, and release checks verify its versions, hashes,
  dependencies, and Node license before publication.

- **Completed supervisor nudges replace the student answer cleanly.**
  Desktop/runtime 0.3.15 and CLI 0.6.12 preserve the original nudge verdict,
  interruption reason, and teacher continuation while replacing a completed
  structured answer instead of appending a second payload. Streaming nudges
  can still resume the student in place.

- **Desktop API conversations now count toward the exact-release migration
  cohort.** Desktop/runtime 0.3.14 and CLI 0.6.11 record versioned API turns in
  the same local route ledger as GUI turns, including caller-owned run and
  session identity, provider usage, tool rounds, supervision, compaction,
  latency, memory, and terminal status. Canonical traces can no longer succeed
  while the release monitor incorrectly remains at zero observed turns.

- **Every canonical-runtime build has an unambiguous CLI distribution
  identity.** Desktop/runtime 0.3.13 requires CLI 0.6.10. Reusing 0.6.9 after
  its runtime advanced from 0.3.12 to 0.3.13 would have let an installed older
  sidecar look current, so the release gate now audits the entire first-parent
  runtime transition rather than only the last public Desktop tag. A newly
  installed app cannot repair itself back to the older 0.6.8 command surface
  that lacks proof-scoped correction handoff, the GEPA spend fuse, and the
  portable fail-closed grocery proof.

- **CLI installs expose one honest staleness signal for the current command
  surface.** CLI and adapter manifests advance to 0.6.9 after the
  proof-scoped correction handoff, GEPA spend fuse, and portable fail-closed
  grocery proof landed. Desktop's required CLI floor advances with them, so an
  older 0.6.8 checkout can no longer look current while missing those commands.

- **macOS memory headroom stays conservative without collapsing to zero under
  compression.** Desktop 0.3.12 updates the pinned system-memory reader to the
  current Apple XNU available-memory calculation. Model warming still keeps
  the runtime multiplier, 16 GB dynamic reserve, heavy-model exclusivity, and
  GPU teardown delay, but active compressed-memory workloads no longer turn a
  nonzero safe margin into a misleading `0.0 GB`. CLI and adapter manifests
  advance to 0.6.8 with runtime/Desktop 0.3.12.

- **Healthy runtimes reconnect instead of asking for repair.** Desktop 0.3.11
  quietly rebinds the CLI-owned conversation runtime to the current
  authenticated Desktop tool session at launch. A healthy process with a
  stale tool credential is described as reconnecting, the UI clears the
  transient state after readiness, and genuine repair failures remain
  actionable. CLI and adapter manifests advance to 0.6.7 with runtime/Desktop
  0.3.11.

- **Desktop and its canonical sidecar now release as one compatibility unit.**
  CLI and adapter manifests advance to 0.6.6 with runtime/Desktop 0.3.10, and
  Desktop requires that CLI release. The release gate now rejects a runtime
  version bump unless the distributed CLI also advances and the Desktop CLI
  floor matches it, preventing a signed app from repairing back to an older
  sidecar.

- **Desktop repair now installs the ConversationRuntime version the app
  requires.** CLI and adapter manifests advance to 0.6.5 with runtime 0.3.8,
  and Desktop 0.3.8 requires that CLI release. The health check can no longer
  accept a stale 0.6.4 checkout and repeatedly repair back to runtime 0.3.7.

- **Dropped Workload Card review no longer asks a local model to open an
  inaccessible filesystem path.** Desktop now passes only the bounded,
  metadata-only summary into chat, treats its fields as untrusted data, and
  frames a frozen behavior benchmark instead of a file-count check. Structured
  eval rows plus a prompt produce a 10-example incumbent-versus-candidate plan
  while source payloads remain unread until the user explicitly continues.
- **Runtime conformance can no longer pass with ambiguous token attribution.**
  Runtime 0.3.5 requires every usage event to name its exact model, records the
  supervisor model on every verdict, and makes the frozen takeover gate prove
  separate student, supervisor, and teacher usage whose model identities match
  the emitted deltas and teacher continuation. Reference traces must also carry
  the exact frozen user message and image identity instead of merely containing
  similarly named event types. The suite id and fixture hashes changed so older
  evidence fails closed instead of satisfying the release deletion gate.

- **Desktop restart no longer strands tool calls on a stale sidecar token.**
  Idempotent runtime start now compares an injected Desktop tool credential
  with the owner-only stored credential using a timing-safe comparison. If the
  Desktop token rotated while the sidecar stayed healthy, the CLI replaces the
  sidecar before the next turn instead of allowing post-restart tool execution
  to fail with 401.
- **The curl installer can no longer finish looking successful with zero
  coding-agent adapters installed.** `install.sh` now logs the raw agent-menu
  answer and the resolved `--agents` selection to the install log ("Agent
  adapter selection: …"), records installed / skipped / failed per adapter,
  and prints an adapter summary after step 2. The final "Where this goes next"
  section only shows per-agent next steps (e.g. `/reload-plugins` +
  `/understudy:onboard`) for adapters that actually installed. When adapters
  were requested (anything other than `--agents none`) but none installed, or
  an explicitly requested adapter failed on a missing CLI/manifest, the
  installer prints a loud warning with per-platform manual install commands
  and exits with the new status code 3 instead of a clean 0. Adapters the
  user disabled themselves (e.g. `--agents claude-code --no-claude`) count as
  intentional CLI-only installs, not failures, and still exit 0. An
  incomplete adapter step is no longer marked resumable-complete, so
  `--resume` retries adapter installation instead of skipping past it.
- **`understudy setup` crash.** The legacy Claude-compatible skill-copy path
  crashed with `ENOENT ... skills/onboard/frontmatter.md` on every run:
  `frontmatter.md` was folded into `skills/onboard/SKILL.md` in the
  plugin-first onboarding change (0.2.0) without updating `setup.ts`, so every
  release 0.2.0–0.6.0 shipped the command broken. `setup` now installs
  `SKILL.md` directly, rewriting the frontmatter `name` to match the installed
  `understudy-onboard` directory and the `description` to carry both trigger
  surfaces the loose copy serves (first-run onboarding *and* the historical
  "convert to Understudy" / "add GEPA" conversion phrases), appending a short
  routing section that points conversion requests at `setup-code.md`, and
  copying the per-stack recipes and reference docs alongside it, mirroring
  `skills/onboard/` so relative links keep working. README now presents the
  Claude Code plugin install as the primary path with `understudy setup` as
  the legacy loose-copy fallback.

## [0.6.0] — 2026-06-22

### Added

- **Hermes Agent adapter support.** Added a `.hermes/adapter.json` sentinel,
  registry entry, installer autodetection, and `--agents hermes`. The installer
  registers the shared `skills/` tree in `skills.external_dirs`
  (`~/.hermes/config.yaml`) through a durable `~/.understudy/skills` symlink, so
  Hermes discovers the same `SKILL.md` files natively — no copies, no Python
  plugin. Config edits are idempotent and back up `config.yaml`; activation is
  `/reload-skills` (no restart needed).
- **OpenCode adapter support.** Added native OpenCode skill discovery through
  `.opencode/skills`, a `/understudy-onboard` command, installer autodetection,
  and `--agents opencode`.

### Changed

- **Unified agent-adapter setup.** Added `install-agent-adapter` as the canonical
  install/update/verify/uninstall skill for Claude Code, Cursor, Codex, OpenCode,
  and Hermes Agent. The older platform-specific install skills now route to it as
  compatibility shims.
- `understudy doctor` now includes OpenCode and Hermes adapter version drift
  checks, the installer can launch OpenCode when it is the selected launchable
  adapter, and Cursor adapter install now preserves unexpected existing plugin
  paths.
- Clarified that OpenCode support is a native skills/commands adapter, not a
  JS/TS OpenCode plugin, and documented the symlink/restart behavior.
- OpenCode installs now end with a manual TUI handoff instead of auto-launching
  `opencode` from the curl-piped installer, avoiding Bun/OpenCode TTY failures.

## [0.5.0] — 2026-06-19

### Added

- **`ladder` remote model picker.** The ladder now builds remote lanes from the
  Understudy gateway catalog when org context is available, falls back to the
  public remote model list, and supports explicit existing model ids via
  `UNDERSTUDY_LADDER_REMOTE_MODELS` (for example `glm-5.2`). The viewer consumes
  `/models` as the source of truth instead of hard-coding only `glm-5.1`.

### Changed

- `understudy run` now injects the non-secret `UNDERSTUDY_ORG_ID` when known so
  local tools can discover org-scoped hosted metadata without reading
  credentials from disk.

## [0.4.0] — 2026-06-19

### Added

- **Multi-agent plugin adapters.** Added a shared adapter registry and
  `understudy platforms` so Claude Code, Cursor, and Codex can expose the same
  `skills/` tree without platform-specific forks.
- **Cursor plugin support.** Added `.cursor-plugin/plugin.json`, an
  `install-cursor-plugin` skill, installer autodetect/linking into
  `~/.cursor/plugins/local/understudy`, and README/docs activation guidance.
- **Codex plugin support.** Added `.codex-plugin/plugin.json`, a local Codex
  marketplace at `.agents/plugins/marketplace.json`, an `install-codex-plugin`
  skill, installer marketplace registration, and `/plugins` activation
  guidance.

### Changed

- `install.sh` now supports `--agents auto|all|claude-code|cursor|codex|none`
  and `UNDERSTUDY_AGENT_PLATFORMS` so the curl installer can autodetect or
  explicitly target multiple coding-agent harnesses.
- `understudy doctor` now checks version consistency across Claude Code,
  Cursor, and Codex plugin metadata.

### Fixed

- **`ladder` scoring integrity.** Wired the `no_extra_writes` anti-shotgun check
  into all three hard tasks (it existed but was used by none), so a model that
  does the right work but also shotguns — extra emails, or touching the
  `sla_route` P2 decoy ticket `T-556` — now loses `strict`. The numeric
  `body_contains` match is digit-bounded (`3808` is no longer satisfied by
  `38080`), and a task with only negative assertions is rejected at load. Verified:
  the gold trajectory and the frontier (`glm-5.1`) still score `strict=1.0`; a
  shotgun trajectory now fails.

## [0.3.0] — 2026-06-16

### Added

- **`ladder` skill** — a local web UI for an immediate local-vs-frontier model
  comparison (the onboarding "climb"): a local mlx model and a frontier gateway
  model run the same task with live thinking + tool-call traces, scored against a
  synthetic world. Skill catalog goes from 21 to 22. (Existing installs need this
  release to pick it up — see the note at the top.)
- **`ingest-traces`** gained a LOTUS semantic-triage reference and orchestrator
  routing for developers who already have production traces.

### Changed

- **`recursive-language-model`** now measures the decomposition *process*, not
  just the outcome.
- Folded June-2026 local-model + gateway benchmark learnings into the
  `run-local-model-lab`, `manage-local-models`, and gateway-touching skills.
- **Gateway inference always streams** across the skills, recipes, and CLI (the
  edge cuts long non-streaming calls), so frontier and routed runs are reliable.
- Installer glow-up with an agent-native two-phase login for a demoable,
  agent-first sign-up; `install.sh` bash 3.2 fix.
- CLI workload admin commands (`list`/`create`/`update`) moved to `/admin/v1`;
  hosted-contract docs linked from the README and gateway-touching skills.

## [0.2.0] — 2026-06-11

### Added

- **Plugin staleness signal** so updates actually reach existing installs:
  `install-plugin` compares the installed version against the repo's
  `plugin.json`, `understudy doctor` fails if the three version files drift, and
  the release checklist requires the joint bump.
- Telemetry disclosure in the CLI (`status` shows a telemetry line; login prints
  the opt-out once) and a global `--json` flag surfaced in every subcommand.

### Changed

- Consolidated the skill catalog from 32 to 21 focused skills.
