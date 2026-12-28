/**
 * One-time operator approvals for spend-adjacent benchmark requests
 * (`~/.understudy/spend-approvals.json`).
 *
 * The trust posture (src/config/trust.ts) is the standing consent: at
 * `bounded_experiments`+ spend-adjacent requests proceed. Below it, the
 * operator can still approve ONE specific request without raising the
 * posture: the guard records the blocked request as pending, the operator
 * answers an interactive prompt (`understudy trust approve-spend`, terminal
 * only), and that issues a single-use, short-lived approval bound to the
 * digest of that exact request. The guard consumes the approval when the
 * identical request is made again. Tool arguments never carry consent.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { globalConfigDir } from "./paths.js";

export const SPEND_APPROVALS_SCHEMA = "understudy.spend_approvals.v1";

/** How long an issued approval stays usable. */
export const SPEND_APPROVAL_TTL_MS = 15 * 60 * 1000;
/** Pending requests older than this are dropped. */
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING = 20;
/** How long to wait for the file lock, and when a left-over lock counts as stale. */
const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 30_000;

export type PendingSpendRequest = {
  digest: string;
  tool: string;
  summary: string;
  requested_at: string;
};

export type SpendApproval = {
  token: string;
  digest: string;
  tool: string;
  issued_at: string;
  expires_at: string;
};

type SpendApprovalsFile = {
  schema_version: typeof SPEND_APPROVALS_SCHEMA;
  pending: PendingSpendRequest[];
  approvals: SpendApproval[];
};

type Obj = Record<string, unknown>;
const asObject = (value: unknown): Obj =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {};

/** `UNDERSTUDY_SPEND_APPROVALS_FILE` overrides for tests/sandboxes; default is the global config dir. */
export function spendApprovalsPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.UNDERSTUDY_SPEND_APPROVALS_FILE?.trim();
  return override ? override : join(globalConfigDir(), "spend-approvals.json");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Obj)
        .sort()
        .map((key) => [key, canonical((value as Obj)[key])]),
    );
  }
  return value;
}

/** Stable digest of one request: tool name plus arguments with sorted keys. */
export function spendRequestDigest(tool: string, args: Obj): string {
  return createHash("sha256").update(JSON.stringify(canonical({ tool, args }))).digest("hex");
}

function readFile(env: NodeJS.ProcessEnv, now: Date): SpendApprovalsFile {
  let parsed: Obj = {};
  try {
    parsed = asObject(JSON.parse(readFileSync(spendApprovalsPath(env), "utf8")));
  } catch {
    /* missing or unreadable: no pending requests, no approvals */
  }
  if (parsed.schema_version !== SPEND_APPROVALS_SCHEMA) parsed = {};
  const t = now.getTime();
  const pending = (Array.isArray(parsed.pending) ? parsed.pending : [])
    .map(asObject)
    .filter(
      (p) =>
        typeof p.digest === "string" &&
        typeof p.tool === "string" &&
        typeof p.summary === "string" &&
        typeof p.requested_at === "string" &&
        t - Date.parse(p.requested_at) < PENDING_TTL_MS,
    ) as unknown as PendingSpendRequest[];
  const approvals = (Array.isArray(parsed.approvals) ? parsed.approvals : [])
    .map(asObject)
    .filter(
      (a) =>
        typeof a.token === "string" &&
        typeof a.digest === "string" &&
        typeof a.tool === "string" &&
        typeof a.issued_at === "string" &&
        typeof a.expires_at === "string" &&
        Date.parse(a.expires_at) > t,
    ) as unknown as SpendApproval[];
  return { schema_version: SPEND_APPROVALS_SCHEMA, pending, approvals };
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Run one read-modify-write of the approvals file under an exclusive lock
 * file, so concurrent processes cannot both use one approval or undo each
 * other's writes.
 */
function withLock<T>(env: NodeJS.ProcessEnv, fn: () => T): T {
  const lock = `${spendApprovalsPath(env)}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
      } catch {
        /* lock released meanwhile */
      }
      if (Date.now() > deadline) throw new Error(`spend approvals file is locked (${lock})`);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

function writeFile(file: SpendApprovalsFile, env: NodeJS.ProcessEnv): void {
  const path = spendApprovalsPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * Record a blocked request so the operator can review it with
 * `understudy trust approve-spend`. Newest first; a repeat of the same
 * request moves to the front instead of duplicating.
 */
export function recordPendingSpendRequest(
  tool: string,
  args: Obj,
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): PendingSpendRequest {
  const at = now();
  const digest = spendRequestDigest(tool, args);
  // The full request, never truncated: the operator approves what they see.
  const entry: PendingSpendRequest = {
    digest,
    tool,
    summary: `${tool} ${JSON.stringify(canonical(args))}`,
    requested_at: at.toISOString(),
  };
  return withLock(env, () => {
    const file = readFile(env, at);
    file.pending = [entry, ...file.pending.filter((p) => p.digest !== digest)].slice(0, MAX_PENDING);
    writeFile(file, env);
    return entry;
  });
}

/** Pending requests, newest first. */
export function listPendingSpendRequests(
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): PendingSpendRequest[] {
  return readFile(env, now()).pending;
}

/**
 * Issue a single-use approval for one pending request. Called only from the
 * interactive operator prompt; removes the request from the pending list.
 */
export function issueSpendApproval(
  digest: string,
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): SpendApproval {
  const at = now();
  return withLock(env, () => {
    const file = readFile(env, at);
    const pending = file.pending.find((p) => p.digest === digest);
    if (!pending) throw new Error("no pending spend request with that id");
    const approval: SpendApproval = {
      token: randomBytes(16).toString("hex"),
      digest,
      tool: pending.tool,
      issued_at: at.toISOString(),
      expires_at: new Date(at.getTime() + SPEND_APPROVAL_TTL_MS).toISOString(),
    };
    file.pending = file.pending.filter((p) => p.digest !== digest);
    file.approvals = [...file.approvals.filter((a) => a.digest !== digest), approval];
    writeFile(file, env);
    return approval;
  });
}

/** The unexpired approval for this exact request, if any (does not consume it). */
export function findSpendApproval(
  tool: string,
  args: Obj,
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): SpendApproval | null {
  const digest = spendRequestDigest(tool, args);
  return readFile(env, now()).approvals.find((a) => a.digest === digest && a.tool === tool) ?? null;
}

/** Use up the approval for this exact request. Returns it, or null when none is left. */
export function consumeSpendApproval(
  tool: string,
  args: Obj,
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): SpendApproval | null {
  const digest = spendRequestDigest(tool, args);
  return withLock(env, () => {
    const file = readFile(env, now());
    const approval = file.approvals.find((a) => a.digest === digest && a.tool === tool) ?? null;
    if (!approval) return null;
    file.approvals = file.approvals.filter((a) => a.token !== approval.token);
    writeFile(file, env);
    return approval;
  });
}

/**
 * Put back an approval whose call failed before it changed anything (for
 * example a request the queue rejected), so the operator's approval is not
 * lost. It keeps its original expiry.
 */
export function restoreSpendApproval(
  approval: SpendApproval,
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): void {
  withLock(env, () => {
    const file = readFile(env, now());
    if (Date.parse(approval.expires_at) <= now().getTime()) return;
    file.approvals = [...file.approvals.filter((a) => a.token !== approval.token), approval];
    writeFile(file, env);
  });
}
