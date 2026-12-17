import { readProjectConfig } from "../config/index.js";
import { resolveAuth, type ResolvedAuth } from "./http.js";

export function resolveOrganizationAuth(org?: string): ResolvedAuth {
  return resolveAuth(org ?? readProjectConfig()?.org_id);
}

/** Options accepted by commands that act on workloads in an organization. */
export interface OrgScopeOptions {
  org?: string;
  /** Deprecated and ignored: workloads belong to the organization. */
  projectId?: string;
  /** Deprecated and ignored: workloads belong to the organization. */
  project?: string;
}

export const IGNORED_PROJECT_NOTICE =
  "note: --project and --project-id are no longer needed and are ignored; workloads now belong to your organization.";

let ignoredProjectNoticeShown = false;

/** Print the ignored-project notice once per process when a caller passed one. */
export function noteIgnoredProject(opts: { project?: string; projectId?: string }): void {
  if ((opts.project === undefined && opts.projectId === undefined) || ignoredProjectNoticeShown) return;
  ignoredProjectNoticeShown = true;
  process.stderr.write(`${IGNORED_PROJECT_NOTICE}\n`);
}

/**
 * Resolve the organization for a workload command. Workload names and ids
 * resolve across the whole organization, so `--project` and `--project-id`
 * are accepted for older scripts but ignored.
 */
export function resolveOrgScope(opts: OrgScopeOptions): ResolvedAuth {
  noteIgnoredProject(opts);
  return resolveOrganizationAuth(opts.org);
}
