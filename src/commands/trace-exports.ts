import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Command } from "commander";
import kleur from "kleur";
import { z } from "zod";

import {
  exportCapturesByRequestIds,
  isBatchFatalError,
  resolveBatchOutputDirectory,
  writePrivateText,
  type CaptureBatchExportSummary,
} from "./captures.js";
import { request, UnderstudyApiError } from "../internal/http.js";
import { isJsonMode, runAction } from "../internal/output.js";
import { acquireEvalBuildLease } from "../evals/build-state.js";
import {
  resolveProjectRef,
  resolveWorkloadScope,
  type OrgScopeOptions,
} from "../internal/projects.js";
import { resolveWorkload } from "../internal/workloads.js";
import {
  DEFAULT_WORKLOAD_TRACE_CONCURRENCY,
  DEFAULT_WORKLOAD_TRACE_RETRIES,
  exportWorkloadTraceWindow,
  MAX_WORKLOAD_TRACE_CONCURRENCY,
  MAX_WORKLOAD_TRACE_RETRIES,
  resolveWorkloadTraceWindow,
} from "../workload-trace-export.js";

const TRACE_EXPORT_SCHEMA = "understudy.trace_export.v1";
const DEFAULT_EXPORT_CONCURRENCY = 4;
const MAX_EXPORT_CONCURRENCY = 16;
const DEFAULT_EXPORT_RETRIES = 2;
const MAX_EXPORT_RETRIES = 5;
const MAX_BATCH_TRACE_IDS = 100_000;
const MAX_TRACE_REQUEST_IDS = 100_000;

// Subset of the organization request-log trace page this command reads.
const TraceCallSchema = z.object({
  request_id: z.string(),
  project_id: z.string(),
  workload_id: z.string(),
  // "expected" calls have a stored capture; "disabled" calls ran with capture
  // off or were sampled out; "unknown" calls cannot be confirmed either way.
  capture_state: z.string().optional(),
}).passthrough();
const TraceRequestPageSchema = z.object({
  org_id: z.string().optional(),
  trace_id: z.string(),
  snapshot_watermark: z.string().optional(),
  groups: z.array(z.object({ calls: z.array(TraceCallSchema) }).passthrough()),
  next_cursor: z.string().nullable(),
}).passthrough();
const MAX_TRACE_PAGES = 2_000;

interface TraceRequests {
  /** Calls with a stored capture to download. */
  requestIds: string[];
  /** Calls in scope whose capture is off or cannot be confirmed; never downloaded. */
  notCaptured: Array<{ request_id: string; capture_state: string }>;
  workloadIdByRequest: Map<string, string>;
  projectIds: Set<string>;
}

interface TraceFilter {
  workloadId?: string;
  projectId?: string;
}

interface TraceExportOpts extends OrgScopeOptions {
  workload?: string;
  out: string;
  traceIdsFile?: string;
  date?: string;
  last?: string;
  includePayload?: boolean;
  yes?: boolean;
  concurrency?: string;
  retries?: string;
  resume?: boolean;
}

interface TraceExportResult {
  traceId: string;
  status: "written" | "partial" | "failed";
  requestCount: number;
  notCapturedCount?: number;
  batch?: CaptureBatchExportSummary;
  outputDirectory?: string;
}

export function registerHostedTraceExportCommand(traces: Command): void {
  traces.command("export [trace-id]")
    .description("Export explicit hosted traces or one workload day privately.")
    .requiredOption("--out <directory>", "Private output directory.")
    .option("--trace-ids-file <path>", "Batch export: one explicit trace id per line.")
    .option("--date <YYYY-MM-DD>", "Workload mode: one complete UTC calendar day.")
    .option("--last <duration>", "Workload mode: rolling window (currently exactly 1d).")
    .option("--workload <name-or-id>", "Workload name or id (required for workload-day export).")
    .option("--org <id>", "Org id to use (default: local config or only org in credentials).")
    .option("--project-id <id>", "Optional: limit the export to this project id (older setups and shared names).")
    .option("--project <slug>", "Optional: limit the export to this project (older setups and shared names).")
    .option("--concurrency <n>", `Capture-fetch concurrency, max ${MAX_EXPORT_CONCURRENCY}.`, String(DEFAULT_EXPORT_CONCURRENCY))
    .option("--retries <n>", `Retries for transient lookup or capture failures, max ${MAX_EXPORT_RETRIES}.`, String(DEFAULT_EXPORT_RETRIES))
    .option("--no-resume", "Explicit trace mode: re-download capture files that already exist.")
    .option("--include-payload", "Write full captures, including prompt/completion payloads.")
    .option("--yes", "Confirm full payload export without prompting.")
    .action(async function (this: Command, traceId: string | undefined, opts: TraceExportOpts) {
      await runAction(this, () => runTraceExport(this, traceId, opts));
    });
}

async function runTraceExport(
  cmd: Command,
  traceIdInput: string | undefined,
  opts: TraceExportOpts,
): Promise<void> {
  const traceId = traceIdInput?.trim();
  const traceIdsFile = opts.traceIdsFile?.trim();
  if (traceId && traceIdsFile) {
    throw new Error(
      "Provide only one of <trace-id> or --trace-ids-file <path>.",
    );
  }
  if (!traceId && !traceIdsFile) {
    await runWorkloadTraceExport(cmd, opts);
    return;
  }
  if (opts.date !== undefined || opts.last !== undefined) {
    throw new Error("--date and --last are only valid for workload-day export without explicit trace ids.");
  }
  if (traceId) validateTraceId(traceId);
  if (opts.includePayload && !opts.yes) {
    throw new Error(
      "Full trace export may contain prompts/completions. Re-run with --include-payload --yes to write it to files.",
    );
  }

  const concurrency = parseBoundedInteger(
    opts.concurrency,
    "--concurrency",
    1,
    MAX_EXPORT_CONCURRENCY,
    DEFAULT_EXPORT_CONCURRENCY,
  );
  const retries = parseBoundedInteger(
    opts.retries,
    "--retries",
    0,
    MAX_EXPORT_RETRIES,
    DEFAULT_EXPORT_RETRIES,
  );
  const requested = traceIdsFile
    ? readTraceIds(traceIdsFile)
    : { traceIds: [traceId!], inputCount: 1 };
  const scope = resolveWorkloadScope(opts);
  const { auth } = scope;
  const workload = opts.workload
    ? await resolveWorkload(scope, opts.workload)
    : null;
  const filter: TraceFilter = workload
    ? { workloadId: workload.id }
    : scope.project ? { projectId: (await resolveProjectRef(auth, scope.project)).id } : {};
  const outputDirectory = resolveBatchOutputDirectory(opts.out);
  const failureManifest = join(outputDirectory, "failed-trace-ids.txt");
  const results: TraceExportResult[] = [];
  const batchMode = Boolean(traceIdsFile);

  for (const selectedTraceId of requested.traceIds) {
    try {
      const trace = await fetchTraceRequestIdsWithRetry(
        auth.orgId,
        selectedTraceId,
        filter,
        retries,
      );
      const { requestIds } = trace;
      const traceOutputDirectory = batchMode
        ? join(outputDirectory, traceDirectoryName(selectedTraceId))
        : outputDirectory;
      const batch = requestIds.length === 0
        ? emptyBatch(traceOutputDirectory, Boolean(opts.includePayload))
        : await exportCapturesByRequestIds({
        requestIds,
        inputCount: requestIds.length,
        outputDirectory: traceOutputDirectory,
        includePayload: Boolean(opts.includePayload),
        concurrency,
        retries,
        resume: opts.resume !== false,
        orgId: auth.orgId,
        workloadId: workload?.id,
        workloadIdByRequest: trace.workloadIdByRequest,
        onProgress: isJsonMode(cmd)
          ? undefined
          : (completed, total) => {
            if (completed % 100 === 0) {
              process.stderr.write(
                `Exported ${completed}/${total} captures for trace ${selectedTraceId}...\n`,
              );
            }
          },
      });
      writeTraceManifest(
        traceOutputDirectory,
        selectedTraceId,
        workload?.project_id ?? filter.projectId ?? (trace.projectIds.size === 1 ? [...trace.projectIds][0]! : null),
        workload?.id,
        requestIds,
        trace.notCaptured,
        batch,
      );
      results.push({
        traceId: selectedTraceId,
        status: batch.failed === 0 ? "written" : "partial",
        requestCount: requestIds.length,
        notCapturedCount: trace.notCaptured.length,
        batch,
        outputDirectory: traceOutputDirectory,
      });
    } catch (error) {
      if (isBatchFatalError(error) || !batchMode) throw error;
      results.push({
        traceId: selectedTraceId,
        status: "failed",
        requestCount: 0,
      });
    }
  }

  const complete = results.filter((result) => result.status === "written").length;
  const partial = results.filter((result) => result.status === "partial").length;
  const failed = results.filter((result) => result.status === "failed").length;
  const retryTraceIds = results
    .filter((result) => result.status !== "written")
    .map((result) => result.traceId);
  const requestCount = results.reduce(
    (sum, result) => sum + result.requestCount,
    0,
  );
  const capturesWritten = results.reduce(
    (sum, result) => sum + (result.batch?.written ?? 0),
    0,
  );
  const capturesSkipped = results.reduce(
    (sum, result) => sum + (result.batch?.skipped ?? 0),
    0,
  );
  const capturesFailed = results.reduce(
    (sum, result) => sum + (result.batch?.failed ?? 0),
    0,
  );
  const notCaptured = results.reduce(
    (sum, result) => sum + (result.notCapturedCount ?? 0),
    0,
  );
  writePrivateText(
    failureManifest,
    retryTraceIds.length > 0 ? `${retryTraceIds.join("\n")}\n` : "",
  );

  const payload = {
    ok: retryTraceIds.length === 0,
    input_count: requested.inputCount,
    unique_count: requested.traceIds.length,
    complete,
    partial,
    failed,
    request_count: requestCount,
    captures_written: capturesWritten,
    captures_skipped: capturesSkipped,
    captures_failed: capturesFailed,
    // Calls that ran with capture off or whose capture cannot be confirmed;
    // listed per trace in trace.json and never downloaded.
    calls_not_captured: notCaptured,
    output_directory: outputDirectory,
    failure_manifest: failureManifest,
    include_payload: Boolean(opts.includePayload),
    warning: opts.includePayload
      ? "files may contain prompts, completions, or tool payloads"
      : null,
  };

  if (isJsonMode(cmd)) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    process.stdout.write(
      `${retryTraceIds.length === 0 ? kleur.green("✓") : kleur.yellow("!")} ` +
      `Trace export complete: ${complete} complete, ${partial} partial, ` +
      `${failed} failed -> ${outputDirectory}\n`,
    );
    process.stdout.write(
      `Captures: ${capturesWritten} written, ${capturesSkipped} skipped, ${capturesFailed} failed` +
      `${notCaptured > 0 ? `; ${notCaptured} calls had capture off` : ""}\n`,
    );
    process.stdout.write(`Failure manifest: ${failureManifest}\n`);
    if (opts.includePayload) {
      process.stdout.write(
        `${kleur.yellow("warning")}: files may contain prompts, completions, or tool payloads\n`,
      );
    }
  }

  if (retryTraceIds.length > 0) process.exitCode = 1;
}

async function runWorkloadTraceExport(cmd: Command, opts: TraceExportOpts): Promise<void> {
  if (!opts.workload) {
    throw new Error("Workload-day trace export requires --workload when no trace id is provided.");
  }
  if (!opts.includePayload || !opts.yes) {
    throw new Error(
      "Workload-day export contains raw prompts/completions. Re-run with --include-payload --yes to write it privately.",
    );
  }
  if (opts.resume === false) {
    throw new Error("--no-resume is only valid for explicit trace ids. Choose a fresh --out directory for a new workload-day export.");
  }
  const window = resolveWorkloadTraceWindow({ date: opts.date, last: opts.last });
  const concurrency = parseBoundedInteger(
    opts.concurrency,
    "--concurrency",
    1,
    MAX_WORKLOAD_TRACE_CONCURRENCY,
    DEFAULT_WORKLOAD_TRACE_CONCURRENCY,
  );
  const retries = parseBoundedInteger(
    opts.retries,
    "--retries",
    0,
    MAX_WORKLOAD_TRACE_RETRIES,
    DEFAULT_WORKLOAD_TRACE_RETRIES,
  );
  const outputDirectory = resolve(opts.out);
  const releaseOutputLease = acquireEvalBuildLease(outputDirectory);
  try {
    const scope = resolveWorkloadScope(opts);
    const { auth } = scope;
    const workload = await resolveWorkload(scope, opts.workload);
    const result = await exportWorkloadTraceWindow({
      orgId: auth.orgId,
      projectId: workload.project_id,
      workloadId: workload.id,
      outputDirectory,
      gatewayUrl: auth.gatewayUrl,
      concurrency,
      retries,
      reuseStoredWindow: opts.date === undefined,
      ...window,
      onProgress: isJsonMode(cmd)
        ? undefined
        : (completed) => {
            if (completed % 100 === 0) process.stderr.write(`Processed ${completed} raw capture references...\n`);
          },
    });
    const source = {
      window: result.canonicalScope,
      requested_count: result.requestedCount,
      materialized_count: result.captureCount,
      skipped_count: result.skippedCount,
      capture_count: result.captureCount,
      size_bytes: result.sizeBytes,
      index: "source/index.jsonl",
      index_sha256: result.indexSha256,
    };
    if (isJsonMode(cmd)) {
      process.stdout.write(`${JSON.stringify({
        ok: true,
        mode: "workload_window",
        org_id: auth.orgId,
        project_id: workload.project_id,
        workload_id: workload.id,
        output_directory: result.outputDirectory,
        source,
        written: result.writtenCount,
        adopted: result.adoptedCount,
        skipped: result.skippedCount,
        warning: "files may contain prompts, completions, or tool payloads",
      })}\n`);
      return;
    }
    process.stdout.write(
      `${kleur.green("✓")} Exported ${result.captureCount}/${result.requestedCount} raw workload captures` +
      `${result.skippedCount > 0 ? ` (${result.skippedCount} no longer available)` : ""} -> ${result.outputDirectory}\n`,
    );
    process.stdout.write(`Source index: ${result.indexPath}\n`);
    process.stdout.write(`${kleur.yellow("warning")}: files may contain prompts, completions, or tool payloads\n`);
  } finally {
    releaseOutputLease();
  }
}

async function fetchTraceRequestIdsWithRetry(
  orgId: string,
  traceId: string,
  filter: TraceFilter,
  retries: number,
): Promise<TraceRequests> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchTraceRequestIds(
        orgId,
        traceId,
        filter,
      );
    } catch (error) {
      if (attempt >= retries || !isRetryableTraceLookupError(error)) {
        throw error;
      }
      await delay(250 * 2 ** attempt);
    }
  }
}

async function fetchTraceRequestIds(
  orgId: string,
  traceId: string,
  filter: TraceFilter = {},
): Promise<TraceRequests> {
  const inScope: Array<z.infer<typeof TraceCallSchema>> = [];
  const seenRequests = new Set<string>();
  const projectIds = new Set<string>();
  const seenCursors = new Set<string>();
  let snapshot: string | undefined;
  let pages = 0;
  let cursor: string | null = null;
  do {
    pages += 1;
    if (pages > MAX_TRACE_PAGES) throw new Error(`Trace lookup exceeded ${MAX_TRACE_PAGES} pages.`);
    const params = new URLSearchParams({ request_environment: "all", limit: "100" });
    if (cursor) params.set("cursor", cursor);
    const url = `/admin/v1/orgs/${encodeURIComponent(orgId)}/request-logs/traces/${encodeURIComponent(traceId)}?${params}`;
    const res: { data: z.infer<typeof TraceRequestPageSchema> } = await request({ url, orgId }, TraceRequestPageSchema);
    if (res.data.trace_id !== traceId) {
      throw new Error(
        `Trace lookup returned trace_id=${res.data.trace_id} for requested trace_id=${traceId}.`,
      );
    }
    if (res.data.org_id !== undefined && res.data.org_id !== orgId) {
      throw new Error("Trace lookup returned another organization.");
    }
    if (snapshot !== undefined && res.data.snapshot_watermark !== snapshot) {
      throw new Error("Trace lookup snapshot changed during pagination; retry the export.");
    }
    snapshot ??= res.data.snapshot_watermark;
    for (const call of res.data.groups.flatMap((group) => group.calls)) {
      if (filter.workloadId && call.workload_id !== filter.workloadId) continue;
      if (filter.projectId && call.project_id !== filter.projectId) continue;
      if (seenRequests.has(call.request_id)) continue;
      seenRequests.add(call.request_id);
      inScope.push(call);
      projectIds.add(call.project_id);
      if (inScope.length > MAX_TRACE_REQUEST_IDS) break;
    }
    cursor = res.data.next_cursor;
    if (cursor !== null) {
      if (!cursor || seenCursors.has(cursor)) throw new Error("Trace lookup returned an invalid or repeated cursor.");
      seenCursors.add(cursor);
    }
  } while (cursor !== null && inScope.length <= MAX_TRACE_REQUEST_IDS);
  normalizeTraceRequestIds(inScope.map((call) => call.request_id));
  // Only calls with a stored capture are downloaded. Calls that ran with
  // capture off are reported, not counted as failures.
  const captured = inScope.filter((call) => call.capture_state === undefined || call.capture_state === "expected");
  const workloadIdByRequest = new Map(captured.map((call) => [call.request_id, call.workload_id] as const));
  return {
    requestIds: captured.map((call) => call.request_id),
    notCaptured: inScope
      .filter((call) => call.capture_state !== undefined && call.capture_state !== "expected")
      .map((call) => ({ request_id: call.request_id, capture_state: call.capture_state! })),
    workloadIdByRequest,
    projectIds,
  };
}

function emptyBatch(outputDirectory: string, includePayload: boolean): CaptureBatchExportSummary {
  const directory = resolveBatchOutputDirectory(outputDirectory);
  const failureManifest = join(directory, "failed-request-ids.txt");
  writePrivateText(failureManifest, "");
  return {
    ok: true,
    input_count: 0,
    unique_count: 0,
    written: 0,
    skipped: 0,
    failed: 0,
    failed_request_ids: [],
    output_directory: directory,
    failure_manifest: failureManifest,
    output_suffix: includePayload ? ".payload.json" : ".summary.json",
    include_payload: includePayload,
    warning: null,
  };
}

function writeTraceManifest(
  outputDirectory: string,
  traceId: string,
  projectId: string | null,
  workloadId: string | undefined,
  requestIds: string[],
  notCaptured: TraceRequests["notCaptured"],
  batch: CaptureBatchExportSummary,
): void {
  writePrivateText(
    join(outputDirectory, "trace.json"),
    `${JSON.stringify({
      schema_version: TRACE_EXPORT_SCHEMA,
      trace_id: traceId,
      project_id: projectId,
      workload_id: workloadId ?? null,
      request_ids: requestIds,
      not_captured: notCaptured,
      capture_export: {
        complete: batch.failed === 0,
        written: batch.written,
        skipped: batch.skipped,
        failed: batch.failed,
        output_suffix: batch.output_suffix,
        failure_manifest: basename(batch.failure_manifest),
        include_payload: batch.include_payload,
      },
    }, null, 2)}\n`,
  );
}

function readTraceIds(path: string): {
  traceIds: string[];
  inputCount: number;
} {
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new Error(`Trace-id file not found: ${path}`);
  }
  const rows = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter((row) => row.length > 0 && !row.startsWith("#"));
  if (rows.length === 0) {
    throw new Error(`Trace-id file is empty: ${path}`);
  }
  if (rows.length > MAX_BATCH_TRACE_IDS) {
    throw new Error(
      `Trace-id file contains more than ${MAX_BATCH_TRACE_IDS} rows.`,
    );
  }
  for (const traceId of rows) validateTraceId(traceId);
  return { traceIds: [...new Set(rows)], inputCount: rows.length };
}

function normalizeTraceRequestIds(requestIds: string[]): string[] {
  if (requestIds.length === 0) {
    throw new Error("Trace lookup returned no request ids.");
  }
  if (requestIds.length > MAX_TRACE_REQUEST_IDS) {
    throw new Error(
      `Trace lookup returned more than ${MAX_TRACE_REQUEST_IDS} request ids.`,
    );
  }
  const invalid = requestIds.find(
    (requestId) =>
      requestId.length === 0 ||
      requestId.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(requestId),
  );
  if (invalid) {
    throw new Error(
      "Trace lookup returned an invalid request id.",
    );
  }
  return [...new Set(requestIds)];
}

function validateTraceId(traceId: string): void {
  if (
    traceId.length === 0 ||
    traceId.length > 512 ||
    /[\u0000-\u001f\u007f]/.test(traceId)
  ) {
    throw new Error(
      "Trace ids must be non-empty, at most 512 characters, and contain no control characters.",
    );
  }
}

function traceDirectoryName(traceId: string): string {
  const encoded = encodeURIComponent(traceId);
  const safeName = Buffer.byteLength(encoded, "utf8") <= 180
    ? encoded
    : `${encoded.slice(0, 80)}--${createHash("sha256").update(traceId).digest("hex").slice(0, 20)}`;
  return `trace-${safeName}`;
}

function parseBoundedInteger(
  value: string | undefined,
  option: string,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(
      `Expected ${option} between ${minimum} and ${maximum}, got: ${value}`,
    );
  }
  return parsed;
}

function isRetryableTraceLookupError(error: unknown): boolean {
  if (error instanceof UnderstudyApiError) {
    return error.status === 408 ||
      error.status === 425 ||
      error.status === 429 ||
      error.status >= 500;
  }
  return error instanceof TypeError;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
