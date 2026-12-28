# Security

This repository is public, MIT-licensed local tooling. The default threat model
is accidental disclosure: private artifacts, secrets, traces, prompts, or
customer data leaking into a public repo or a hosted provider call.

## Reporting

For security issues, use the repository's GitHub security reporting flow when
available. If that is unavailable, contact Understudy Labs through the public
contact channel listed on the organization profile.

## Secret Handling

- Do not ask users to paste API keys or tokens into chat.
- Do not print environment variable values.
- Use redacted presence checks only.
- Treat `.env*`, shell history, local credential files, and provider config as
  non-release material.
- Treat the Tauri updater private key as permanent production signing material.
  Keep its durable backup in the production secrets vault and its automation
  copy, if retained, only in the protected GitHub `desktop-release`
  environment; never write it to a checkout or repository variable, and
  publish only its public key.
  Losing or rotating it strands clients that trust the embedded public key.
- If a secret appears in output or a committed file, stop and rotate it before
  continuing.

## Supply Chain

- Keep dependency installs deterministic.
- Do not add automatic dependency update bots without an explicit request.
- Do not vendor compatibility shims or mirrored source unless a future release
  explicitly reintroduces a reviewed vendoring spine with source and license
  metadata.
- Public release checks should inspect built packages for ignored docs, env
  files, private paths, and secret-shaped strings.

## Release Automation

Desktop releases are retired; see [`desktop-deprecation.md`](desktop-deprecation.md).
The protected GitHub `desktop-release` environment and its secrets (Apple
credentials, the base64 PKCS#12 Developer ID identity, and the Tauri updater
private key) remain production material. Maintainers must still never paste
signing material into workflow dispatch inputs, logs, repository variables, or
committed files.

## Local Artifact Safety

`.understudy/` is local runtime output. It can contain workload metadata and may
eventually contain private payloads. Do not commit it unless a specific public
fixture is intentionally synthetic and reviewed.

Supervision correction exports are content-addressed local evidence. The CLI
writes them with owner-only permissions on Unix and refuses to replace an
existing path with different content. They contain raw prompts and outputs, so
they remain private artifacts even when their SHA-256 hashes are safe to share.

Remote supervision advisories use the same private-artifact posture. Consent is
bound to the exact provider/project/workload route; a route change disables the
feature until the user explicitly enables it again. The CLI rejects a response
whose served model does not exactly match the provider contract, persists the
mismatch as error evidence, and never treats that response as a recommendation.

Desktop image attachments live under private app data, outside `.understudy/`.
The app accepts only bounded PNG, JPEG, WebP, and GIF bytes with matching file
signatures. Filenames never select filesystem paths: session directories are
hashed and stored filenames are derived from verified SHA-256 content IDs.

## Agent Tool Execution

The conversation runtime does not enable Pi's built-in Bash tool. It accepts
only tool definitions supplied by the desktop and sends calls to an
authenticated loopback executor. If a future desktop surface supplies a
shell-shaped tool (`bash`, `shell`, `exec_command`, and the other recognized
aliases), the runtime applies a small app-owned command guard:

- a Pi `tool_call` extension blocks the call before execution;
- the Pi and Vercel executor adapters enforce the same policy again before any
  loopback request;
- blocked results include a stable rule ID and a human-readable reason;
- ordinary commands and inert searches or documentation examples remain
  allowed.

The guard covers high-confidence destructive filesystem, disk, process, Git,
database, infrastructure, cloud-delete, and remote-script-pipe patterns. It
classifies commands by their effect rather than one spelling: recursive or bulk
deletion (`rm -r`, `find -delete`, `find -exec rm`, `xargs rm`, `rsync
--delete`), zeroing or shredding files (`truncate`, `shred`, `: > file`,
`cp /dev/null`, `dd of=`, `fallocate --punch-hole`), erasing disks, Git
operations that discard work or rewrite or delete history (force and delete
pushes, `reset --hard`, `clean -f`, `branch -D`, `filter-repo`, `reflog
expire`, `gc --prune=now`), cloud, cluster and hosting CLIs whose command
words include a destructive verb (`delete`, `destroy`, `terminate`, `remove`,
`rm`, `rb`, `purge`, `prune`, `uninstall`, ...), HTTP `DELETE` requests to
remote hosts, and database clients running `DROP`, `TRUNCATE`, `FLUSHALL`, or
a `DELETE`/`UPDATE` without a real `WHERE` clause. These rules apply to the
program itself and to programs run through wrappers, including unknown
wrappers whose arguments name a known program. Deleting one named file in the
workspace stays allowed. The guard also
rejects options, scripts and variables that make a tool start another program
(for example `rg --pre`, `rg --hostname-bin`, `RIPGREP_CONFIG_PATH`,
`git -c core.pager=...`, a `GIT_PAGER`/`PAGER` value that is not a plain pager
such as `cat` or `less`, `sed` `e`, `awk` `system()`, `vim -c`, `rsync -e`,
`ssh -o ProxyCommand`, `LD_PRELOAD`, `GIT_EXEC_PATH`, and Git config or
templates that run a program, set by any route). It trusts a read-only tool
or wrapper (`rg`, `grep`, `cat`, `git`, `env`, ...) only when it is the real
one: run by its bare name or from `/usr/bin`, `/bin`, `/usr/local/bin` or
`/opt/homebrew/bin`, in a line that does not change `PATH` or the library
path. `/tmp/rg`, `./git` and `PATH=/tmp:$PATH rg` are refused. It refuses
reading devices directly (`grep -D read`, `cat /dev/disk0`). It also blocks
writes to credential, SSH, shell startup, Git config, scheduler and system
locations (for example `~/.ssh/**`, `~/.bashrc`, `~/.aws/**`, `/etc/**`,
`/usr/**`), to the files Git runs or reads commands from in any repository
(`.git/config`, `.git/hooks/*`, `.git/info/attributes`, and the same files of
submodules and worktrees), and to a trusted tool's name in a program directory
(`~/.local/bin/rg`). A write is any redirect, the destination of `tee`,
`dd of=`, `cp`, `mv`, `install`, `ln`, `rsync` or `scp`, a file rewritten by
`sed -i` or `perl -i`, a `sed`/`awk` output file, an output option (`curl -o`,
`wget -O`, `sort -o`, `git log --output`), an extraction directory (`tar -C`,
`unzip -d`), or a file a heredoc patch names; it resolves `~`, `$HOME`,
quoting, `..` segments and earlier `cd` commands to do so. Writes in the workspace, `/tmp` and `/dev/null` stay
allowed. Approving benchmark spend stays with the operator: commands that run
`understudy trust approve-spend` or name its approvals file
(`~/.understudy/spend-approvals.json`) are blocked, including inside wrappers
such as `script -c` or `node -e`. It parses common shell syntax
(quoting, redirects, chains, heredocs, substitutions, simple `{a,b}` brace
lists, and wrappers such as `sudo`, `env`, `xargs` and `sh -c`) and checks the
commands it finds. A line it cannot parse is blocked, and so is a program name
that is quoted, escaped or built from an expansion, because the guard cannot
tell which program it names. It is a best-effort
check, not a full shell. A file written in one step can still be run in a
later one: a script by its path, or a bare repository assembled outside a
`.git` directory and then used with `git -C`. Deleting or moving one named file
stays allowed. It does not evaluate variables, aliases or functions
defined earlier, nested brace or sequence expansion, or follow symlinks, and it
is not a sandbox. Before arbitrary shell access becomes a public
feature, add an explicit consent flow bound to the exact command hash, a scoped
working directory, environment filtering, execution timeouts, and output caps.

We evaluated
[`destructive_command_guard`](https://github.com/Dicklesworthstone/destructive_command_guard)
as a possible source, but did not vendor or derive from it. Its
[canonical license](https://github.com/Dicklesworthstone/destructive_command_guard/blob/main/LICENSE)
adds a restricted-party rider that is incompatible with this repository's
normal MIT reuse expectations. The Understudy classifier is independently
implemented and intentionally much smaller.

## Public Claims

Do not claim quality, latency, cost savings, or route superiority unless the
artifact names the evidence level, sample size, split boundary, baseline route,
candidate route, cost basis, latency basis, and caveats.
