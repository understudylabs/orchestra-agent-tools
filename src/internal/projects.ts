import { z } from "zod";

import { readProjectConfig } from "../config/index.js";
import { request, resolveAuth, type ResolvedAuth } from "./http.js";

export const ProjectSchema = z.object({
  id: z.string(),
  org_id: z.string().optional(),
  slug: z.string(),
  name: z.string().optional(),
  created_at: z.string().optional(),
  settings: z.string().optional(),
  deleted_at: z.string().nullable().optional(),
}).passthrough();

const ListProjectsResponseSchema = z.object({
  projects: z.array(ProjectSchema),
  cursor: z.string().nullable().optional(),
}).passthrough();

export type Project = z.infer<typeof ProjectSchema>;

export function resolveOrganizationAuth(org?: string): ResolvedAuth {
  return resolveAuth(org ?? readProjectConfig()?.org_id);
}

/** Options accepted by commands that act on workloads in an organization. */
export interface OrgScopeOptions {
  org?: string;
  /** Optional: look the workload up inside this project only. */
  projectId?: string;
  /** Optional: look the workload up inside this project only. */
  project?: string;
}

/** A project the caller named or pinned; workloads are then looked up inside it. */
export interface ProjectRef {
  id?: string;
  slug?: string;
}

/**
 * The organization plus an optional project. Workload names resolve across
 * the organization the way the gateway resolves them, unless the caller
 * named a project (flag, repository config or saved session). A named
 * project is always honored, because a name alone can reach a different
 * workload when another project holds the same name or an old alias.
 */
export interface WorkloadScope {
  auth: ResolvedAuth;
  project: ProjectRef | null;
}

export function resolveWorkloadScope(opts: OrgScopeOptions): WorkloadScope {
  const config = readProjectConfig();
  const auth = resolveOrganizationAuth(opts.org);
  if (opts.projectId) return { auth, project: { id: opts.projectId } };
  if (opts.project) return { auth, project: { slug: opts.project } };
  // A repository pin applies only to the organization it was written for.
  if (config?.project_slug && config.org_id === auth.orgId) {
    return { auth, project: { slug: config.project_slug } };
  }
  return { auth, project: null };
}

export async function listProjects(auth: ResolvedAuth): Promise<Project[]> {
  const projects: Project[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const url: string = cursor
      ? `/admin/v1/orgs/${encodeURIComponent(auth.orgId)}/projects?cursor=${encodeURIComponent(cursor)}`
      : `/admin/v1/orgs/${encodeURIComponent(auth.orgId)}/projects`;
    const res: { data: z.infer<typeof ListProjectsResponseSchema> } = await request({ url, orgId: auth.orgId }, ListProjectsResponseSchema);
    projects.push(...res.data.projects);
    cursor = res.data.cursor ?? null;
    if (cursor !== null) {
      if (!cursor || seenCursors.has(cursor)) throw new Error("Project listing returned an invalid or repeated cursor.");
      seenCursors.add(cursor);
    }
  } while (cursor !== null);
  return projects;
}

/** Resolve a named or pinned project to its id and slug. */
export async function resolveProjectRef(auth: ResolvedAuth, ref: ProjectRef): Promise<{ id: string; slug: string | null }> {
  if (ref.id) return { id: ref.id, slug: ref.slug ?? null };
  const projects = await listProjects(auth);
  const project = projects.find((candidate) => candidate.slug === ref.slug);
  if (!project) {
    throw new Error(`No project with slug "${ref.slug}" in org ${auth.orgId}. Run \`understudy projects list\` to see what's available.`);
  }
  return { id: project.id, slug: project.slug };
}

/** Find a project's slug, for example to keep sending it as a header. */
export async function projectSlugForId(auth: ResolvedAuth, projectId: string): Promise<string> {
  const project = (await listProjects(auth)).find((candidate) => candidate.id === projectId);
  if (!project) throw new Error(`Project ${projectId} is not available in org ${auth.orgId}.`);
  return project.slug;
}
