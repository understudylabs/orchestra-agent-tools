import { trainRequestJson, type TrainAuthConfig } from "./auth.js";

export interface TrainWhoami {
  userId: string;
  orgId: string;
  actorType: "human" | "agent";
  displayName?: string;
  email?: string;
}

export interface TrainProject {
  slug: string;
  name: string;
  template: string;
  environment: string | null;
  created_at: string;
}

export interface TrainRunSummary {
  run_id: string;
  label: string;
  model: string;
  method?: string;
  source?: string;
  backend?: string | null;
  state: string;
  solve_rate: number | null;
  tokens_per_game: number | null;
  mean_guesses: number | null;
  cost_usd: number | null;
  done: number | null;
  total: number | null;
  eval_games: number | null;
  requested_by?: string | null;
  actor_name?: string | null;
  actor_email?: string | null;
  actor_type?: "human" | "agent" | "system" | null;
  how?: string | null;
}

export interface TrainLaunchSummary {
  id: number;
  run_id: string;
  backend: string;
  experiment: string;
  role: string | null;
  status: string;
  requested_by: string | null;
  actor_name?: string | null;
  actor_type?: "human" | "agent" | "system" | null;
  how?: string | null;
  created_at: string;
}

export interface TrainAuditEvent {
  id: string;
  timestamp: string;
  kind: string;
  action: string;
  target: string;
  how: string;
  channel: string;
  projectSlug: string;
  actorId: string;
  actorName: string;
  actorEmail?: string;
  actorType: string;
  status?: string;
  costUsd?: number | null;
  approvedBy?: string | null;
  runId?: string | null;
}

export interface LaunchEvalInput {
  model: string;
  wordCount?: number;
  split?: "unseen" | "train";
  maxTokens?: number;
  concurrency?: number;
  reasoningEffort?: "minimal" | "low" | "medium" | "high";
  agentHarness?: "wordle-text-agent" | "pi" | "codex" | "claude-code" | "custom";
  project?: string;
  label?: string;
  systemPrompt?: string;
}

export interface LaunchGepaInput {
  model: string;
  project?: string;
  generations?: number;
  populationSize?: number;
  reasoningEffort?: "minimal" | "low" | "medium" | "high";
  label?: string;
}

export function createTrainClient(config: TrainAuthConfig = {}) {
  return {
    whoami: () => trainRequestJson<TrainWhoami>("/api/train/whoami", { method: "GET" }, config),

    listProjects: () => trainRequestJson<{ projects: TrainProject[] }>("/api/train/projects", { method: "GET" }, config),

    createProject: (name: string, template: "wordle-fresh" | "blank" = "wordle-fresh") =>
      trainRequestJson<{ ok: boolean; project: TrainProject }>(
        "/api/train/projects",
        { method: "POST", body: { name, template } },
        config,
      ),

    listRuns: (project?: string) => {
      const qs = project ? `?project=${encodeURIComponent(project)}` : "";
      return trainRequestJson<{ runs: TrainRunSummary[] }>(`/api/train/runs${qs}`, { method: "GET" }, config);
    },

    listLaunches: (project?: string) => {
      const qs = project ? `?project=${encodeURIComponent(project)}` : "";
      return trainRequestJson<{ launches: TrainLaunchSummary[] }>(`/api/train/launches${qs}`, { method: "GET" }, config);
    },

    getAuditLog: (opts: { project?: string; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (opts.project) {
        params.set("scope", "project");
        params.set("project", opts.project);
      }
      if (opts.limit) params.set("limit", String(opts.limit));
      const qs = params.toString() ? `?${params.toString()}` : "";
      return trainRequestJson<{ events: TrainAuditEvent[]; actors: Array<{ actorId: string; actorName: string; count: number }> }>(
        `/api/train/audit${qs}`,
        { method: "GET" },
        config,
      );
    },

    launchEval: (input: LaunchEvalInput) =>
      trainRequestJson<Record<string, unknown>>("/api/train/evals", { method: "POST", body: input }, config),

    launchGepa: (input: LaunchGepaInput) =>
      trainRequestJson<Record<string, unknown>>("/api/train/gepa", { method: "POST", body: input }, config),

    launchTraining: (payload: Record<string, unknown>) =>
      trainRequestJson<Record<string, unknown>>("/api/train/launches", { method: "POST", body: payload }, config),

    stopRun: (runId: string) =>
      trainRequestJson<Record<string, unknown>>("/api/train/runs/stop", { method: "POST", body: { run_id: runId } }, config),

    listDatasets: (project?: string) => {
      const qs = project ? `?project=${encodeURIComponent(project)}` : "";
      return trainRequestJson<Record<string, unknown>>(`/api/train/datasets${qs}`, { method: "GET" }, config);
    },

    promoteKnowledge: (payload: Record<string, unknown>) =>
      trainRequestJson<Record<string, unknown>>("/api/train/knowledge", { method: "POST", body: payload }, config),

    listEnvironments: (project?: string) => {
      const qs = project ? `?project=${encodeURIComponent(project)}` : "";
      return trainRequestJson<{ environments: Array<Record<string, unknown>>; activeEnvironment: string | null }>(
        `/api/train/environments/registry${qs}`,
        { method: "GET" },
        config,
      );
    },

    createEnvironment: (input: {
      name: string;
      slug: string;
      description?: string;
      verifierType?: "programmatic" | "rubric" | "hybrid";
      includeStarterDockerfile?: boolean;
      attachToProject?: string;
    }) =>
      trainRequestJson<{ ok: boolean; environment: Record<string, unknown> }>(
        "/api/train/environments/registry",
        { method: "POST", body: { ...input, kind: "harbor", version: "1.0.0" } },
        config,
      ),

    listEnvTasks: (slug: string) =>
      trainRequestJson<{ slug: string; tasks: Array<Record<string, unknown>>; counts: { train: number; test: number; total: number } }>(
        `/api/train/environments/${encodeURIComponent(slug)}/tasks`,
        { method: "GET" },
        config,
      ),

    addEnvTasks: (slug: string, tasks: Array<Record<string, unknown>>) =>
      trainRequestJson<{ ok: boolean; slug: string; added: Array<Record<string, unknown>>; counts: { train: number; test: number; total: number } }>(
        `/api/train/environments/${encodeURIComponent(slug)}/tasks`,
        { method: "POST", body: { tasks } },
        config,
      ),

    deleteEnvTask: (slug: string, taskId: string) =>
      trainRequestJson<Record<string, unknown>>(
        `/api/train/environments/${encodeURIComponent(slug)}/tasks?taskId=${encodeURIComponent(taskId)}`,
        { method: "DELETE" },
        config,
      ),

    analyzeEnvironment: (slug: string, opts: { focus?: string; count?: number; model?: string } = {}) =>
      trainRequestJson<{ analysis: Record<string, unknown>; recommendedTasks: Array<Record<string, unknown>>; modelUsed: string }>(
        `/api/train/environments/${encodeURIComponent(slug)}/analyze`,
        { method: "POST", body: opts },
        config,
      ),

    get: (path: string) => trainRequestJson<unknown>(path, { method: "GET" }, config),
  };
}
