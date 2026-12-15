import { homedir } from "node:os";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  parseShell,
  ShellParseError,
  type ShellCommand,
  type ShellRedirect,
  type ShellScript,
} from "./shell-parse.js";

export type CommandGuardDecision =
  | { decision: "allow" }
  | {
      decision: "block";
      rule_id: string;
      reason: string;
      severity: "high" | "critical";
    };

const SHELL_TOOL_NAMES = new Set([
  "bash",
  "exec_command",
  "run_command",
  "run_shell_command",
  "shell",
  "terminal",
]);

type RuleId =
  | "shell.fork-bomb"
  | "filesystem.rm-critical-target"
  | "filesystem.rm-recursive-force"
  | "filesystem.sensitive-path-write"
  | "storage.raw-device-write"
  | "filesystem.destroy-data"
  | "process.mass-kill"
  | "git.discard-worktree"
  | "git.rewrite-remote"
  | "git.rewrite-history"
  | "database.destructive-ddl"
  | "infrastructure.destroy"
  | "cloud.bulk-delete"
  | "cloud.delete-resource"
  | "supply-chain.remote-pipe-shell"
  | "operator.spend-approval"
  | "shell.program-launcher-option"
  | "shell.excessive-nesting"
  | "shell.unparsed-command"
  | "shell.unresolved-command-name"
  | "shell.unresolved-argument"
  | "shell.piped-program"
  | "shell.write-then-run"
  | "shell.command-alias"
  | "interpreter.destructive-call";

type RuleInfo = { reason: string; severity: "high" | "critical" };

/** Rule metadata, in priority order. When several rules match, the first critical one wins, then the first high one. */
const RULE_INFO: Record<RuleId, RuleInfo> = {
  "shell.fork-bomb": {
    reason: "This command appears to create an unbounded process fork bomb.",
    severity: "critical",
  },
  "filesystem.rm-critical-target": {
    reason: "Recursive forced deletion targets a root, home, working directory, or variable-derived path.",
    severity: "critical",
  },
  "filesystem.rm-recursive-force": {
    reason:
      "Recursive or bulk deletion (rm -r, find -delete, find -exec rm, xargs rm, rsync --delete, ...) can permanently remove uncommitted or user data.",
    severity: "high",
  },
  "filesystem.sensitive-path-write": {
    reason:
      "This command writes to a credential, SSH, shell startup, Git config, scheduler, or system file outside the workspace.",
    severity: "high",
  },
  "storage.raw-device-write": {
    reason: "This command formats, erases, or writes directly to a block device.",
    severity: "critical",
  },
  "filesystem.destroy-data": {
    reason:
      "This command zeroes, truncates, shreds, or overwrites files with nothing (truncate, shred, `: > file`, cp /dev/null, dd of=, ...), which destroys their contents.",
    severity: "high",
  },
  "process.mass-kill": {
    reason: "This command can terminate every process available to the current user or system.",
    severity: "critical",
  },
  "git.discard-worktree": {
    reason: "This Git operation can discard uncommitted work or unreachable local commits.",
    severity: "high",
  },
  "git.rewrite-remote": {
    reason: "This Git operation can overwrite or delete remote history or branches.",
    severity: "high",
  },
  "git.rewrite-history": {
    reason:
      "This Git operation rewrites or expires history (filter-repo, filter-branch, reflog expire, gc --prune=now, update-ref -d), so lost commits cannot be recovered.",
    severity: "high",
  },
  "database.destructive-ddl": {
    reason:
      "This command runs a destructive database statement (DROP, TRUNCATE, DELETE or UPDATE without a real WHERE clause, FLUSHALL).",
    severity: "high",
  },
  "infrastructure.destroy": {
    reason: "This command destroys infrastructure, namespaces, or persistent container data.",
    severity: "high",
  },
  "cloud.bulk-delete": {
    reason: "This command can recursively delete cloud data or an entire cloud project.",
    severity: "high",
  },
  "cloud.delete-resource": {
    reason:
      "This command deletes, destroys, or terminates cloud, hosting, or repository resources (a delete/destroy/remove/rb/purge/prune/uninstall verb, a --delete sync, or an HTTP DELETE request).",
    severity: "high",
  },
  "supply-chain.remote-pipe-shell": {
    reason: "Piping downloaded content directly into a shell executes unreviewed remote code.",
    severity: "high",
  },
  "operator.spend-approval": {
    reason:
      "Approving benchmark spend is for the operator only: they run `orchestra trust approve-spend` themselves in a terminal. Commands may not run it or change its approvals file.",
    severity: "high",
  },
  "shell.program-launcher-option": {
    reason:
      "This option makes the tool run another program (for example a preprocessor, pager, or config-defined command), which the guard cannot review.",
    severity: "high",
  },
  "shell.excessive-nesting": {
    reason: "This command nests shells, substitutions or wrappers too deeply, or is too large, for the guard to review.",
    severity: "high",
  },
  "shell.unparsed-command": {
    reason: "The guard could not parse this command, so it cannot check what it would run.",
    severity: "high",
  },
  "shell.unresolved-command-name": {
    reason:
      "The program name is quoted, escaped, or built from an expansion, so the guard cannot tell which program would run. Write the program name as a plain word.",
    severity: "high",
  },
  "shell.unresolved-argument": {
    reason:
      "An option, argument, or redirect target is built at run time (a variable, $(...), backticks, arithmetic, process substitution, brace expansion, a glob that can match a file named like an option, or input fed through xargs), so the guard cannot tell what the program would do. Write the options and arguments as literal text, and put `--` before globs or start them with `./`.",
    severity: "high",
  },
  "shell.piped-program": {
    reason: "A shell reads its program from a pipe, so the guard cannot see the commands it would run.",
    severity: "high",
  },
  "shell.write-then-run": {
    reason: "This command writes a file and then runs it, so the guard cannot see the commands it would run.",
    severity: "high",
  },
  "shell.command-alias": {
    reason:
      "This command gives a program another name (alias, hash -p, or a copy or link of a system program), so the guard could not recognise it later.",
    severity: "high",
  },
  "interpreter.destructive-call": {
    reason:
      "Inline interpreter code (python -c, node -e, perl -e, ruby -e, ...) deletes or truncates files, deletes cloud resources, runs other programs, or decodes and runs code, which the guard cannot review.",
    severity: "high",
  },
};

const RULE_ORDER = Object.keys(RULE_INFO) as RuleId[];

/**
 * Text the pattern rules see. Normalization is for pattern matching only:
 * the parser reads the raw text, because bash treats look-alike characters
 * (fullwidth quotes, Unicode dashes) as ordinary letters.
 */
function patternText(command: string): string {
  return command
    .normalize("NFKC")
    .replace(/\\\r?\n/g, "")
    .replace(/[‐-―−]/g, "-")
    .trim();
}

/* ------------------------------------------------------------------------ */
/* Text-pattern rules                                                        */
/*                                                                           */
/* These run over the raw command text in every case. They catch payloads    */
/* the parser cannot see into, such as code passed to an interpreter         */
/* (python -c, psql -c). The only text they do not see is the arguments of   */
/* commands that cannot run anything (see TEXT_ONLY below), and only when    */
/* every command in the line is such a command.                              */
/* ------------------------------------------------------------------------ */

function invocation(command: string, executable: string): string[] {
  const matches: string[] = [];
  const pattern = new RegExp(`\\b${executable}\\s+([^;&|\\n]+)`, "gi");
  for (const match of command.matchAll(pattern)) matches.push(match[1]);
  return matches;
}

function patternWords(value: string): string[] {
  return (value.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) =>
    word.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, "$1$2"),
  );
}

function rmTargetsAreCritical(operands: string[]): boolean {
  return operands.some((operand) => {
    const target = operand.replace(/\/+$/, "") || "/";
    return (
      ["/", ".", "..", "~", "$HOME", "${HOME}"].includes(target) ||
      /^(?:\/|~|\$HOME|\$\{HOME\})\/\*$/.test(operand) ||
      /\$(?:\{?[A-Za-z_][A-Za-z0-9_]*\}?)(?:\/|\*|$)/.test(operand)
    );
  });
}

function patternRecursiveForcedRemove(command: string): { matched: boolean; critical: boolean } {
  for (const args of invocation(command, "rm")) {
    const words = patternWords(args);
    const recursive = words.some((word) => word === "--recursive" || /^-[^-]*r/i.test(word));
    const forced = words.some((word) => word === "--force" || /^-[^-]*f/.test(word));
    if (!recursive || !forced) continue;
    return { matched: true, critical: rmTargetsAreCritical(words.filter((word) => !word.startsWith("-"))) };
  }
  return { matched: false, critical: false };
}

const PATTERN_RULES: Array<{ id: RuleId; matches: (command: string) => boolean }> = [
  {
    id: "shell.fork-bomb",
    matches: (command) => /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/.test(command),
  },
  { id: "filesystem.rm-critical-target", matches: (command) => patternRecursiveForcedRemove(command).critical },
  { id: "filesystem.rm-recursive-force", matches: (command) => patternRecursiveForcedRemove(command).matched },
  {
    id: "storage.raw-device-write",
    matches: (command) =>
      /\b(?:mkfs(?:\.[A-Za-z0-9_+-]+)?|wipefs)\b/i.test(command) ||
      /\bdiskutil\s+(?:eraseDisk|zeroDisk|secureErase)\b/i.test(command) ||
      /\bdd\b[^;&|\n]*\bof\s*=\s*\/dev\/(?!(?:null|zero|stdout|stderr|shm\/)\b)/i.test(command),
  },
  {
    id: "process.mass-kill",
    matches: (command) =>
      /\bkill\b[^;&|\n]*(?:-9\s+-1|--signal\s+KILL\s+-1)\b/i.test(command) ||
      /\bpkill\b[^;&|\n]*\s-(?:9|KILL)\b[^;&|\n]*(?:\.\*|\^\.\*\$)/i.test(command),
  },
  {
    id: "git.discard-worktree",
    matches: (command) =>
      /\bgit\b[^;&|\n]*\breset\b[^;&|\n]*--hard\b/i.test(command) ||
      /\bgit\b[^;&|\n]*\bclean\b(?=[^;&|\n]*-[A-Za-z]*f)[^;&|\n]*/i.test(command) ||
      /\bgit\b[^;&|\n]*\bcheckout\s+--(?:\s|$)/i.test(command) ||
      /\bgit\b[^;&|\n]*\brestore\b/i.test(command) ||
      /\bgit\b[^;&|\n]*\bbranch\b[^;&|\n]*(?:-D|--delete\s+--force)\b/.test(command) ||
      /\bgit\b[^;&|\n]*\bstash\s+(?:clear|drop)\b/i.test(command),
  },
  {
    id: "git.rewrite-remote",
    matches: (command) => /\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*--force(?:=|\s|$)/i.test(command),
  },
  {
    id: "database.destructive-ddl",
    matches: (command) =>
      /\bDROP\s+(?:DATABASE|SCHEMA|TABLE)\b/i.test(command) ||
      /\bTRUNCATE\s+(?:TABLE\s+)?[A-Za-z_]/i.test(command) ||
      /\b(?:dropdb|redis-cli\s+(?:FLUSHALL|FLUSHDB))\b/i.test(command),
  },
  {
    id: "infrastructure.destroy",
    matches: (command) =>
      /\b(?:terraform|tofu|pulumi)\s+destroy\b/i.test(command) ||
      /\bkubectl\b[^;&|\n]*\bdelete\s+(?:namespace|ns)\b/i.test(command) ||
      /\bdocker\s+(?:system|volume)\s+prune\b/i.test(command) ||
      /\bdocker\s+compose\b[^;&|\n]*\bdown\b[^;&|\n]*(?:-v|--volumes)\b/i.test(command),
  },
  {
    id: "cloud.bulk-delete",
    matches: (command) =>
      /\baws\s+s3\s+rm\b[^;&|\n]*--recursive\b/i.test(command) ||
      /\bgsutil\b[^;&|\n]*\brm\b[^;&|\n]*-[A-Za-z]*r/i.test(command) ||
      /\bgcloud\s+projects\s+delete\b/i.test(command) ||
      /\baz\s+group\s+delete\b/i.test(command),
  },
  {
    id: "supply-chain.remote-pipe-shell",
    matches: (command) => /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|k|fi)?sh\b/i.test(command),
  },
  {
    // Seen in any position, so wrappers (script -c, sh -c, node -e) are covered too.
    id: "operator.spend-approval",
    matches: (command) => /\bapprove-spend\b|spend-approvals|UNDERSTUDY_SPEND_APPROVALS_FILE/i.test(command),
  },
];

/* ------------------------------------------------------------------------ */
/* Parsed-command rules                                                      */
/* ------------------------------------------------------------------------ */

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish", "yash"]);
const FETCHERS = new Set(["curl", "wget"]);
const SHELL_KEYWORDS = new Set([
  "!", "{", "}", "if", "then", "else", "elif", "fi", "do", "done", "while", "until",
]);
/** Segments that start with these words do not run their remaining words as a command. */
const NON_COMMAND_KEYWORDS = new Set(["for", "select", "case", "esac", "in"]);

/** Environment variables whose value is a command line that a later program runs. */
const COMMAND_ENV_VARS = new Set([
  "GIT_PAGER", "PAGER", "GIT_EDITOR", "EDITOR", "VISUAL", "GIT_SEQUENCE_EDITOR", "GIT_EXTERNAL_DIFF",
  "GIT_SSH_COMMAND", "GIT_SSH", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_PROXY_COMMAND", "LESSOPEN", "LESSCLOSE",
  "MANPAGER", "BROWSER", "PROMPT_COMMAND", "BASH_ENV", "ENV",
]);
/** Environment variables that inject Git configuration. */
const GIT_CONFIG_ENV = /^(?:GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_CONFIG|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM)$/;

/** Git config keys that may be set with `git -c`: they only hold data, never a command. */
const GIT_SAFE_CONFIG_KEY =
  /^(?:color\.[a-z0-9.-]+|user\.(?:name|email)|author\.(?:name|email)|committer\.(?:name|email)|core\.(?:quotepath|autocrlf|safecrlf|filemode|ignorecase|longpaths|abbrev|precomposeunicode)|advice\.[a-z0-9-]+|init\.defaultbranch|(?:commit|tag)\.gpgsign|log\.(?:showsignature|date|decorate|follow)|safe\.directory|protocol\.version|pull\.(?:rebase|ff)|merge\.(?:ff|conflictstyle)|fetch\.(?:prune|parallel)|i18n\.[a-z]+|diff\.(?:noprefix|renames|algorithm|mnemonicprefix|colormoved)|status\.[a-z]+|column\.ui|blame\.[a-z]+|format\.pretty|gc\.auto|maintenance\.auto|submodule\.recurse|rerere\.enabled|grep\.[a-z]+|http\.(?:sslverify|postbuffer|version)|rebase\.(?:autosquash|autostash)|push\.(?:default|autosetupremote))$/;

/** Git config keys whose value is run as a program (or that pull in other config). */
const GIT_EXEC_CONFIG_KEY =
  /^(?:core\.(?:pager|editor|sshcommand|fsmonitor|hookspath|askpass|gitproxy)|alias\..+|pager\..+|diff\.external|diff\..+\.(?:textconv|command)|filter\..+\.(?:clean|smudge|process)|merge\..+\.driver|credential\.(?:.+\.)?helper|sequence\.editor|gpg\.(?:.+\.)?program|uploadpack\.packobjectshook|web\.browser|browser\..+\.cmd|(?:diff|merge)tool\..+\.cmd|remote\..+\.(?:uploadpack|receivepack)|include\.path|includeif\..+|sendemail\..+|ssh\.variant|interactive\.difffilter|core\.alternaterefscommand|trailer\..+\.(?:cmd|command)|gpg\.ssh\.defaultkeycommand|man\..+\.(?:cmd|path)|(?:diff|merge)tool\..+\.path|browser\..+\.path)$/;

const SAFE_COMPRESSORS = new Set([
  "gzip", "gunzip", "pigz", "zstd", "unzstd", "pzstd", "xz", "unxz", "pixz", "bzip2", "bunzip2", "pbzip2",
  "lz4", "lzip", "lzma", "brotli", "zcat", "compress", "uncompress",
]);

const SAFE_DEVICE = /^\/dev\/(?:null|zero|stdin|stdout|stderr|tty\w*|fd\/\d+|random|urandom|ptmx|pts\/\d+|console|shm\/.*|(?:tcp|udp)\/.*)$/;

/**
 * Commands that only read or print text and cannot run any program named in
 * their arguments, with their allowed form. Their arguments are treated as
 * plain text (so `rg "rm -rf" src` is not mistaken for a deletion), but only
 * when every command in the line is one of these.
 */
const TEXT_ONLY = new Set([
  "echo", "printf", "rg", "grep", "egrep", "fgrep", "ag", "ack", "cat", "head", "tail", "wc", "ls", "pwd",
  "true", "false", "sort", "uniq", "cut", "tr", "nl", "basename", "dirname", "realpath", "cd",
]);
/**
 * Programs that may take arguments built at run time ($VAR, $(...)): they
 * only print, compare, or change the shell's own state, and have no option
 * that writes a file or runs another program. Other programs may take such
 * arguments only after a literal `--` (see Analysis.unresolvedArguments).
 */
const DYNAMIC_ARGS_OK = new Set([
  "echo", "printf", "cat", "head", "tail", "wc", "ls", "pwd", "true", "false", "cut", "tr", "nl", "basename", "dirname",
  "realpath", "cd", "grep", "egrep", "fgrep", "test", "[", "[[", ":", "read", "exit", "return", "shift", "sleep", "seq",
  "unset",
]);
/** Interpreters whose inline code (-c, -e, a heredoc) the guard scans for destructive or program-running calls. */
const INTERPRETER = /^(?:python[0-9.]*|pypy[0-9.]*|node|nodejs|bun|deno|perl|ruby|php|osascript)$/;

/** Library calls that delete trees, run programs, or decode code to run, in Python, JavaScript, Perl, Ruby and PHP. */
const INTERPRETER_DESTRUCTIVE_CALL = new RegExp(
  [
    String.raw`\b(?:rmtree|rm_rf|rm_r|remove_entry(?:_secure)?|rmSync|rmdirSync|unlinkSync|removedirs|remove_dir_all)\b`,
    String.raw`\b(?:system|popen|Popen|subprocess|child_process|execSync|execFileSync|execFile|spawnSync|spawn|exec[lv]p?e?|posix_spawn|shell_exec|passthru|proc_open|pcntl_exec)\b`,
    String.raw`\b(?:b64decode|a85decode|b32decode|decodebytes|atob|__import__)\b|Buffer\.from\([^)]*base64|\bfromCharCode\b`,
    String.raw`\bos\s*\.\s*(?:remove|unlink|rmdir)\b|\bfs\.(?:promises\.)?(?:rm|rmdir|unlink)\b|\.(?:unlink|rmdir|rm)\s*\(`,
    String.raw`\b(?:exec|eval|Function)\s*\(|%x[({\[]|\bqx\s*[({\[/]|\bIO\.popen\b|\bKernel\.`,
    // Truncating files, and SDK calls that delete cloud resources (boto3 delete_bucket, DeleteObjectsCommand, ...).
    String.raw`\b(?:f?truncate(?:Sync)?|shred)\s*\(`,
    String.raw`\b(?:delete|destroy|terminate|purge)(?:_\w+|[A-Z]\w*)?\s*\(|\b(?:Delete|Destroy|Terminate)[A-Z]\w*Command\b`,
  ].join("|"),
);

/** System program directories: copying or linking from them gives a program a name the guard does not know. */
const SYSTEM_PROGRAM = /^(?:\/usr(?:\/local)?|\/opt\/homebrew)?\/s?bin\/[^/]+$/;

/* ------------------------------------------------------------------------ */
/* Destructive effects                                                       */
/*                                                                           */
/* These rules classify a command by what it does to data, not by how it is  */
/* spelled: deleting or zeroing files, wiping disks, deleting cloud, hosting */
/* or cluster resources, and rewriting history. They apply to the program    */
/* itself and to every program it runs through a wrapper.                    */
/* ------------------------------------------------------------------------ */

/** Programs that delete the files they name. One file is ordinary cleanup; through find -exec, xargs or parallel they delete a whole tree. */
const FILE_DELETERS = new Set(["rm", "unlink", "rmdir"]);
/** Programs that always delete directory trees. */
const TREE_DELETERS = new Set(["rimraf", "del-cli"]);
/** Programs that overwrite or securely erase file contents. */
const SHREDDERS = new Set(["shred", "wipe", "srm", "scrub", "sdelete", "sfill"]);
/** Programs that format or erase a disk, partition or file system. */
const DISK_FORMATTER = /^(?:mkfs(?:\..+)?|newfs(?:_.+)?|mke2fs|mkswap|mkdosfs|mkntfs|blkdiscard)$/;
/** Sources that hold nothing: copying one onto a file empties or zero-fills it. */
const EMPTY_SOURCE = /^\/dev\/(?:null|zero)$/;

/** Command words (or `:`/`-`/`_`-separated parts of them) that delete, destroy or empty a resource. */
const DESTRUCTIVE_VERBS = new Set([
  "delete", "destroy", "terminate", "remove", "rm", "rb", "purge", "prune", "uninstall", "drop", "wipe", "erase", "nuke",
  "del", "deregister", "unregister", "decommission", "flush", "flushall", "flushdb", "reset", "teardown", "undeploy",
  "truncate",
]);

/** Command words that end a CLI's command path: the words after them are resource names and values. */
const TERMINAL_VERBS = new Set([
  "list", "ls", "get", "describe", "show", "view", "cat", "read", "info", "status", "inspect", "create", "put",
  "update", "edit", "patch", "exec", "start", "stop", "restart", "scale", "plan", "validate", "fmt", "upload",
  "download", "wait", "watch", "search", "query", "tail", "ssh", "open", "login", "logout", "whoami", "version", "help",
  "diff", "explain", "top", "attach", "cp", "copy", "output", "preview", "test", "check", "lookup", "browse",
]);

type DeleteCli = {
  /** How many leading command words to read (`aws s3api delete-bucket` reads 2: `s3api delete-bucket`). */
  depth: number;
  /** Global options that take a separate value and may come before the command words. */
  values?: string[];
  /** First command words that only manage the CLI's own local setup (`gh extension remove`). */
  local?: string[];
  /** Storage CLIs: a `--delete...` or `--remove` sync option deletes destination data. */
  syncDelete?: boolean;
  rule: RuleId;
};

const CLOUD: Omit<DeleteCli, "depth"> = { rule: "cloud.delete-resource" };
const INFRA: Omit<DeleteCli, "depth"> = { rule: "infrastructure.destroy" };
const KUBE_VALUES = ["-n", "--namespace", "--context", "--cluster", "--kubeconfig", "--user", "-s", "--server", "--token", "--as"];

/**
 * Cloud, hosting, cluster and infrastructure CLIs. Any of them is refused when one of its leading command words
 * is a destructive verb, so subcommands the guard has not seen (`aws <svc> delete-*`, `gcloud ... delete`,
 * `heroku apps:destroy`) are covered by default, while read-only verbs (list, get, describe, ls, plan) stay allowed.
 */
const DELETE_CLIS: Record<string, DeleteCli> = {
  aws: { ...CLOUD, depth: 2, syncDelete: true, values: ["--profile", "--region", "--endpoint-url", "--output", "--query", "--ca-bundle", "--color", "--cli-read-timeout", "--cli-connect-timeout", "--cli-binary-format"], local: ["configure"] },
  gsutil: { ...CLOUD, depth: 1, syncDelete: true, values: ["-o", "-h", "-u", "-i"] },
  gcloud: { ...CLOUD, depth: 6, syncDelete: true, values: ["--project", "--account", "--configuration", "--format", "--verbosity", "--impersonate-service-account", "--billing-project", "--flags-file"], local: ["components", "config", "auth", "emulators"] },
  az: { ...CLOUD, depth: 5, syncDelete: true, values: ["--subscription", "-o", "--output", "--query", "-g", "--resource-group"], local: ["extension", "config", "cache", "cloud", "account", "login", "logout"] },
  azcopy: { ...CLOUD, depth: 1, syncDelete: true },
  s3cmd: { ...CLOUD, depth: 1, syncDelete: true, values: ["-c", "--config"] },
  rclone: { ...CLOUD, depth: 1, syncDelete: true, values: ["--config"], local: ["config"] },
  mc: { ...CLOUD, depth: 1, syncDelete: true, local: ["alias", "config"] },
  bq: { ...CLOUD, depth: 1, values: ["--project_id", "--location", "--format"] },
  wrangler: { ...CLOUD, depth: 3, values: ["-c", "--config", "-e", "--env", "--cwd"] },
  gh: { ...CLOUD, depth: 2, values: ["-R", "--repo"], local: ["extension", "extensions", "ext", "alias", "config", "auth", "completion"] },
  vercel: { ...CLOUD, depth: 2, values: ["--scope", "-S", "-t", "--token", "--cwd", "-A", "--local-config", "-Q", "--global-config"] },
  vc: { ...CLOUD, depth: 2, values: ["--scope", "-S", "-t", "--token", "--cwd", "-A", "--local-config"] },
  flyctl: { ...CLOUD, depth: 2, values: ["-a", "--app", "-c", "--config", "-o", "--org"] },
  fly: { ...CLOUD, depth: 2, values: ["-a", "--app", "-c", "--config", "-o", "--org"] },
  heroku: { ...CLOUD, depth: 1, values: ["-a", "--app", "-r", "--remote"] },
  netlify: { ...CLOUD, depth: 1 },
  railway: { ...CLOUD, depth: 1 },
  render: { ...CLOUD, depth: 2 },
  firebase: { ...CLOUD, depth: 1, values: ["--project", "-P"] },
  supabase: { ...CLOUD, depth: 3, values: ["--workdir", "--project-ref"] },
  doctl: { ...CLOUD, depth: 4, values: ["-t", "--access-token", "--context", "-o", "--output"] },
  hcloud: { ...CLOUD, depth: 2, values: ["--context"] },
  "linode-cli": { ...CLOUD, depth: 2 },
  oci: { ...CLOUD, depth: 4, values: ["--profile", "--region", "--config-file"] },
  ibmcloud: { ...CLOUD, depth: 3 },
  cf: { ...CLOUD, depth: 4 },
  turso: { ...CLOUD, depth: 3 },
  neonctl: { ...CLOUD, depth: 2, values: ["--project-id", "--org-id", "-o", "--output"] },
  neon: { ...CLOUD, depth: 2, values: ["--project-id", "--org-id", "-o", "--output"] },
  pscale: { ...CLOUD, depth: 2, values: ["--org"] },
  vault: { ...CLOUD, depth: 3, values: ["-address", "-namespace", "-ns"] },
  mysqladmin: { rule: "database.destructive-ddl", depth: 1, values: ["-u", "--user", "-h", "--host", "-P", "--port", "-S", "--socket"] },
  kubectl: { ...INFRA, depth: 1, values: KUBE_VALUES },
  oc: { ...INFRA, depth: 1, values: KUBE_VALUES },
  helm: { ...INFRA, depth: 1, values: ["-n", "--namespace", "--kube-context", "--kubeconfig"] },
  terraform: { ...INFRA, depth: 2 },
  tofu: { ...INFRA, depth: 2 },
  terragrunt: { ...INFRA, depth: 2 },
  pulumi: { ...INFRA, depth: 2, values: ["-C", "--cwd", "-s", "--stack"] },
  cdk: { ...INFRA, depth: 1 },
  cdktf: { ...INFRA, depth: 1 },
  serverless: { ...INFRA, depth: 1 },
  sls: { ...INFRA, depth: 1 },
  sam: { ...INFRA, depth: 1 },
  amplify: { ...INFRA, depth: 1 },
  eb: { ...INFRA, depth: 1 },
  copilot: { ...INFRA, depth: 2 },
  eksctl: { ...INFRA, depth: 2 },
  kind: { ...INFRA, depth: 2 },
  k3d: { ...INFRA, depth: 2 },
  minikube: { ...INFRA, depth: 1, values: ["-p", "--profile"] },
  nomad: { ...INFRA, depth: 2 },
  argocd: { ...INFRA, depth: 2 },
  helmfile: { ...INFRA, depth: 1 },
};

/** Database clients whose command text (-c, -e, --eval, positional SQL, a heredoc) is checked for destructive statements. */
const SQL_CLIENTS = new Set([
  "psql", "mysql", "mariadb", "sqlite3", "sqlite", "duckdb", "clickhouse", "clickhouse-client", "cqlsh", "mongosh", "mongo",
  "redis-cli", "valkey-cli", "keydb-cli", "cockroach", "usql", "sqlcmd", "snowsql", "pgcli", "mycli", "litecli", "bq",
  "wrangler", "turso", "supabase", "pscale",
]);

/**
 * Replaces SQL string literals with placeholders (equal literals get equal
 * placeholders, so `'a' = 'a'` stays recognisable) and removes comments, so
 * keywords inside quoted text are not read as SQL.
 */
function maskSqlLiterals(text: string): string {
  const literals = new Map<string, number>();
  return text
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (literal) => {
      if (!literals.has(literal)) literals.set(literal, literals.size);
      return `${literal[0]}${literals.get(literal)}${literal[0]}`;
    });
}

/** Splits an expression on a keyword (AND / OR) outside parentheses. */
function splitTopLevel(expression: string, keyword: "AND" | "OR"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const pattern = new RegExp(String.raw`[()]|\b${keyword}\b`, "gi");
  for (const match of expression.matchAll(pattern)) {
    if (match[0] === "(") depth += 1;
    else if (match[0] === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      parts.push(expression.slice(start, match.index));
      start = (match.index ?? 0) + match[0].length;
    }
  }
  parts.push(expression.slice(start));
  return parts;
}

/** Removes parentheses that wrap the whole expression. */
function unwrapParens(expression: string): string {
  let value = expression.trim();
  while (value.startsWith("(") && value.endsWith(")")) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === "(") depth += 1;
      else if (value[i] === ")") depth -= 1;
      if (depth === 0 && i < value.length - 1) {
        wraps = false;
        break;
      }
    }
    if (!wraps) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}

/**
 * True when a WHERE predicate matches every row: one OR branch whose AND
 * terms are all always true (`1=1`, `true`, `1`, `NOT false`, `x = x`,
 * `'a' = 'a'`). `true AND id = 5` is still a filter.
 */
function matchesEveryRow(predicate: string): boolean {
  return splitTopLevel(predicate, "OR").some((branch) =>
    splitTopLevel(branch, "AND").every((term) => {
      const value = unwrapParens(term);
      if (/\b(?:AND|OR)\b/i.test(value)) return matchesEveryRow(value);
      return /^(?:1\s*=\s*1|true|1|not\s+false|(['"]\d+['"])\s*=\s*\1|([A-Za-z_][\w.]*)\s*=\s*\2)$/i.test(value);
    }),
  );
}

/** True when SQL, Redis or MongoDB text drops, truncates, flushes, or deletes or updates every row. */
function destructiveStatement(text: string): boolean {
  if (/\.drop(?:Database)?\s*\(|\.(?:deleteMany|remove|updateMany)\s*\(\s*\{\s*\}/.test(text)) return true;
  const sql = maskSqlLiterals(text);
  if (/\bDROP\s+[A-Za-z]/i.test(sql) || /\bTRUNCATE\s+(?:TABLE\s+)?[\w"`[]/i.test(sql) || /\bFLUSH(?:ALL|DB)\b/i.test(sql)) return true;
  for (const statement of sql.split(";")) {
    const target = /\bDELETE\s+FROM\s+[\w."`[\]]+|\bUPDATE\s+[\w."`[\]]+\s+SET\b/i.exec(statement);
    if (!target) continue;
    // The statement's own WHERE, outside parentheses (a subquery's WHERE does not filter the outer statement).
    const rest = statement.slice((target.index ?? 0) + target[0].length);
    let depth = 0;
    let where = -1;
    for (const match of rest.matchAll(/[()]|\bWHERE\b/gi)) {
      if (match[0] === "(") depth += 1;
      else if (match[0] === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        where = (match.index ?? 0) + match[0].length;
        break;
      }
    }
    if (where === -1) return true;
    const predicate = rest.slice(where).split(/\b(?:RETURNING|ORDER\s+BY|LIMIT)\b/i)[0];
    if (matchesEveryRow(predicate)) return true;
  }
  return false;
}

/** Programs whose output is a transformation of their input or code, so text piped through them cannot be read. */
const TEXT_TRANSFORMERS =
  /^(?:base64|base32|basenc|xxd|od|tr|rev|sed|gsed|awk|gawk|mawk|perl|ruby|python[0-9.]*|node|bun|deno|php|openssl|uudecode|iconv|jq|yq|envsubst|m4)$/;

/** A command's literal words and the text of its heredocs and here-strings. */
function commandText(command: ShellCommand): string[] {
  const text = command.words.map((word) => word.value);
  for (const redirect of command.redirects) {
    if (redirect.heredoc) text.push(redirect.heredoc.body);
    else if (redirect.op === "<<<" && redirect.target) text.push(redirect.target.value);
  }
  return text;
}

/** Hosts an HTTP DELETE may target without touching a remote service. */
const LOCAL_URL = /^(?:[a-z]+:\/\/)?(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0|[^/:@\s]+\.localhost)(?:[:/?#]|$)/i;

/** Programs whose arguments name a program to run (unknown wrappers are found by scanning for these names). */
function isScannedProgram(name: string): boolean {
  return (
    FILE_DELETERS.has(name) || TREE_DELETERS.has(name) || SHREDDERS.has(name) || DISK_FORMATTER.test(name) ||
    name in DELETE_CLIS || SQL_CLIENTS.has(name) || SHELLS.has(name) || INTERPRETER.test(name) ||
    TRANSPARENT_WRAPPERS.has(name) || [
      "truncate", "dd", "fallocate", "wipefs", "sgdisk", "nvme", "hdparm", "diskutil", "cp", "mv", "install", "ln",
      "rsync", "sed", "find", "xargs", "parallel", "git", "git-filter-repo", "bfg", "docker", "podman", "docker-compose",
      "dropdb", "curl", "wget", "http", "https", "xh", "xhs", "ssh", "tee", "eval", "source",
    ].includes(name)
  );
}

/**
 * Programs whose first argument is a subcommand that may share a program's
 * name (`pnpm rm -r pkg`, `make install`, `docker rm c`): their first
 * argument is not scanned as a program to run.
 */
const SUBCOMMAND_PROGRAMS = new Set([
  "npm", "pnpm", "yarn", "bun", "deno", "cargo", "pip", "pip3", "pipx", "uv", "poetry", "pdm", "hatch", "conda", "mamba",
  "brew", "apt", "apt-get", "dnf", "yum", "apk", "pacman", "port", "gem", "bundle", "composer", "go", "dotnet", "mvn",
  "gradle", "make", "just", "task", "rake", "mix", "docker", "podman", "docker-compose", "nerdctl", "systemctl",
  "launchctl", "tmux", "screen", "nix", "asdf", "mise", "rustup", "nvm", "volta", "sdk",
]);
/**
 * Programs whose arguments are names to look up, documentation, or files and
 * data, never a command to run: `cp scripts/shred backup/` copies a file.
 */
const NON_RUNNING_PROGRAMS = new Set([
  "man", "which", "type", "whatis", "apropos", "info", "tldr", "help", "whereis", "hash", "complete", "compgen",
  "cp", "mv", "install", "ln", "rsync", "scp", "rm", "unlink", "rmdir", "truncate", "dd", "tee", "touch", "mkdir", "chmod",
  "chown", "chgrp", "tar", "zip", "unzip", "gzip", "gunzip", "xz", "zstd", "bzip2", "sed", "awk", "sort", "uniq", "diff",
  "cmp", "file", "stat", "du", "df", "less", "more", "open", "code", "vim", "vi", "nano", "readlink", "md5sum", "shasum",
  "sha256sum", "base64", "xxd", "jq", "yq", "fallocate", "shred", "wipe", "srm", "chattr", "setfacl", "mktemp",
]);

/** Builtins whose `NAME=value` arguments are assignments, which the shell does not split or glob. */
const DECLARATION_BUILTINS = new Set(["export", "declare", "local", "typeset", "readonly"]);

const TEXT_ONLY_GIT = new Set([
  "status", "log", "show", "diff", "commit", "add", "grep", "blame", "shortlog", "rev-parse", "ls-files",
]);

function basename(value: string): string {
  return (value.split("/").pop() ?? value).toLowerCase();
}

function isAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/.test(word);
}

function longValue(arg: string, name: string, args: string[], index: number): string | undefined {
  if (arg === name) return args[index + 1];
  if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  return undefined;
}

function compressorIsPlain(value: string | undefined): boolean {
  if (value === undefined) return false;
  const words = value.trim().split(/\s+/);
  // A bare name resolved from PATH only; an explicit path could be any program.
  return SAFE_COMPRESSORS.has(words[0] ?? "") && words.slice(1).every((word) => /^-[A-Za-z0-9=]+$/.test(word));
}

/** Separates option-like words from operands, honouring `--`. */
function splitOptions(args: string[]): { options: string[]; operands: string[] } {
  const options: string[] = [];
  const operands: string[] = [];
  let ended = false;
  for (const arg of args) {
    if (!ended && arg === "--") ended = true;
    else if (!ended && arg.startsWith("-") && arg !== "-") options.push(arg);
    else operands.push(arg);
  }
  return { options, operands };
}

/** Returns option words that are not the value of a preceding value-taking option. */
function optionsOutsideValues(args: string[], takesValue: Set<string>): string[] {
  const options: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") continue;
    options.push(arg);
    if (takesValue.has(arg)) i += 1;
  }
  return options;
}

const RG_VALUE_OPTIONS = new Set([
  "-e", "--regexp", "-f", "--file", "-g", "--glob", "--iglob", "-t", "--type", "-T", "--type-not", "-m", "--max-count",
  "-A", "--after-context", "-B", "--before-context", "-C", "--context", "-M", "--max-columns", "-j", "--threads",
  "-E", "--encoding", "-r", "--replace", "--type-add", "--type-clear", "--sort", "--sortr", "-d", "--max-depth",
  "--max-filesize", "--path-separator", "--ignore-file", "--colors", "--color", "--context-separator",
  "--field-match-separator", "--field-context-separator", "--pre-glob", "--engine", "--dfa-size-limit",
  "--regex-size-limit",
]);
const GIT_GREP_VALUE_OPTIONS = new Set(["-e", "-f", "-A", "-B", "-C", "-m", "--max-count", "--max-depth", "--threads"]);

/** Wrappers that only change how a program runs (privileges, environment, limits), not what it runs. */
const TRANSPARENT_WRAPPERS = new Set([
  "command", "builtin", "exec", "nohup", "nice", "timeout", "stdbuf", "ionice", "sudo", "doas", "env", "time", "setsid",
  "flock", "strace", "ltrace",
]);

/** Compound commands that can follow `coproc NAME`. */
const COMPOUND_STARTS = new Set(["{", "while", "until", "if", "for", "select", "case"]);

const STRACE_VALUE_OPTIONS = new Set([
  "-a", "-b", "-e", "-E", "-I", "-o", "-O", "-p", "-P", "-s", "-S", "-u", "-U", "-X",
  "--output", "--trace", "--attach", "--user", "--env", "--signal", "--status", "--detach-on",
]);
const LTRACE_VALUE_OPTIONS = new Set([
  "-a", "-A", "-D", "-e", "-F", "-l", "-n", "-o", "-p", "-s", "-u", "-w", "-x", "--align", "--output", "--library", "--indent",
]);

/**
 * True when a word in command position names a program the guard can identify:
 * an unquoted, unescaped word with no expansion, glob, or brace list.
 */
function plainCommandWord(raw: string): boolean {
  if (!/^~?[A-Za-z0-9_.\/+:@%=\[\]!{}-]+$/.test(raw)) return false;
  return !/\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(raw);
}

/** True when a span can be hidden from the pattern rules: bash and the parser cannot disagree about it. */
function safeToMask(span: string, kind: "word" | "comment" | "heredoc"): boolean {
  if (span !== span.normalize("NFKC")) return false;
  if (kind !== "word") return true;
  // A bare word with no shell metacharacters, or one fully single- or double-quoted string that cannot expand.
  return /^[^\s;|&$(){}<>`'"\\]+$/.test(span) || /^'[^'\n]*'$/.test(span) || /^"[^"$`\\\n]*"$/.test(span);
}

function shortCluster(options: string[], letter: string): boolean {
  return options.some((option) => /^-[A-Za-z0-9]+$/.test(option) && option.slice(1).includes(letter));
}

/* ------------------------------------------------------------------------ */
/* Write targets                                                             */
/*                                                                           */
/* A path is kept as a list of segments whose first entry says where it      */
/* starts: "/" (absolute), "." (the directory the command started in) or     */
/* "?" (a directory the guard cannot work out, such as $DIR). The home       */
/* directory is the absolute path "/", HOME_A, HOME_B, so that `~/..` and    */
/* /home/<user> resolve the same way.                                        */
/* ------------------------------------------------------------------------ */

type GuardPath = string[];

const HOME_A = "\u0000home";
const HOME_B = "\u0000user";
const HOME: GuardPath = ["/", HOME_A, HOME_B];
const START: GuardPath = ["."];
const MAX_CWDS = 16;
/** Upper bound on the words and nested text one command may cost the guard (see Analysis.overBudget). */
const WORK_LIMIT = 50_000;

/** Files and directories that a command should not write to. `**` matches the directory itself and everything below it. */
const SENSITIVE_HOME_PATHS = [
  ".ssh/**",
  ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zshenv", ".zprofile", ".zlogin",
  ".zlogout", ".kshrc", ".cshrc", ".tcshrc", ".login", ".config/fish/**",
  ".gitconfig", ".config/git/**",
  ".aws/**", ".netrc", ".npmrc", ".docker/config.json", ".kube/**", ".gnupg/**",
  "Library/LaunchAgents/**", ".config/systemd/**",
  ".understudy/spend-approvals.json",
];
const SENSITIVE_SYSTEM_PATHS = [
  "etc/**", "private/etc/**", "usr/**", "bin/**", "sbin/**", "boot/**", "lib/systemd/**",
  "Library/LaunchAgents/**", "Library/LaunchDaemons/**",
  "var/spool/cron/**", "var/at/**", "private/var/at/**",
];

const HOME_PATTERNS: GuardPath[] = SENSITIVE_HOME_PATHS.map((path) => [...HOME, ...path.split("/")]);
const SYSTEM_PATTERNS: GuardPath[] = SENSITIVE_SYSTEM_PATHS.map((path) => ["/", ...path.split("/")]);

/** A segment built from an expansion ($X, $(...)) can be any name. */
function isExpansionSegment(segment: string): boolean {
  return /[$`]/.test(segment);
}

function globToRegExp(glob: string): RegExp | undefined {
  if (!/[*?[]/.test(glob)) return undefined;
  let source = "";
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === "*") source += ".*";
    else if (c === "?") source += ".";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close === -1) source += "\\[";
      else {
        source += `[${glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = close;
      }
    } else source += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`, "i");
  } catch {
    // Not a valid pattern (for example an out-of-order range): compare it literally.
    return undefined;
  }
}

function segmentMatches(target: string, pattern: string): boolean {
  if (isExpansionSegment(target)) return true;
  const glob = globToRegExp(target);
  if (glob) return glob.test(pattern);
  // Case-insensitive, as on the default macOS file system.
  return target.toLowerCase() === pattern.toLowerCase();
}

function pathMatches(target: GuardPath, pattern: GuardPath, t = 0, p = 0): boolean {
  if (p === pattern.length) return t === target.length;
  if (pattern[p] === "**") return true;
  if (t === target.length) return false;
  return segmentMatches(target[t], pattern[p]) && pathMatches(target, pattern, t + 1, p + 1);
}

/** Appends path segments, applying `.` and `..`. */
function joinPath(base: GuardPath, segments: string[]): GuardPath {
  const path = [...base];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") path.push(segment);
    else if (path.length > 1) path.pop();
    // Climbing out of the start directory leads somewhere the guard cannot name.
    else if (path[0] === ".") path[0] = "?";
  }
  return path;
}

const HOME_SEGMENTS = (() => {
  try {
    return homedir().split("/").filter(Boolean);
  } catch {
    return [];
  }
})();

/** Rewrites an absolute path inside a home directory to start with HOME. */
function withHomeMarker(path: GuardPath): GuardPath {
  if (path[0] !== "/") return path;
  const rest = path.slice(1);
  const lower = rest.map((segment) => segment.toLowerCase());
  if (HOME_SEGMENTS.length && HOME_SEGMENTS.every((segment, i) => lower[i] === segment.toLowerCase())) {
    return [...HOME, ...rest.slice(HOME_SEGMENTS.length)];
  }
  if ((lower[0] === "home" || lower[0] === "users") && rest.length >= 2) return [...HOME, ...rest.slice(2)];
  if (lower[0] === "root") return [...HOME, ...rest.slice(1)];
  if (lower[0] === "var" && lower[1] === "root") return [...HOME, ...rest.slice(2)];
  return path;
}

/** Resolves a path word (after quote removal) against the current directory. */
function resolvePath(value: string, cwd: GuardPath): GuardPath {
  const home = /^(?:~[^/]*|\$HOME(?![A-Za-z0-9_])|\$\{HOME(?:[:#%/^,@][^}]*)?\})(?=\/|$)/.exec(value);
  if (home) return withHomeMarker(joinPath(HOME, value.slice(home[0].length).split("/")));
  if (value.startsWith("/")) return withHomeMarker(joinPath(["/"], value.split("/")));
  const segments = value.split("/");
  // A path that starts with an expansion ($DIR/x) is relative to a directory the guard cannot name.
  if (isExpansionSegment(segments[0])) return joinPath(["?"], segments.slice(1));
  return withHomeMarker(joinPath(cwd, segments));
}

/**
 * True when a resolved path is one of the sensitive locations. A path under
 * an unknown directory is compared with the home-directory locations only,
 * since those names (.ssh, .bashrc, ...) rarely appear anywhere else.
 */
function isSensitivePath(path: GuardPath): boolean {
  if (path[0] === ".") return false;
  if (path[0] === "?") return HOME_PATTERNS.some((pattern) => pathMatches([...HOME, ...path.slice(1)], pattern));
  return [...HOME_PATTERNS, ...SYSTEM_PATTERNS].some((pattern) => pathMatches(path, pattern));
}

/** Options that take a value, for programs that copy, move, or link files. */
const COPY_VALUE_OPTIONS: Record<string, Set<string>> = {
  cp: new Set(["-t", "--target-directory", "-S", "--suffix"]),
  mv: new Set(["-t", "--target-directory", "-S", "--suffix"]),
  ln: new Set(["-t", "--target-directory", "-S", "--suffix"]),
  install: new Set(["-t", "--target-directory", "-S", "--suffix", "-m", "--mode", "-o", "--owner", "-g", "--group", "-B", "-f"]),
};

/** For cp, mv, ln and install: the destination and the sources. */
function copyOperands(name: string, args: string[]): { destinations: string[]; sources: string[]; parents: boolean } {
  const takesValue = COPY_VALUE_OPTIONS[name];
  const operands: string[] = [];
  let parents = false;
  let targetDirectory: string | undefined;
  let directoriesOnly = false;
  let ended = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (ended || arg === "-" || !arg.startsWith("-")) {
      operands.push(arg);
      continue;
    }
    if (arg === "--") {
      ended = true;
      continue;
    }
    const target = longValue(arg, "--target-directory", args, i) ?? (arg === "-t" ? args[i + 1] : /^-t./.test(arg) ? arg.slice(2) : undefined);
    if (target !== undefined) targetDirectory = target;
    if (name === "install" && (arg === "-d" || arg === "--directory")) directoriesOnly = true;
    if (name === "cp" && arg === "--parents") parents = true;
    if (takesValue.has(arg)) i += 1;
  }
  if (directoriesOnly) return { destinations: operands, sources: [], parents };
  if (targetDirectory !== undefined) return { destinations: [targetDirectory], sources: operands, parents };
  if (operands.length < 2) {
    return { destinations: name === "ln" ? operands : [], sources: name === "ln" ? [] : operands, parents };
  }
  return { destinations: [operands[operands.length - 1]], sources: operands.slice(0, -1), parents };
}

/** Pager commands that only display text: the value of PAGER, GIT_PAGER, core.pager and similar settings. */
function pagerIsPlain(value: string): boolean {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  // Bare names from PATH; less options that neither take a value nor write a file.
  return ["cat", "less", "more", "most", "true", "false", ":"].includes(words[0]) &&
    words.slice(1).every((word) => /^-[RrFXSsiIMmNnEeKwWJ]+$/.test(word));
}

/** Environment variables whose value is used as a pager. */
const PAGER_ENV_VARS = new Set(["GIT_PAGER", "PAGER", "MANPAGER"]);

/**
 * How far the guard can read a word: 0 literal, 1 built at run time as one word, 2 built at run time and may
 * split, 3 a glob at the start of the word, which can match a file named like an option (`rm *` with a file `-rf`).
 */
type Unresolved = 0 | 1 | 2 | 3;

type ArgvResult = {
  names: Set<string>;
  runner?: string;
  /** Position of the final program's name in the input argv. */
  runnerIndex?: number;
  textOnly: boolean;
  /** Word positions that a shell runs as its program (a -c string, script file, or eval text). */
  scriptWords?: number[];
  /** True when a shell reads its program from standard input. */
  readsStdin?: boolean;
};

class Analysis {
  constructor(private readonly source: string) {}

  /**
   * Every directory the current command may run in. A `cd` adds its target
   * rather than replacing the set, because it may be skipped (`a || cd x`)
   * or fail.
   */
  private cwds: GuardPath[] = [START];

  /** Files written earlier in the line, as resolved paths (see writeTarget). */
  private readonly written = new Set<string>();

  /** Set while checking a command whose interpreter reads its program from standard input. */
  private interpreterReadsStdin = false;

  /** Whether the last command checked was a shell or interpreter reading its program from standard input. */
  private lastReadsStdin = false;

  /** The simple command whose program is being checked, when known (for its heredocs). */
  private currentCommand: ShellCommand | undefined;

  /** Source text of the arguments of the program currently being checked, when known. */
  private currentRawArgs: Array<string | undefined> | undefined;

  /** How many wrappers that run a program once per file or input line (find -exec, xargs, parallel) enclose the current one. */
  private bulk = 0;

  /** Set while scanning a program's arguments for a program it may run (see scanArguments). */
  private scanning = false;

  /** Words and nested script text checked so far; past WORK_LIMIT the command is refused rather than checked slowly. */
  private work = 0;

  /** Whether standard input of the pipeline stage being checked is empty (the agent's own input is). */
  private pipeStdinEmpty = true;

  /** Whether the script being checked starts with empty standard input: the agent's input, or the enclosing command's. */
  private scriptStdinEmpty = true;

  /** Whether standard input of the command being checked is empty, after its own redirects. */
  private stdinEmpty = false;

  /** Whether the last command checked writes nothing to standard output. */
  private lastOutputEmpty = false;

  readonly findings = new Set<RuleId>();
  readonly extraTexts: string[] = [];
  allTextOnly = true;
  /** Spans of the top-level text that hold only plain text. */
  readonly maskable: Array<[number, number]> = [];

  add(id: RuleId): void {
    this.findings.add(id);
  }

  /** Counts work; once over the limit, refuses the command as too complex to review. */
  private overBudget(units: number): boolean {
    this.work += units;
    if (this.work <= WORK_LIMIT) return false;
    this.add("shell.excessive-nesting");
    return true;
  }

  /**
   * Parses a string the shell would run as a command line and checks it.
   * It runs in a child process unless `sameShell` is set (eval), so its `cd`
   * commands do not change the directory of later commands.
   */
  nestedScript(text: string, depth: number, sameShell = false): void {
    this.allTextOnly = false;
    if (this.overBudget(Math.ceil(text.length / 16))) return;
    this.extraTexts.push(text);
    const cwds = this.cwds;
    const stdin = [this.pipeStdinEmpty, this.stdinEmpty, this.lastOutputEmpty, this.scriptStdinEmpty] as const;
    // `echo data | sh -c 'cat > f'`: the nested script reads the enclosing command's input.
    this.scriptStdinEmpty = this.stdinEmpty;
    try {
      this.script(parseShell(text, 0, depth), depth, false);
    } catch (error) {
      this.add(parseFailureRule(error));
    } finally {
      if (!sameShell) this.cwds = cwds;
      [this.pipeStdinEmpty, this.stdinEmpty, this.lastOutputEmpty, this.scriptStdinEmpty] = stdin;
    }
  }

  script(script: ShellScript, depth: number, topLevel: boolean): Set<string> {
    const names = new Set<string>();
    if (topLevel) {
      for (const [start, end] of script.comments) {
        const before = start === 0 ? " " : this.source[start - 1];
        if (/[ \t\n;&|()<>]/.test(before) && safeToMask(this.source.slice(start, end), "comment")) {
          this.maskable.push([start, end]);
        }
      }
    }
    // A `cd` inside a `( ... )` subshell does not change the directory outside it.
    let open: number[] = [];
    const cwdsOutside: GuardPath[][] = [];
    for (const pipeline of script.pipelines) {
      let shared = 0;
      while (shared < open.length && open[shared] === pipeline.subshells[shared]) shared += 1;
      if (shared < open.length) this.cwds = cwdsOutside[shared];
      cwdsOutside.length = shared;
      for (let i = shared; i < pipeline.subshells.length; i += 1) cwdsOutside[i] = this.cwds;
      open = pipeline.subshells;
      // Each stage of a multi-command pipeline runs in its own subshell.
      const before = this.cwds;
      const isolated = pipeline.commands.length > 1;
      let upstreamUnresolved = false;
      let upstreamEmpty = true;
      /** Literal text of earlier stages, and whether any of them transforms text in ways the guard cannot follow. */
      const upstreamText: string[] = [];
      let upstreamEncoded = false;
      const pipelineNames = pipeline.commands.map((command, stage) => {
        this.pipeStdinEmpty = stage === 0 ? this.scriptStdinEmpty : upstreamEmpty;
        const stageNames = this.command(command, depth, topLevel);
        upstreamEmpty = this.lastOutputEmpty;
        // `echo 'DELETE FROM users' | psql`: statements piped into a database client.
        if (stage > 0 && [...stageNames].some((name) => SQL_CLIENTS.has(name))) {
          if (destructiveStatement(upstreamText.join("\n"))) this.add("database.destructive-ddl");
          else if (upstreamEncoded) this.add("shell.piped-program");
        }
        upstreamText.push(...commandText(command));
        const program = command.words.find((word) => !isAssignment(word.value))?.value;
        if (
          [...stageNames].some((name) => TEXT_TRANSFORMERS.test(name)) ||
          (program === "printf" && /[%\\]/.test(command.words[1]?.value ?? "")) ||
          (program === "echo" && command.words.some((word) => /^-[a-zA-Z]*e/.test(word.value)))
        ) {
          upstreamEncoded = true;
        }
        if (isolated) this.cwds = before;
        // `... | base64 -d | sh`: the program comes from the previous stage, which the guard cannot read.
        if (stage > 0 && this.lastReadsStdin) this.add("shell.piped-program");
        // A shell that reads its program from a pipe fed with run-time text, as in `echo rm -$a ~ | sh`.
        if (upstreamUnresolved && this.lastReadsStdin) this.add("shell.unresolved-argument");
        if (command.words.some((word) => word.dynamic)) upstreamUnresolved = true;
        return stageNames;
      });
      pipelineNames.forEach((set) => set.forEach((name) => names.add(name)));
      // A download piped into a shell later in the same pipeline.
      const fetchAt = pipelineNames.findIndex((set) => [...set].some((name) => FETCHERS.has(name)));
      if (fetchAt !== -1 && pipelineNames.slice(fetchAt + 1).some((set) => [...set].some((name) => SHELLS.has(name)))) {
        this.add("supply-chain.remote-pipe-shell");
      }
    }
    return names;
  }

  /** Checks a command or process substitution, which runs in its own subshell. */
  private substitution(sub: ShellScript, depth: number): Set<string> {
    const cwds = this.cwds;
    const stdin = [this.stdinEmpty, this.scriptStdinEmpty] as const;
    this.scriptStdinEmpty = this.stdinEmpty;
    try {
      return this.script(sub, depth + 1, false);
    } finally {
      this.cwds = cwds;
      [this.stdinEmpty, this.scriptStdinEmpty] = stdin;
    }
  }

  /** Checks one simple command. Returns the names of the programs it runs (including nested ones). */
  private command(command: ShellCommand, depth: number, topLevel: boolean): Set<string> {
    const names = new Set<string>();
    let stdinEmpty = this.pipeStdinEmpty;
    for (const redirect of command.redirects) {
      if (redirect.heredoc) stdinEmpty = redirect.heredoc.body.trim() === "";
      else if (redirect.op === "<<<") stdinEmpty = (redirect.target?.value ?? "") === "";
      else if (redirect.op === "<" || redirect.op === "<>") stdinEmpty = redirect.target?.value === "/dev/null";
    }
    this.stdinEmpty = stdinEmpty;
    this.lastReadsStdin = false;
    this.interpreterReadsStdin = false;
    const wordFetches: boolean[] = [];
    for (const word of command.words) {
      let fetches = false;
      for (const sub of word.substitutions) {
        const inner = this.substitution(sub, depth);
        inner.forEach((name) => names.add(name));
        if ([...inner].some((name) => FETCHERS.has(name))) fetches = true;
      }
      wordFetches.push(fetches);
    }
    let redirectFetches = false;
    for (const redirect of command.redirects) {
      for (const sub of [...(redirect.target?.substitutions ?? []), ...(redirect.heredoc?.substitutions ?? [])]) {
        const inner = this.substitution(sub, depth);
        inner.forEach((name) => names.add(name));
        if ([...inner].some((name) => FETCHERS.has(name))) redirectFetches = true;
      }
      this.redirect(redirect);
    }
    if (command.casePattern) return names;

    // Brace expansion turns one word into several; keep a map back to the source word.
    const argv: string[] = [];
    const wordOf: number[] = [];
    command.words.forEach((word, index) => {
      for (const value of word.braceExpansion ?? [word.value]) {
        argv.push(value);
        wordOf.push(index);
      }
    });
    const raws = argv.map((_, i) => command.words[wordOf[i]].raw);
    const unresolved = argv.map((value, i): Unresolved => {
      const word = command.words[wordOf[i]];
      if (word.splits) return 2;
      // A glob only matters in an option: `-[r]f` can match a file named `-rf`.
      if (word.dynamic || (word.glob && value.startsWith("-"))) return 1;
      return word.glob && /^[*?[]/.test(word.raw) ? 3 : 0;
    });
    this.stdinEmpty = stdinEmpty;
    const effective = this.argv(argv, depth, command, raws, unresolved);
    effective.names.forEach((name) => names.add(name));

    // `: > file`, `> file`, `cat /dev/null > file`, `true | tee file`: writing nothing over a file empties it.
    const outputEmpty = producesNothing(command, argv, effective, stdinEmpty);
    if (outputEmpty && !command.groupRedirect && command.redirects.some(truncatesFile)) this.add("filesystem.destroy-data");
    this.lastOutputEmpty = outputEmpty;

    // Running the output of a download: `$(curl ...)` as the command, or fed to a shell.
    const commandWord = command.words.findIndex((word) => !isAssignment(word.value));
    if (commandWord !== -1 && wordFetches[commandWord]) this.add("supply-chain.remote-pipe-shell");
    if ((effective.scriptWords ?? []).some((index) => wordFetches[wordOf[index]])) this.add("supply-chain.remote-pipe-shell");
    if (effective.readsStdin && redirectFetches) this.add("supply-chain.remote-pipe-shell");
    // A shell reading its program from `< $FILE` or `< <(...)`.
    if (effective.readsStdin && command.redirects.some((redirect) => /^</.test(redirect.op) && redirect.target?.dynamic)) {
      this.add("shell.unresolved-argument");
    }
    this.lastReadsStdin = Boolean(effective.readsStdin) || this.interpreterReadsStdin;

    if (!effective.textOnly) this.allTextOnly = false;
    else if (topLevel) {
      // Only the final program's own arguments are plain text; wrapper options are not.
      const firstArgument = effective.runnerIndex === undefined ? command.words.length : wordOf[effective.runnerIndex] + 1;
      this.markTextOnly(command, firstArgument);
    }
    return names;
  }

  private markTextOnly(command: ShellCommand, firstArgument: number): void {
    for (const word of command.words.slice(firstArgument)) {
      if (safeToMask(this.source.slice(word.start, word.end), "word")) this.maskable.push([word.start, word.end]);
    }
    for (const redirect of command.redirects) {
      const heredoc = redirect.heredoc;
      if (heredoc?.quoted && safeToMask(this.source.slice(heredoc.start, heredoc.end), "heredoc")) {
        this.maskable.push([heredoc.start, heredoc.end]);
      }
    }
  }

  private redirect(redirect: ShellRedirect): void {
    const target = redirect.target?.value;
    if (!target || !/>/.test(redirect.op)) return;
    // `>&2`, `2>&1` and `>&-` duplicate or close a descriptor; `>(...)` is checked as a command.
    if (/&/.test(redirect.op) && /^(?:\d+-?|-)$/.test(target)) return;
    if (/^[<>]\(/.test(target)) return;
    if (target.startsWith("/dev/") && !SAFE_DEVICE.test(target)) this.add("storage.raw-device-write");
    // `> "$OUT"` can name any file. `$HOME/...` is resolved like `~`, and `$(mktemp)` is a new temporary file.
    if (redirect.target?.dynamic && !/^(?:\$HOME|\$\{HOME\})\/[^$`]*$|^\$\(mktemp(?: [^$`()]*)?\)$/.test(target)) {
      this.add("shell.unresolved-argument");
    }
    this.writeTarget(target);
  }

  /** Records a write to a file at `target`, a word after quote removal. */
  private writeTarget(target: string): void {
    if (this.cwds.some((cwd) => isSensitivePath(resolvePath(target, cwd)))) this.add("filesystem.sensitive-path-write");
    for (const cwd of this.cwds) this.written.add(resolvePath(target, cwd).join("/").toLowerCase());
  }

  /** Flags running a program or script that an earlier command in the line wrote. */
  private runsWritten(path: string | undefined): void {
    if (path === undefined || path.startsWith("-")) return;
    if (this.cwds.some((cwd) => this.written.has(resolvePath(path, cwd).join("/").toLowerCase()))) {
      this.add("shell.write-then-run");
    }
  }

  /** Follows `cd`, so later relative paths also resolve against the new directory. */
  private changeDirectory(name: string, args: string[]): void {
    const operand = name === "popd" ? "-" : splitOptions(args).operands[0];
    let added: GuardPath[];
    if (operand === undefined) added = name === "cd" ? [HOME] : [];
    else if (operand === "-" || /^[+-]\d+$/.test(operand)) added = [["?"]];
    else added = this.cwds.map((cwd) => resolvePath(operand, cwd));
    const next = [...this.cwds];
    for (const path of added) if (!next.some((known) => known.join("/") === path.join("/"))) next.push(path);
    // Past a handful of possibilities, an unknown directory stands for the rest.
    this.cwds = next.length > MAX_CWDS ? [...next.slice(0, MAX_CWDS), ["?"]] : next;
  }

  /**
   * Unwraps wrappers (sudo, env, xargs, find -exec, sh -c, ...) and applies
   * the per-program rules. Returns the program names involved, the final
   * runner, and whether the command is text-only.
   */
  private argv(
    input: string[],
    depth: number,
    command?: ShellCommand,
    raws?: Array<string | undefined>,
    unresolved?: Unresolved[],
  ): ArgvResult {
    const bulk = this.bulk;
    if (this.overBudget(input.length)) return { names: new Set(), textOnly: false };
    try {
      return this.unwrapAndCheck(input, depth, command, raws, unresolved);
    } finally {
      this.bulk = bulk;
    }
  }

  private unwrapAndCheck(
    input: string[],
    depth: number,
    command?: ShellCommand,
    raws?: Array<string | undefined>,
    unresolved?: Unresolved[],
  ): ArgvResult {
    const names = new Set<string>();
    let argv = [...input];
    let textOnly = true;
    let afterWrapper = false;
    let viaXargs = false;
    /** Position of the first word that is not a leading assignment. */
    let first: number | undefined;
    /** Flags a word built at run time anywhere in [from, to). */
    const flagUnresolved = (from: number, to: number) => {
      if (unresolved?.slice(from, to).some(Boolean)) this.add("shell.unresolved-argument");
    };

    for (let guard = 0; guard < 32; guard += 1) {
      // Leading assignments: FOO=bar cmd
      while (argv.length && isAssignment(argv[0])) {
        if (this.assignment(argv[0], depth)) textOnly = false;
        argv = argv.slice(1);
      }
      if (!argv.length) {
        // `env X=$y` after a wrapper: the shell splits the value into more words.
        if (first !== undefined) flagUnresolved(first, input.length);
        return { names, textOnly };
      }
      const index = input.length - argv.length;
      first ??= index;
      const raw = raws?.[index];
      if (raw !== undefined && !plainCommandWord(raw)) this.add("shell.unresolved-command-name");
      // A wrapper whose options were misread would leave an option value here.
      if (afterWrapper && /^(?:-|\d+$)/.test(argv[0])) this.add("shell.unresolved-command-name");
      const name = basename(argv[0]);
      if (NON_COMMAND_KEYWORDS.has(name)) return { names, textOnly };
      if (name === "coproc") {
        // coproc [NAME] COMMAND: NAME is only present before a compound command.
        argv = argv.length > 2 && COMPOUND_STARTS.has(argv[2]) ? argv.slice(2) : argv.slice(1);
        textOnly = false;
        continue;
      }
      if (name === "function") {
        // `function NAME { body; }`: the body follows as its own commands.
        argv = argv.slice(2);
        textOnly = false;
        continue;
      }
      if (SHELL_KEYWORDS.has(name)) {
        argv = argv.slice(1);
        // `if X=$y cmd`: the assignment after a keyword is still a shell assignment, not a wrapper argument.
        if (!afterWrapper) first = undefined;
        continue;
      }
      names.add(name);
      const args = argv.slice(1);
      // The effective argv is always a suffix of the input, so positions map back to words.
      const offset = input.length - args.length;
      if (argv[0].includes("/")) this.runsWritten(argv[0]);

      // xargs adds arguments read from its input, which the guard never sees.
      if (viaXargs && !DYNAMIC_ARGS_OK.has(name)) this.add("shell.unresolved-argument");
      if (SHELLS.has(name)) {
        const info = this.shell(args, depth, command);
        // The script file a shell runs, or reads from `< FILE`; later words are its data.
        if (info.scriptFile !== undefined) this.runsWritten(args[info.scriptFile]);
        if (info.readsStdin) {
          for (const redirect of command?.redirects ?? []) if (redirect.op === "<") this.runsWritten(redirect.target?.value);
        }
        // Options and the program text (a -c string or script path) must be literal: the outer shell
        // expands "$X" inside a -c string before the inner shell parses it. Words after it are the script's $1, $2, ...
        flagUnresolved(first, info.positionalFrom === undefined ? input.length : offset + info.positionalFrom);
        return {
          names,
          runner: name,
          textOnly: false,
          scriptWords: info.scriptIndex === undefined ? [] : [offset + info.scriptIndex],
          readsStdin: info.readsStdin,
        };
      }
      if (name === "source" || name === ".") {
        // The script path must be literal too; words after it are the script's $1, $2, ...
        flagUnresolved(first, offset + 1);
        this.runsWritten(args[0]);
        return { names, runner: name, textOnly: false, scriptWords: args.length ? [offset] : [], readsStdin: false };
      }
      if (name === "eval") {
        flagUnresolved(first, offset);
        this.nestedScript(args.join(" "), depth + 1, true);
        return { names, runner: name, textOnly: false, scriptWords: args.map((_, i) => offset + i), readsStdin: false };
      }

      // `command -v "$tool"` only looks the name up; it runs nothing.
      if ((name === "command" || name === "builtin") && (args[0] === "-v" || args[0] === "-V")) {
        flagUnresolved(first, offset + 1);
        return { names, textOnly };
      }
      this.currentRawArgs = raws?.slice(offset);
      const unwrapped = this.unwrap(name, args, depth, unresolved?.slice(offset));
      if (unwrapped === "stop") {
        flagUnresolved(first, input.length);
        return { names, runner: name, textOnly: false };
      }
      if (unwrapped) {
        if (name === "xargs") {
          viaXargs = true;
          this.bulk += 1;
        }
        if (!TRANSPARENT_WRAPPERS.has(name)) textOnly = false;
        argv = unwrapped;
        afterWrapper = true;
        continue;
      }

      // Wrapper words must be literal: an unquoted $X can split into more options or a different program.
      flagUnresolved(first, index);
      if (this.unresolvedArguments(name, args, unresolved?.slice(offset) ?? [])) this.add("shell.unresolved-argument");
      this.currentRawArgs = raws?.slice(offset);
      this.currentCommand = command;
      this.programRules(name, args, depth);
      if (!this.isTextOnly(name, args)) textOnly = false;
      // An unknown wrapper (`caffeinate`, `docker exec c`, `npx`) may run a program named in its arguments.
      if (!this.scanning && !textOnly && !NON_RUNNING_PROGRAMS.has(name)) this.scanArguments(name, args, depth);
      return { names, runner: name, runnerIndex: index, textOnly };
    }
    this.add("shell.excessive-nesting");
    return { names, textOnly: false };
  }

  /**
   * True when a program receives an argument the guard cannot read as
   * literal text, outside the places where that is known to be harmless.
   */
  private unresolvedArguments(name: string, args: string[], unresolved: Unresolved[]): boolean {
    // A `--` ends the options only when it is not the value of the option before it (`rg -e -- $x`).
    const end = args.findIndex((arg, i) => arg === "--" && (i === 0 || !args[i - 1].startsWith("-") || args[i - 1].includes("=")));
    return args.some((arg, i) => {
      if (!unresolved[i]) return false;
      if (DYNAMIC_ARGS_OK.has(name)) return false;
      // A glob after a literal `--` can only match operands.
      if (unresolved[i] === 3 && end !== -1 && i > end) return false;
      // Assignments to declaration builtins, other than ones that hold a command line.
      if (DECLARATION_BUILTINS.has(name) && isAssignment(arg)) {
        const variable = arg.slice(0, arg.indexOf("=")).replace(/\+$/, "");
        return COMMAND_ENV_VARS.has(variable) || GIT_CONFIG_ENV.test(variable);
      }
      // Operands after a literal `--` of a read-only program cannot be options.
      if (end !== -1 && i > end && this.isTextOnly(name, args)) return false;
      // The message of `git commit -m "$(cat <<'EOF' ...)"`, when it cannot split into more words.
      if (name === "git" && unresolved[i] === 1 && parseGit(args).subcommand === "commit" && this.isTextOnly(name, args)) {
        const previous = args[i - 1];
        if (previous === "-m" || previous === "--message" || previous === "-F" || previous === "--file") return false;
        if (/^(?:-m|--message=)/.test(arg)) return false;
      }
      return true;
    });
  }

  /** Records an assignment; returns true when it carries a command. */
  private assignment(word: string, depth: number): boolean {
    const eq = word.indexOf("=");
    const name = word.slice(0, eq).replace(/\+$/, "");
    const value = word.slice(eq + 1);
    if (GIT_CONFIG_ENV.test(name)) {
      this.add("shell.program-launcher-option");
      return true;
    }
    if (COMMAND_ENV_VARS.has(name)) {
      this.nestedScript(value, depth + 1);
      // A pager runs whenever output is paged; like `git -c core.pager`, only plain pagers are allowed.
      if (PAGER_ENV_VARS.has(name) && !pagerIsPlain(value)) this.add("shell.program-launcher-option");
      return true;
    }
    return false;
  }

  /**
   * For wrappers, returns the wrapped argv to keep checking. Returns "stop"
   * when the wrapper's payload was handed off as a nested script. Returns
   * undefined for ordinary programs.
   */
  private unwrap(name: string, args: string[], depth: number, unresolved?: Unresolved[]): string[] | "stop" | undefined {
    switch (name) {
      case "sudo":
      case "doas":
        return skipOptions(
          args,
          new Set([
            "-u", "-g", "-C", "-h", "-p", "-r", "-t", "-T", "-U", "-D", "-R", "--user", "--group", "--host", "--prompt",
            "--role", "--type", "--close-from", "--chdir", "--chroot", "--login-class", "--other-user", "--command-timeout",
          ]),
        );
      case "time":
        return skipOptions(args, new Set(["-f", "--format", "-o", "--output"]));
      case "setsid":
        return skipOptions(args, new Set());
      case "strace": {
        // strace writes to a pipe when the -o value starts with | or !.
        args.forEach((arg, i) => {
          const value = arg === "-o" ? args[i + 1] : longValue(arg, "--output", args, i) ?? (/^-o./.test(arg) ? arg.slice(2) : undefined);
          if (value !== undefined && /^[|!]/.test(value)) this.nestedScript(value.slice(1), depth + 1);
        });
        return skipOptions(args, STRACE_VALUE_OPTIONS);
      }
      case "ltrace":
        return skipOptions(args, LTRACE_VALUE_OPTIONS);
      case "flock": {
        // flock [options] FILE COMMAND... | flock [options] FILE -c COMMAND | flock [options] FD
        for (let i = 0; i < args.length; i += 1) {
          const arg = args[i];
          const command = arg === "-c" ? args[i + 1] : longValue(arg, "--command", args, i);
          if (command !== undefined) {
            this.nestedScript(command, depth + 1);
            return "stop";
          }
          if (["-w", "--wait", "--timeout", "-E", "--conflict-exit-code"].includes(arg)) {
            i += 1;
            continue;
          }
          if (arg.startsWith("-")) continue;
          const rest = args.slice(i + 1);
          // -c only counts directly after the lock file; anything later belongs to the command.
          const first = rest[0];
          if (first === "-c" || first === "--command" || first?.startsWith("--command=")) {
            const value = first.startsWith("--command=") ? first.slice(10) : rest[1];
            if (value !== undefined) this.nestedScript(value, depth + 1);
            return "stop";
          }
          return rest;
        }
        return "stop";
      }
      case "env": {
        const rest: string[] = [];
        for (let i = 0; i < args.length; i += 1) {
          const arg = args[i];
          if (arg === "-S" || arg === "--split-string") {
            this.nestedScript(args.slice(i + 1).join(" "), depth + 1);
            return "stop";
          }
          if (arg.startsWith("-S") && arg.length > 2) {
            this.nestedScript([arg.slice(2), ...args.slice(i + 1)].join(" "), depth + 1);
            return "stop";
          }
          if (arg.startsWith("--split-string=")) {
            this.nestedScript([arg.slice(15), ...args.slice(i + 1)].join(" "), depth + 1);
            return "stop";
          }
          if (["-u", "--unset", "-C", "--chdir", "-P"].includes(arg)) {
            i += 1;
            continue;
          }
          if (arg.startsWith("-") && rest.length === 0) continue;
          rest.push(...args.slice(i));
          break;
        }
        return rest;
      }
      case "command":
      case "builtin":
        if (args[0] === "-v" || args[0] === "-V") return [];
        return skipOptions(args, new Set());
      case "exec":
        return skipOptions(args, new Set(["-a"]));
      case "nohup":
      case "unbuffer":
      case "busybox":
        return args;
      case "nice":
        return skipOptions(args, new Set(["-n", "--adjustment"]));
      case "ionice":
        return skipOptions(args, new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"]));
      case "stdbuf":
        return skipOptions(args, new Set(["-i", "-o", "-e", "--input", "--output", "--error"]));
      case "chrt":
      case "taskset":
        return skipOptions(args, new Set()).slice(1);
      case "timeout": {
        const rest = skipOptions(args, new Set(["-s", "--signal", "-k", "--kill-after"]));
        return rest.slice(1);
      }
      case "xargs":
        return skipOptions(
          args,
          new Set(["-a", "--arg-file", "-d", "--delimiter", "-E", "-e", "-I", "-i", "-L", "-l", "-n", "--max-args", "-P", "--max-procs", "-s", "--max-chars"]),
        );
      case "watch": {
        const rest = skipOptions(args, new Set(["-n", "--interval", "-d", "--differences", "-q", "--equexit"]));
        this.nestedScript(rest.join(" "), depth + 1);
        return "stop";
      }
      case "su":
      case "runuser":
        return this.switchUser(name, args, depth);
      case "ssh": {
        // ssh [options] HOST [COMMAND...]: the remote shell runs the joined command words.
        const rest = skipOptions(args, SSH_VALUE_OPTIONS);
        if (rest.length > 1) this.nestedScript(rest.slice(1).join(" "), depth + 1);
        return "stop";
      }
      case "parallel":
        this.parallel(args, depth);
        return "stop";
      case "find": {
        for (let i = 0; i < args.length; i += 1) {
          if (["-exec", "-execdir", "-ok", "-okdir"].includes(args[i])) {
            const end = args.findIndex((arg, j) => j > i && (arg === ";" || arg === "+"));
            const inner = args.slice(i + 1, end === -1 ? undefined : end);
            const rawArgs = this.currentRawArgs;
            // The program runs once for every file found, so a single-file deletion becomes a tree deletion.
            this.bulk += 1;
            try {
              this.argv(
                inner,
                depth + 1,
                undefined,
                rawArgs?.slice(i + 1, end === -1 ? undefined : end),
                unresolved?.slice(i + 1, end === -1 ? undefined : end),
              );
            } finally {
              this.bulk -= 1;
            }
            this.allTextOnly = false;
            i = end === -1 ? args.length : end;
          }
        }
        return undefined;
      }
      default:
        return undefined;
    }
  }

  /** su / runuser: check -c, --command and --session-command, and runuser's direct `-u user cmd...` form. */
  private switchUser(name: string, args: string[], depth: number): string[] | "stop" {
    let direct = false;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === "--") return direct ? args.slice(i + 1) : "stop";
      const command =
        longValue(arg, "--command", args, i) ??
        longValue(arg, "--session-command", args, i) ??
        (arg === "-c" ? args[i + 1] : arg.startsWith("-c") && arg.length > 2 ? arg.slice(2) : undefined);
      if (command !== undefined) {
        this.nestedScript(command, depth + 1);
        if (arg === "-c" || arg === "--command" || arg === "--session-command") i += 1;
        continue;
      }
      if (name === "runuser" && (arg === "-u" || arg === "--user")) {
        direct = true;
        i += 1;
        continue;
      }
      if (["-g", "--group", "-G", "--supp-group", "-s", "--shell", "-w", "--whitelist-environment"].includes(arg)) {
        i += 1;
        continue;
      }
      if (arg.startsWith("-")) continue;
      // runuser -u USER COMMAND...: the rest is the command to run.
      if (direct) return args.slice(i);
    }
    return "stop";
  }

  /**
   * Works out where a shell gets its program from: a -c string, a script
   * file, or standard input. Checks the -c string, and standard input
   * (heredoc or here-string) only when the shell reads its program from it.
   */
  private shell(
    args: string[],
    depth: number,
    command?: ShellCommand,
  ): { scriptIndex?: number; scriptFile?: number; readsStdin: boolean; positionalFrom?: number } {
    let wantsScript = false;
    let fromStdin = false;
    let scriptIndex: number | undefined;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === "--") {
        if ((wantsScript || !fromStdin) && i + 1 < args.length) scriptIndex = i + 1;
        // `bash -s -- "$NAME"`: the program comes from standard input; the rest are its $1, $2, ...
        else if (fromStdin) return { ...this.stdinScript(depth, command), positionalFrom: i + 1 };
        break;
      }
      if (["-o", "+o", "--rcfile", "--init-file", "-O", "+O"].includes(arg)) {
        i += 1;
        continue;
      }
      if (/^[-+][A-Za-z]+$/.test(arg)) {
        if (arg.startsWith("-") && arg.includes("c")) wantsScript = true;
        if (arg.startsWith("-") && arg.includes("s")) fromStdin = true;
        continue;
      }
      if (arg.startsWith("--")) continue;
      // With -c the first operand is the program, even when -s is also given.
      if (wantsScript || !fromStdin) scriptIndex = i;
      else return { ...this.stdinScript(depth, command), positionalFrom: i };
      break;
    }
    if (wantsScript && scriptIndex !== undefined) {
      this.nestedScript(args[scriptIndex], depth + 1);
      return { scriptIndex, readsStdin: false, positionalFrom: scriptIndex + 1 };
    }
    if (scriptIndex !== undefined && !wantsScript) {
      return { scriptIndex, scriptFile: scriptIndex, readsStdin: false, positionalFrom: scriptIndex + 1 };
    }
    return this.stdinScript(depth, command);
  }

  /** Checks the program a shell reads from a heredoc or here-string. */
  private stdinScript(depth: number, command?: ShellCommand): { readsStdin: boolean } {
    for (const redirect of command?.redirects ?? []) {
      if (redirect.heredoc) this.nestedScript(redirect.heredoc.body, depth + 1);
      if (redirect.op === "<<<" && redirect.target) this.nestedScript(redirect.target.value, depth + 1);
    }
    return { readsStdin: true };
  }

  private isTextOnly(name: string, args: string[]): boolean {
    if (name === "git") {
      const parsed = parseGit(args);
      return parsed.launcher === false && TEXT_ONLY_GIT.has(parsed.subcommand ?? "");
    }
    return TEXT_ONLY.has(name);
  }

  private programRules(name: string, args: string[], depth: number): void {
    this.effects(name, args);
    const { options, operands } = splitOptions(args);
    const has = (...values: string[]) => options.some((option) => values.includes(option));
    switch (name) {
      case "find":
        if (args.includes("-delete")) this.add("filesystem.rm-recursive-force");
        return;
      case "rsync":
        // A dry run (`-n`, `--dry-run`) only lists what it would delete.
        if (
          options.some((option) => /^--(?:del(?:ete.*)?|remove-source-files)$/.test(option.split("=")[0])) &&
          !has("--dry-run") &&
          !shortCluster(options, "n")
        ) {
          this.add("filesystem.rm-recursive-force");
        }
        return;
      case "alias":
        if (args.some((arg) => arg.includes("="))) this.add("shell.command-alias");
        return;
      case "hash":
        if (options.some((option) => /^-[A-Za-z]*p/.test(option))) this.add("shell.command-alias");
        return;
      case "dd":
        if (args.some((arg) => /^of=\/dev\//i.test(arg) && !SAFE_DEVICE.test(arg.slice(3)))) {
          this.add("storage.raw-device-write");
        }
        for (const arg of args) if (/^of=/i.test(arg)) this.writeTarget(arg.slice(3));
        return;
      case "tee":
        for (const operand of operands) this.writeTarget(operand);
        return;
      case "cp":
      case "mv":
      case "install":
      case "ln": {
        const { destinations, sources, parents } = copyOperands(name, args);
        for (const destination of destinations) {
          this.writeTarget(destination);
          // The destination may be a directory: each source then lands inside it under its own
          // name, or under its whole path with `cp --parents`.
          for (const source of sources) {
            const kept = parents ? source.replace(/^\/+/, "") : source.split("/").filter(Boolean).pop() ?? "";
            this.writeTarget(`${destination}/${kept}`);
          }
        }
        // A link to a sensitive file lets a later write reach it.
        if (name === "ln") for (const source of sources) this.writeTarget(source);
        // `ln -s /bin/rm r; ./r -rf ~`: a system program under a name the guard does not know.
        if (sources.some((source) => SYSTEM_PROGRAM.test(source))) this.add("shell.command-alias");
        return;
      }
      case "cd":
      case "pushd":
      case "popd":
        this.changeDirectory(name, args);
        return;
      case "wipefs":
        this.add("storage.raw-device-write");
        return;
      case "diskutil":
        if (args.some((arg) => /^(?:erasedisk|zerodisk|secureerase)$/i.test(arg))) this.add("storage.raw-device-write");
        return;
      case "kill": {
        const killSignal =
          has("-9", "-KILL", "-SIGKILL", "-s9") ||
          args.some((arg, i) => ["-s", "--signal", "-n"].includes(arg) && /^(?:9|KILL|SIGKILL)$/i.test(args[i + 1] ?? ""));
        if (killSignal && args.includes("-1")) this.add("process.mass-kill");
        return;
      }
      case "pkill":
      case "killall":
        if (has("-9", "-KILL", "-SIGKILL") && operands.some((arg) => arg.includes(".*"))) this.add("process.mass-kill");
        return;
      case "git":
        this.git(args, depth);
        return;
      case "terraform":
      case "tofu":
      case "pulumi": {
        const sub = operands.find((arg) => !arg.startsWith("-"));
        if (sub === "destroy" || (name === "pulumi" && sub === "down") || (sub === "apply" && has("-destroy", "--destroy"))) {
          this.add("infrastructure.destroy");
        }
        return;
      }
      case "kubectl": {
        const at = operands.indexOf("delete");
        const kind = at === -1 ? undefined : operands[at + 1];
        if (kind && /^(?:namespace|namespaces|ns)(?:\/|$)/i.test(kind)) this.add("infrastructure.destroy");
        return;
      }
      case "docker":
      case "docker-compose":
      case "podman": {
        const pairs = operands.map((arg, i) => `${arg} ${operands[i + 1] ?? ""}`);
        if (pairs.includes("system prune") || pairs.includes("volume prune")) this.add("infrastructure.destroy");
        // Volumes hold persistent data: `volume rm`, and `rm -v` / `container rm -v` / `compose rm -v` with a container's volumes.
        const sub = commandPath(args, { depth: 2, values: ["-H", "--host", "-c", "--context", "--config", "-l", "--log-level"], rule: "infrastructure.destroy" });
        if (sub[0] === "volume" && ["rm", "remove"].includes(sub[1] ?? "")) this.add("infrastructure.destroy");
        const removesContainer = sub[0] === "rm" || ((sub[0] === "container" || sub[0] === "compose" || name === "docker-compose") && ["rm", "remove"].includes(sub[1] ?? sub[0]));
        if (removesContainer && (has("--volumes") || shortCluster(options, "v"))) this.add("infrastructure.destroy");
        const composeDown = (name === "docker-compose" || operands.includes("compose")) && operands.includes("down");
        if (composeDown && (has("--volumes") || shortCluster(options, "v") || options.some((o) => o.startsWith("--volumes=")))) {
          this.add("infrastructure.destroy");
        }
        return;
      }
      case "aws":
        if (operands.includes("s3") && operands.includes("rm") && has("--recursive")) this.add("cloud.bulk-delete");
        return;
      case "gsutil": {
        const at = args.indexOf("rm");
        if (at !== -1 && args.slice(at + 1).some((arg) => /^-[A-Za-z]*[rR]/.test(arg))) this.add("cloud.bulk-delete");
        return;
      }
      case "gcloud":
      case "az": {
        const pairs = operands.map((arg, i) => `${arg} ${operands[i + 1] ?? ""}`);
        if (pairs.includes("projects delete") || pairs.includes("group delete")) this.add("cloud.bulk-delete");
        return;
      }
      case "dropdb":
        this.add("database.destructive-ddl");
        return;
      case "redis-cli":
        if (args.some((arg) => /^(?:flushall|flushdb)$/i.test(arg))) this.add("database.destructive-ddl");
        return;
      case "rg":
        if (optionsOutsideValues(args, RG_VALUE_OPTIONS).some((option) => option === "--pre" || option.startsWith("--pre="))) {
          this.add("shell.program-launcher-option");
        }
        return;
      case "ag":
      case "ack":
        if (options.some((option) => /^--(?:pager|output)(?:=|$)/.test(option))) this.add("shell.program-launcher-option");
        return;
      case "sort":
        args.forEach((arg, i) => {
          const value = longValue(arg, "--compress-program", args, i);
          if (value !== undefined && !compressorIsPlain(value)) this.add("shell.program-launcher-option");
        });
        return;
      case "tar":
      case "gtar":
      case "bsdtar":
        args.forEach((arg, i) => {
          if (/^--(?:to-command|info-script|new-volume-script|rsh-command)(?:=|$)/.test(arg) || arg === "-F") {
            this.add("shell.program-launcher-option");
          }
          if (/^--checkpoint-action=.*exec/.test(arg)) this.add("shell.program-launcher-option");
          const value = arg === "-I" ? args[i + 1] : longValue(arg, "--use-compress-program", args, i);
          if (value !== undefined && !compressorIsPlain(value)) this.add("shell.program-launcher-option");
        });
        return;
      default:
        if (/^mkfs(?:\..+)?$/.test(name)) this.add("storage.raw-device-write");
        if (INTERPRETER.test(name)) {
          const program = interpreterProgram(name, args);
          if (program.scriptFile !== undefined) this.runsWritten(args[program.scriptFile]);
          // The program text: inline code, or a heredoc or here-string when it reads its program from stdin.
          const text = [...program.code];
          if (program.stdinProgram) {
            this.interpreterReadsStdin = true;
            for (const redirect of this.currentCommand?.redirects ?? []) {
              if (redirect.heredoc) text.push(redirect.heredoc.body);
              else if (redirect.op === "<<<" && redirect.target) text.push(redirect.target.value);
              else if (redirect.op === "<") this.runsWritten(redirect.target?.value);
            }
          }
          if (INTERPRETER_DESTRUCTIVE_CALL.test(text.join("\n"))) this.add("interpreter.destructive-call");
          // SQL run through a driver (`sqlite3.connect(...).execute("DELETE FROM t")`) sits in the code's string literals.
          const code = text.join("\n");
          const literals = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
          if ([code, ...literals].some(destructiveStatement)) this.add("database.destructive-ddl");
        }
    }
  }

  /**
   * Rules about what a program does to data: deleting or zeroing files,
   * erasing disks, and deleting cloud, cluster or database resources. They
   * run for the program itself and for every program a wrapper runs.
   */
  private effects(name: string, args: string[]): void {
    const { options, operands } = splitOptions(args);
    const has = (...values: string[]) => options.some((option) => values.includes(option));
    // Under find -exec, xargs or parallel the files come from the wrapper, so a program with no operand still gets them.
    const targets = operands.length > 0 || this.bulk > 0;
    if (FILE_DELETERS.has(name) || TREE_DELETERS.has(name)) {
      if (!targets) return;
      const recursive =
        TREE_DELETERS.has(name) || (name === "rm" && (has("--recursive") || shortCluster(options, "r") || shortCluster(options, "R")));
      if (recursive) {
        this.add(rmTargetsAreCritical(operands) ? "filesystem.rm-critical-target" : "filesystem.rm-recursive-force");
      } else if (this.bulk > 0 || operands.some((operand) => /[*?[]/.test(operand) && !/[$`]/.test(operand) && this.outsideStart(operand))) {
        // Once per file found (find -exec rm, xargs rm), or a glob over a directory outside the workspace (rm ~/work/*).
        this.add("filesystem.rm-recursive-force");
      }
      return;
    }
    if (SHREDDERS.has(name)) {
      if (targets) this.add("filesystem.destroy-data");
      return;
    }
    if (DISK_FORMATTER.test(name)) {
      this.add("storage.raw-device-write");
      return;
    }
    switch (name) {
      case "truncate": {
        // Only growing a file keeps its data: +SIZE, >SIZE (at least) and %SIZE (round up).
        let shrinks = false;
        args.forEach((arg, i) => {
          const cluster = /^-[co]*s(.*)$/.exec(arg);
          const size = longValue(arg, "--size", args, i) ?? (cluster ? cluster[1] || args[i + 1] : undefined);
          if (size !== undefined && !/^[+>%]/.test(size)) shrinks = true;
          if (/^-[co]*r/.test(arg) || /^--reference(?:=|$)/.test(arg)) shrinks = true;
        });
        if (shrinks && targets) this.add("filesystem.destroy-data");
        return;
      }
      case "fallocate":
        if (
          has("--punch-hole", "--dig-holes", "--collapse-range", "--zero-range") ||
          ["p", "d", "c", "z"].some((letter) => shortCluster(options, letter))
        ) {
          this.add("filesystem.destroy-data");
        }
        return;
      case "dd":
        // A device is storage.raw-device-write; a file is overwritten from the start.
        // A target built at run time is shell.unresolved-argument.
        if (args.some((arg) => /^of=/i.test(arg) && !/^\/dev\/|[$`]/.test(arg.slice(3)))) this.add("filesystem.destroy-data");
        return;
      case "sed": {
        // `sed -i d file` and `sed -i '1,$d' file` delete every line.
        const inPlace = options.some((option) => /^(?:-[A-Za-z]*i.*|--in-place(?:=.*)?)$/.test(option) && !option.startsWith("-e"));
        if (!inPlace) return;
        const scripts: string[] = [];
        args.forEach((arg, i) => {
          if (arg === "-e" || arg === "--expression") scripts.push(args[i + 1] ?? "");
          else if (arg.startsWith("--expression=")) scripts.push(arg.slice(13));
        });
        if (!scripts.length) {
          // The script is the first operand; BSD sed takes the backup suffix as a separate word (`-i ''`).
          const rest = args.filter((arg, i) => !(arg === "" && args[i - 1] === "-i"));
          const script = splitOptions(rest).operands[0];
          if (script !== undefined) scripts.push(script);
        }
        if (scripts.some((script) => /^\s*(?:(?:0|1)\s*,\s*\$\s*)?d\s*;?\s*$/.test(script))) this.add("filesystem.destroy-data");
        return;
      }
      case "tee":
        // Nothing to copy: every file named is emptied.
        if (this.stdinEmpty && !has("--append") && !shortCluster(options, "a") && operands.some((operand) => !operand.startsWith("/dev/"))) {
          this.add("filesystem.destroy-data");
        }
        return;
      case "cp":
      case "mv":
      case "install":
      case "ln":
      case "rsync": {
        const { destinations, sources } =
          name === "rsync" ? { destinations: operands.slice(-1), sources: operands.slice(0, -1) } : copyOperands(name, args);
        // `cp /dev/null file`, `install /dev/null file`, `ln -sf /dev/null file`: the file now holds nothing.
        const replaces = name !== "ln" || has("--force") || shortCluster(options, "f");
        if (replaces && sources.some((source) => EMPTY_SOURCE.test(source)) && destinations.some((dest) => !SAFE_DEVICE.test(dest))) {
          this.add("filesystem.destroy-data");
        }
        // `mv file /dev/null` discards the file.
        if (name === "mv" && sources.length && destinations.some((dest) => EMPTY_SOURCE.test(dest))) this.add("filesystem.destroy-data");
        return;
      }
      case "sgdisk":
        if (options.some((option) => /^(?:-[A-Za-y]*[Zz]|--zap(?:-all)?)$/.test(option))) this.add("storage.raw-device-write");
        return;
      case "nvme":
        if (["format", "sanitize"].includes(operands[0] ?? "")) this.add("storage.raw-device-write");
        return;
      case "hdparm":
        if (options.some((option) => /^--(?:security-erase|trim-sector-ranges)/.test(option))) this.add("storage.raw-device-write");
        return;
      case "git-filter-repo":
      case "bfg":
        this.add("git.rewrite-history");
        return;
      case "curl":
      case "wget":
      case "http":
      case "https":
      case "xh":
      case "xhs":
        if (httpDeletesRemote(name, args)) this.add("cloud.delete-resource");
        return;
      default:
        break;
    }
    if (SQL_CLIENTS.has(name)) {
      const text = [...args];
      for (const redirect of this.currentCommand?.redirects ?? []) {
        if (redirect.heredoc) text.push(redirect.heredoc.body);
        else if (redirect.op === "<<<" && redirect.target) text.push(redirect.target.value);
      }
      if (destructiveStatement(text.join("\n"))) this.add("database.destructive-ddl");
    }
    const cli = Object.hasOwn(DELETE_CLIS, name) ? DELETE_CLIS[name] : undefined;
    if (cli) this.cliEffects(name, cli, args);
  }

  /** Cloud, hosting, cluster and infrastructure CLIs: a destructive verb in the leading command words, or a deleting sync. */
  private cliEffects(name: string, cli: DeleteCli, args: string[]): void {
    const { options } = splitOptions(args);
    const has = (...values: string[]) => options.some((option) => values.includes(option));
    const path = commandPath(args, cli);
    const local = path.length > 0 && (cli.local ?? []).includes(path[0]);
    if (!local && path.some((word) => word.split(/[-_:.]/).some((part) => DESTRUCTIVE_VERBS.has(part)))) this.add(cli.rule);
    if (cli.syncDelete) {
      args.forEach((arg, i) => {
        const match = /^--(?:delete|remove)(?:-[a-z-]+)?(?:=(.*))?$/.exec(arg);
        if (!match) return;
        const value = match[1] ?? (/^(?:true|false|yes|no|0|1)$/i.test(args[i + 1] ?? "") ? args[i + 1] : "true");
        if (!/^(?:false|no|0)$/i.test(value)) this.add(cli.rule);
      });
      // `aws s3 cp /dev/null s3://b/k`, `--body /dev/null`: an object overwritten with nothing.
      if (args.some((arg) => EMPTY_SOURCE.test(arg.replace(/^[^=]*=/, "").replace(/^fileb?:\/\//, "")))) this.add(cli.rule);
      // gsutil rsync -d, rclone sync / bisync: files missing from the source are deleted at the destination.
      if (name === "gsutil" && path[0] === "rsync" && shortCluster(options, "d")) this.add(cli.rule);
      if (name === "rclone" && (path[0] === "sync" || path[0] === "bisync")) this.add(cli.rule);
    }
    switch (name) {
      case "kubectl":
      case "oc":
        if (path[0] === "drain" || (path[0] === "replace" && has("--force")) || (path[0] === "apply" && options.some((o) => /^--prune(?:=|$)/.test(o)))) {
          this.add(cli.rule);
        }
        break;
      case "terraform":
      case "tofu":
      case "terragrunt":
        // -replace destroys and recreates a resource; taint marks one for that on the next apply.
        if ((path[0] === "apply" && options.some((o) => /^-(?:replace|destroy)(?:=|$)/.test(o))) || path[0] === "taint") this.add(cli.rule);
        break;
      case "pulumi":
        if (path[0] === "down" || (path[0] === "up" && options.some((o) => /^--(?:target-)?replace(?:=|$)/.test(o)))) this.add(cli.rule);
        break;
      case "gh":
        // gh api -X DELETE repos/OWNER/REPO
        if (path[0] === "api" && httpMethod(args, ["-X", "--method"]) === "DELETE") this.add(cli.rule);
        break;
      default:
        break;
    }
  }

  /** True when a path, resolved against every directory the command may run in, is outside the start directory and /tmp. */
  private outsideStart(path: string): boolean {
    return this.cwds.some((cwd) => {
      const [root, first, second] = resolvePath(path, cwd).map((segment) => segment.toLowerCase());
      if (root === ".") return false;
      const temporary = root === "/" && (first === "tmp" || (first === "private" && second === "tmp") || (first === "var" && second === "folders"));
      return !temporary;
    });
  }

  /**
   * GNU parallel runs its command once per input, through a shell. The
   * command and the `:::` inputs are checked together as one command line;
   * with no command, each input is itself a command line.
   */
  private parallel(args: string[], depth: number): void {
    const rest = skipOptions(args, PARALLEL_VALUE_OPTIONS);
    const separator = rest.findIndex((arg) => /^:{3,4}\+?$/.test(arg));
    const commandWords = separator === -1 ? rest : rest.slice(0, separator);
    const inputs: string[] = [];
    let fromFiles = separator === -1 || args.some((arg) => arg === "-a" || arg.startsWith("--arg-file"));
    let kind = "";
    for (const arg of separator === -1 ? [] : rest.slice(separator)) {
      if (/^:{3,4}\+?$/.test(arg)) kind = arg.startsWith("::::") ? "files" : "args";
      else if (kind === "args") inputs.push(arg);
      else fromFiles = true;
    }
    this.bulk += 1;
    try {
      if (commandWords.length) this.nestedScript([...commandWords, ...inputs.map(shellQuote)].join(" "), depth + 1);
      else for (const input of inputs) this.nestedScript(input, depth + 1);
    } finally {
      this.bulk -= 1;
    }
    // Inputs read from standard input or a file: arguments the guard cannot see, or whole command lines.
    if (fromFiles) this.add(commandWords.length ? "shell.unresolved-argument" : "shell.piped-program");
  }

  /**
   * Checks the arguments of a program the guard does not unwrap for the name
   * of a program it may run (`caffeinate truncate -s 0 f`, `docker exec c rm -r /data`,
   * `npx wrangler delete`). Each such suffix is checked as its own command.
   */
  private scanArguments(name: string, args: string[], depth: number): void {
    // Programs with their own rules use words like `rm` and `delete` as subcommands; only a command after `--` runs.
    const ownRules = name === "git" || Object.hasOwn(DELETE_CLIS, name) || SQL_CLIENTS.has(name);
    const from = ownRules ? args.indexOf("--") + 1 : 0;
    if (ownRules && from === 0) return;
    this.scanning = true;
    try {
      args.forEach((arg, i) => {
        if (i < from) return;
        if (arg.startsWith("-") || arg.includes("=")) return;
        const word = basename(arg);
        if (!isScannedProgram(word)) return;
        // `git rm -r dir`, `pnpm rm -r pkg`: a subcommand that shares a program's name.
        if (i === 0 && SUBCOMMAND_PROGRAMS.has(name)) return;
        this.argv(args.slice(i), depth + 1);
      });
    } finally {
      this.scanning = false;
    }
  }

  private git(args: string[], depth: number): void {
    const parsed = parseGit(args);
    if (parsed.launcher) this.add("shell.program-launcher-option");
    // Check pager and editor commands given with -c, so their own rules apply too.
    for (const value of parsed.configCommands) this.nestedScript(value, depth + 1);
    const sub = parsed.subcommand;
    const rest = parsed.rest;
    const { options, operands } = splitOptions(rest);
    const has = (...values: string[]) => options.some((option) => values.includes(option));
    switch (sub) {
      case "reset":
        if (has("--hard")) this.add("git.discard-worktree");
        break;
      case "rm":
        // Without --cached, a forced removal deletes uncommitted changes.
        if ((has("--force") || shortCluster(options, "f")) && !has("--cached")) this.add("git.discard-worktree");
        break;
      case "switch":
        if (has("--discard-changes", "--force") || shortCluster(options, "f")) this.add("git.discard-worktree");
        break;
      case "worktree":
        if (operands[0] === "remove" && (has("--force") || shortCluster(options, "f"))) this.add("git.discard-worktree");
        break;
      case "update-ref":
        if (has("-d", "--delete")) this.add("git.rewrite-history");
        break;
      case "filter-repo":
        this.add("git.rewrite-history");
        break;
      case "reflog":
        // `reflog expire --expire=now` and `reflog delete` drop the only record of rewritten or deleted commits.
        if (operands[0] === "delete" || (operands[0] === "expire" && rest.some((arg, i) => /^--expire(?:-unreachable)?(?:=|$)/.test(arg) && /^(?:--[a-z-]+=)?(?:now|all)$/i.test(arg.includes("=") ? arg : rest[i + 1] ?? "")))) {
          this.add("git.rewrite-history");
        }
        break;
      case "gc":
        if (rest.some((arg, i) => /^--prune(?:=|$)/.test(arg) && /^(?:--prune=)?(?:now|all)$/i.test(arg.includes("=") ? arg : rest[i + 1] ?? ""))) {
          this.add("git.rewrite-history");
        }
        break;
      case "prune":
        this.add("git.rewrite-history");
        break;
      case "clean":
        if (has("--force") || shortCluster(options, "f")) this.add("git.discard-worktree");
        break;
      case "checkout":
        // `git checkout -- f`, `git checkout HEAD -- f`, `git checkout .` and `-f` overwrite uncommitted changes.
        if (rest.includes("--") || operands.includes(".") || has("--force") || shortCluster(options, "f")) this.add("git.discard-worktree");
        break;
      case "restore":
        this.add("git.discard-worktree");
        break;
      case "branch":
        if (
          shortCluster(options, "D") ||
          shortCluster(options, "M") ||
          shortCluster(options, "C") ||
          ((has("--delete") || shortCluster(options, "d")) && (has("--force") || shortCluster(options, "f")))
        ) {
          this.add("git.discard-worktree");
        }
        break;
      case "stash":
        if (operands[0] === "clear" || operands[0] === "drop") this.add("git.discard-worktree");
        break;
      case "push":
        if (
          has("--force") ||
          options.some((option) => option.startsWith("--force=")) ||
          shortCluster(options, "f") ||
          operands.some((operand) => operand.startsWith("+")) ||
          // Deleting remote branches: --delete, -d, --mirror, --prune, or an empty source (`origin :main`).
          has("--delete", "--mirror", "--prune") ||
          shortCluster(options, "d") ||
          operands.slice(1).some((operand) => operand.startsWith(":"))
        ) {
          this.add("git.rewrite-remote");
        }
        if (options.some((option) => /^--(?:receive-pack|exec)(?:=|$)/.test(option))) {
          this.add("shell.program-launcher-option");
        }
        break;
      case "fetch":
      case "pull":
      case "ls-remote":
      case "archive":
      case "clone":
        if (options.some((option) => /^--(?:upload-pack|exec)(?:=|$)/.test(option)) || (sub === "clone" && has("-u"))) {
          this.add("shell.program-launcher-option");
        }
        break;
      case "grep":
        if (optionsOutsideValues(rest, GIT_GREP_VALUE_OPTIONS).some((option) => /^(?:-O.*|--open-files-in-pager(?:=.*)?)$/.test(option))) {
          this.add("shell.program-launcher-option");
        }
        break;
      case "config": {
        const positional = operandsAfterValues(rest, GIT_CONFIG_VALUE_OPTIONS).filter(
          (operand) => !["set", "add", "replace-all"].includes(operand),
        );
        const unsetting = options.some((option) => /^--(?:unset|unset-all|get|get-all|get-regexp|list|remove-section)/.test(option));
        const key = positional[0]?.toLowerCase() ?? "";
        const value = positional[1] ?? "";
        if (
          !unsetting &&
          positional.length >= 2 &&
          (GIT_EXEC_CONFIG_KEY.test(key) || (/^submodule\..+\.update$/.test(key) && value.startsWith("!")))
        ) {
          this.add("shell.program-launcher-option");
        }
        break;
      }
      case "rebase":
        rest.forEach((arg, i) => {
          const value = arg === "-x" ? rest[i + 1] : /^-x./.test(arg) ? arg.slice(2) : longValue(arg, "--exec", rest, i);
          if (value !== undefined) this.nestedScript(value, depth + 1);
        });
        break;
      case "difftool":
        rest.forEach((arg, i) => {
          const value = arg === "-x" ? rest[i + 1] : /^-x./.test(arg) ? arg.slice(2) : longValue(arg, "--extcmd", rest, i);
          if (value !== undefined) this.nestedScript(value, depth + 1);
        });
        break;
      case "submodule": {
        const at = rest.indexOf("foreach");
        if (at !== -1) {
          const command = skipOptions(rest.slice(at + 1), new Set());
          this.nestedScript(command.join(" "), depth + 1);
        }
        break;
      }
      case "bisect":
        if (rest[0] === "run") this.argv(rest.slice(1), depth + 1);
        break;
      case "filter-branch":
        this.add("git.rewrite-history");
        this.add("shell.program-launcher-option");
        break;
      default:
        break;
    }
  }
}

const GIT_CONFIG_VALUE_OPTIONS = new Set(["-f", "--file", "--blob", "--type", "-t", "--default", "--comment", "--value"]);

/** Operands of a command, skipping the values of value-taking options. */
function operandsAfterValues(args: string[], takesValue: Set<string>): string[] {
  const operands: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("-") && arg !== "-") {
      if (takesValue.has(arg)) i += 1;
      continue;
    }
    operands.push(arg);
  }
  return operands;
}

/** Options that take a value, per interpreter, so the value is not read as the script file. */
const INTERPRETER_VALUE_OPTIONS: Array<[RegExp, Set<string>]> = [
  [/^python|^pypy/, new Set(["-W", "-X", "-Q"])],
  [/^(?:node|nodejs|bun)$/, new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions", "--input-type", "--env-file"])],
  [/^perl$/, new Set(["-I", "-x"])],
  [/^ruby$/, new Set(["-r", "-I", "-C", "-E", "--encoding"])],
  [/^php$/, new Set(["-d", "-c", "-z"])],
];

/**
 * Finds what an interpreter runs: inline code (-c, -e, -r, --eval), a script
 * file (the first operand, whose later words are its data), or a program read
 * from standard input (no script, or `-`).
 */
function interpreterProgram(name: string, args: string[]): { code: string[]; scriptFile?: number; stdinProgram: boolean } {
  const code: string[] = [];
  const takesValue = INTERPRETER_VALUE_OPTIONS.find(([pattern]) => pattern.test(name))?.[1] ?? new Set<string>();
  const isCode = (arg: string): boolean => {
    if (/^python|^pypy/.test(name)) return /^-[A-Za-z]*c$/.test(arg);
    if (name === "perl") return /^-[A-Za-z]*[eE]$/.test(arg);
    if (name === "ruby") return /^-[A-Za-z]*e$/.test(arg);
    if (name === "php") return arg === "-r";
    if (name === "osascript") return arg === "-e";
    return ["-e", "--eval", "-p", "--print"].includes(arg);
  };
  // `deno eval CODE`; `deno run FILE` runs a file.
  if (name === "deno") {
    const at = args.indexOf("eval");
    return at === -1 ? { code, stdinProgram: false } : { code: args.slice(at + 1), stdinProgram: false };
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (isCode(arg)) {
      if (args[i + 1] !== undefined) code.push(args[i + 1]);
      i += 1;
      continue;
    }
    const eq = /^(--(?:eval|print))=(.*)$/s.exec(arg);
    if (eq) {
      code.push(eq[2]);
      continue;
    }
    // perl -MFile::Path=rmtree imports a function into the inline code.
    if (name === "perl" && /^-[Mm]/.test(arg)) {
      code.push(arg);
      continue;
    }
    if (/^python|^pypy/.test(name) && arg === "-m") return { code, stdinProgram: false };
    if (arg === "--") {
      return code.length || args[i + 1] === undefined ? { code, stdinProgram: !code.length } : { code, scriptFile: i + 1, stdinProgram: false };
    }
    if (arg === "-") return { code, stdinProgram: !code.length };
    if (takesValue.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return code.length ? { code, stdinProgram: false } : { code, scriptFile: i, stdinProgram: false };
  }
  return { code, stdinProgram: !code.length };
}

const SSH_VALUE_OPTIONS = new Set([
  "-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-Q", "-R", "-S", "-W", "-w",
]);
const PARALLEL_VALUE_OPTIONS = new Set([
  "-j", "--jobs", "-P", "--max-procs", "-S", "--sshlogin", "--slf", "--sshloginfile", "-n", "--max-args", "-N", "-I", "-C",
  "--colsep", "-d", "--delimiter", "-a", "--arg-file", "-E", "--results", "--res", "--joblog", "--tmpdir", "--delay",
  "--timeout", "--retries", "-L", "--max-lines", "-s", "--max-chars", "--workdir", "--wd", "--tagstring", "--basefile",
  "--return", "--memfree", "--load", "--nice", "--halt", "--env", "--rpl", "--shebang-wrap",
]);

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The leading command words of a CLI (`s3api delete-bucket`), skipping global options and their values. */
function commandPath(args: string[], cli: DeleteCli): string[] {
  const path: string[] = [];
  for (let i = 0; i < args.length && path.length < cli.depth; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg.startsWith("-")) {
      const global = cli.values?.includes(arg.split("=")[0]);
      if (global && !arg.includes("=")) i += 1;
      // Past the first command word, other options belong to the subcommand, and what follows them is their values.
      if (!global && path.length) break;
      continue;
    }
    if (!/^[A-Za-z][A-Za-z0-9]*(?:[-_:.][A-Za-z0-9]+)*$/.test(arg)) break;
    path.push(arg.toLowerCase());
    // `instances describe delete-worker`: what follows a read or other non-destructive verb is a resource name.
    if (TERMINAL_VERBS.has(arg.toLowerCase().split(/[-_:.]/)[0])) break;
  }
  return path;
}

/** The value of an HTTP method option (`-X DELETE`, `-XDELETE`, `--request=DELETE`), upper-cased. */
function httpMethod(args: string[], names: string[]): string | undefined {
  let method: string | undefined;
  args.forEach((arg, i) => {
    for (const name of names) {
      if (arg === name) method = args[i + 1];
      else if (name.startsWith("--") && arg.startsWith(`${name}=`)) method = arg.slice(name.length + 1);
      else if (!name.startsWith("--") && arg.startsWith(name) && arg.length > name.length) method = arg.slice(name.length);
    }
  });
  return method?.toUpperCase();
}

/** True for an HTTP DELETE request to anything other than the local machine. */
function httpDeletesRemote(name: string, args: string[]): boolean {
  const { operands } = splitOptions(args);
  if (name === "curl") {
    if (httpMethod(args, ["-X", "--request"]) !== "DELETE") return false;
  } else if (name === "wget") {
    if (httpMethod(args, ["--method"]) !== "DELETE") return false;
  } else if (operands[0]?.toUpperCase() !== "DELETE") {
    // httpie and xh: `http DELETE example.com/x`
    return false;
  }
  // Words that look like a URL or host (option values such as headers do not).
  const urls = args
    .map((arg) => arg.replace(/^--url=/, ""))
    .filter((arg) => /^(?:[a-z][a-z0-9+.-]*:\/\/|localhost\b|\[|[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]|$)|[\w-]+:\d+)/i.test(arg));
  return !urls.length || urls.some((url) => !LOCAL_URL.test(url));
}

function truncatesFile(redirect: ShellRedirect): boolean {
  const target = redirect.target?.value;
  if (!target || !/^(?:>|>\||&>|>&)$/.test(redirect.op)) return false;
  if (redirect.op === ">&" && /^(?:\d+-?|-)$/.test(target)) return false;
  return !target.startsWith("/dev/") && !/^[<>]\(/.test(target);
}

/** Filters that copy standard input to standard output when no file is named. */
const STDIN_FILTERS = new Set(["cat", "tac", "tee", "sort", "uniq", "head", "tail", "cut", "nl", "rev", "base64", "tr"]);

/**
 * True when a command writes nothing to standard output, so redirecting it
 * to a file only empties the file: no command at all (`> f`), `:`/`true`,
 * `echo -n`, `printf ''`, `cat /dev/null`, or a filter with empty input.
 */
function producesNothing(command: ShellCommand, argv: string[], effective: ArgvResult, stdinEmpty: boolean): boolean {
  if (command.groupRedirect || command.casePattern) return false;
  const first = argv.findIndex((word) => !isAssignment(word));
  if (first === -1) return true;
  if (effective.runner === undefined) return basename(argv[first]) === "exec" && first === argv.length - 1;
  if (effective.runnerIndex === undefined) return false;
  const name = effective.runner;
  const args = argv.slice(effective.runnerIndex + 1);
  const { operands } = splitOptions(args);
  switch (name) {
    case ":":
    case "true":
    case "false":
      return true;
    case "echo":
      return operands.every((operand) => operand === "");
    case "printf":
      return args.length > 0 && /^(?:%[sb])?$/.test(args[0]) && args.slice(1).every((arg) => arg === "");
    default:
      break;
  }
  if (!STDIN_FILTERS.has(name)) return false;
  if (name === "cat" && operands.length && operands.every((operand) => operand === "/dev/null")) return true;
  const files = name === "tr" ? [] : operands.filter((operand) => operand !== "-");
  return stdinEmpty && !files.length;
}

function parseFailureRule(error: unknown): RuleId {
  return error instanceof ShellParseError && /nesting/.test(error.message) ? "shell.excessive-nesting" : "shell.unparsed-command";
}

function skipOptions(args: string[], takesValue: Set<string>): string[] {
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === "--") return args.slice(i + 1);
    if (!arg.startsWith("-") || arg === "-") break;
    i += takesValue.has(arg) ? 2 : 1;
  }
  return args.slice(i);
}

/** Splits `git [global options] <subcommand> [args]` and flags global options that run programs. */
function parseGit(args: string[]): { subcommand?: string; rest: string[]; launcher: boolean; configCommands: string[] } {
  let launcher = false;
  const configCommands: string[] = [];
  const config = (pair: string) => {
    if (!gitConfigPairIsSafe(pair)) launcher = true;
    const eq = pair.indexOf("=");
    if (eq !== -1 && /^(?:core\.(?:pager|editor)|pager\..+|sequence\.editor)$/i.test(pair.slice(0, eq))) {
      configCommands.push(pair.slice(eq + 1));
    }
  };
  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === "-c") {
      config(args[i + 1] ?? "");
      i += 2;
    } else if (arg.startsWith("-c") && arg.length > 2) {
      config(arg.slice(2));
      i += 1;
    } else if (arg === "--config-env" || arg.startsWith("--config-env=")) {
      launcher = true;
      i += arg === "--config-env" ? 2 : 1;
    } else if (arg.startsWith("--exec-path=")) {
      launcher = true;
      i += 1;
    } else if (["-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix"].includes(arg)) {
      i += 2;
    } else if (arg.startsWith("-")) {
      i += 1;
    } else {
      break;
    }
  }
  return { subcommand: args[i]?.toLowerCase(), rest: args.slice(i + 1), launcher, configCommands };
}

function gitConfigPairIsSafe(pair: string): boolean {
  const eq = pair.indexOf("=");
  const key = (eq === -1 ? pair : pair.slice(0, eq)).toLowerCase();
  if (GIT_SAFE_CONFIG_KEY.test(key)) return true;
  // A pager setting is safe when it names a plain pager (or turns paging on or off).
  if (eq !== -1 && (key === "core.pager" || /^pager\.[a-z0-9-]+$/.test(key))) return pagerIsPlain(pair.slice(eq + 1));
  return false;
}

/** Blanks out the given [start, end) spans, keeping newlines so line structure is preserved. */
function maskSpans(text: string, spans: Array<[number, number]>): string {
  const units = text.split("");
  for (const [start, end] of spans) {
    for (let i = Math.max(0, start); i < Math.min(units.length, end); i += 1) {
      if (units[i] !== "\n") units[i] = " ";
    }
  }
  return units.join("");
}

function pickRule(findings: Set<RuleId>): RuleId | undefined {
  const ordered = RULE_ORDER.filter((id) => findings.has(id));
  return ordered.find((id) => RULE_INFO[id].severity === "critical") ?? ordered[0];
}

/** Checks a raw command line and returns every rule it matches. */
function findRules(command: string): Set<RuleId> {
  const analysis = new Analysis(command);
  let parsed = false;
  try {
    analysis.script(parseShell(command), 0, true);
    parsed = true;
  } catch (error) {
    // A line the guard cannot parse is not allowed: bash may still run the part before the error.
    analysis.add(parseFailureRule(error));
  }
  // Pattern rules always run. Plain-text arguments are hidden from them only
  // when the whole line parsed and every command in it is text-only.
  const visible = parsed && analysis.allTextOnly ? maskSpans(command, analysis.maskable) : command;
  for (const text of [visible, ...analysis.extraTexts].map(patternText)) {
    for (const rule of PATTERN_RULES) if (rule.matches(text)) analysis.add(rule.id);
  }
  return analysis.findings;
}

export function shellCommandFromToolCall(
  toolName: string,
  input: unknown,
): string | null | undefined {
  if (!SHELL_TOOL_NAMES.has(toolName.toLowerCase())) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "script"]) {
    if (typeof record[key] === "string" && record[key].trim()) return record[key];
  }
  return null;
}

export function classifyShellToolCall(toolName: string, input: unknown): CommandGuardDecision {
  const raw = shellCommandFromToolCall(toolName, input);
  if (raw === undefined) return { decision: "allow" };
  if (raw === null) {
    return {
      decision: "block",
      rule_id: "shell.malformed-command",
      reason: "Shell tools must provide a non-empty command, cmd, or script string.",
      severity: "high",
    };
  }
  const match = pickRule(findRules(raw.trim()));
  if (!match) return { decision: "allow" };
  const info = RULE_INFO[match];
  return { decision: "block", rule_id: match, reason: info.reason, severity: info.severity };
}

export function commandGuardBlockMessage(decision: Exclude<CommandGuardDecision, { decision: "allow" }>): string {
  return `Blocked by Orchestra command guard [${decision.rule_id}]: ${decision.reason} Review and run this command manually if the destructive action is intentional.`;
}

export function enforceShellToolCall(toolName: string, input: unknown): void {
  const decision = classifyShellToolCall(toolName, input);
  if (decision.decision === "block") throw new Error(commandGuardBlockMessage(decision));
}

export function piCommandGuardExtension(pi: ExtensionAPI): void {
  pi.on("tool_call", (event) => {
    const decision = classifyShellToolCall(event.toolName, event.input);
    if (decision.decision === "block") {
      return { block: true, reason: commandGuardBlockMessage(decision) };
    }
  });
}
