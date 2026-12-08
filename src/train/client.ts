import { resolveTrainBaseUrl, trainRequestJson, type TrainAuthConfig } from "./auth.js";

export interface TrainDeepLinks {
  overview: string;
  evaluation: string;
  audit: string;
  run?: string;
  runErrors?: string;
  diff?: string;
  environment?: string;
}

export function buildTrainLinks(
  baseUrl: string,
  opts: {
    project?: string;
    runId?: string;
    compareRunId?: string;
    envSlug?: string;
  } = {},
): TrainDeepLinks {
  const origin = resolveTrainBaseUrl(baseUrl);
  const projectParam = opts.project && opts.project !== "wordle-solver" ? `project=${encodeURIComponent(opts.project)}` : "";
  const withProject = (path: string, extra: Record<string, string | undefined> = {}) => {
    const params = new URLSearchParams();
    if (opts.project && opts.project !== "wordle-solver") params.set("project", opts.project);
    for (const [k, v] of Object.entries(extra)) {
      if (v) params.set(k, v);
    }
    const qs = params.toString();
    return `${origin}${path}${qs ? `?${qs}` : ""}`;
  };

  const links: TrainDeepLinks = {
    overview: withProject("/train/overview"),
    evaluation: withProject("/train/evaluation"),
    audit: withProject("/train/audit"),
  };
  if (opts.runId) {
    links.run = withProject("/train/evaluation", { run: opts.runId });
    links.runErrors = withProject("/train/evaluation", { run: opts.runId, focus: "errors" });
  }
  if (opts.runId && opts.compareRunId) {
    links.diff = withProject("/train/evaluation", { run: opts.runId, compare: opts.compareRunId });
  }
  if (opts.envSlug) {
    links.environment = `${origin}/train/environments/${encodeURIComponent(opts.envSlug)}${projectParam ? `?${projectParam}` : ""}`;
  }
  return links;
}

export interface RolloutGameSummary {
  secret?: string;
  task_id?: string;
  word?: string;
  solved?: boolean;
  guesses?: number;
  tokens?: number;
  completion_tokens?: number;
  forced_answers?: number;
  rejected?: number;
  termination_reason?: string;
  turns?: Array<Record<string, unknown>>;
}

function gameKey(g: RolloutGameSummary, index: number): string {
  return String(g.secret ?? g.word ?? g.task_id ?? `task-${index}`);
}

function gameTokens(g: RolloutGameSummary): number {
  if (typeof g.tokens === "number") return g.tokens;
  if (typeof g.completion_tokens === "number") return g.completion_tokens;
  return 0;
}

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
  const baseUrl = resolveTrainBaseUrl(config.baseUrl);
  return {
    baseUrl,
    linksFor: (opts: { project?: string; runId?: string; compareRunId?: string; envSlug?: string } = {}) =>
      buildTrainLinks(baseUrl, opts),

    whoami: () => trainRequestJson<TrainWhoami>("/api/train/whoami", { method: "GET" }, config),

    listProjects: () => trainRequestJson<{ projects: TrainProject[] }>("/api/train/projects", { method: "GET" }, config),

    createProject: async (name: string, template: "wordle-fresh" | "blank" = "wordle-fresh") => {
      const res = await trainRequestJson<{ ok: boolean; project: TrainProject }>(
        "/api/train/projects",
        { method: "POST", body: { name, template } },
        config,
      );
      return { ...res, links: buildTrainLinks(baseUrl, { project: res.project.slug }) };
    },

    listRuns: async (project?: string) => {
      const qs = project ? `?project=${encodeURIComponent(project)}` : "";
      const res = await trainRequestJson<{ runs: TrainRunSummary[] }>(`/api/train/runs${qs}`, { method: "GET" }, config);
      return { ...res, links: buildTrainLinks(baseUrl, { project }) };
    },

    listLaunches: async (project?: string) => {
      const qs = project ? `?project=${encodeURIComponent(project)}` : "";
      const res = await trainRequestJson<{ launches: TrainLaunchSummary[] }>(`/api/train/launches${qs}`, { method: "GET" }, config);
      return { ...res, links: buildTrainLinks(baseUrl, { project }) };
    },

    getAuditLog: async (opts: { project?: string; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (opts.project) {
        params.set("scope", "project");
        params.set("project", opts.project);
      }
      if (opts.limit) params.set("limit", String(opts.limit));
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await trainRequestJson<{ events: TrainAuditEvent[]; actors: Array<{ actorId: string; actorName: string; count: number }> }>(
        `/api/train/audit${qs}`,
        { method: "GET" },
        config,
      );
      return { ...res, links: buildTrainLinks(baseUrl, { project: opts.project }) };
    },

    launchEval: async (input: LaunchEvalInput) => {
      const res = await trainRequestJson<Record<string, unknown>>("/api/train/evals", { method: "POST", body: input }, config);
      const runId = typeof res.run_id === "string" ? res.run_id : undefined;
      return { ...res, links: buildTrainLinks(baseUrl, { project: input.project, runId }) };
    },

    launchGepa: async (input: LaunchGepaInput) => {
      const res = await trainRequestJson<Record<string, unknown>>("/api/train/gepa", { method: "POST", body: input }, config);
      const runId = typeof res.run_id === "string" ? res.run_id : undefined;
      return { ...res, links: buildTrainLinks(baseUrl, { project: input.project, runId }) };
    },

    launchTraining: async (payload: Record<string, unknown>) => {
      const res = await trainRequestJson<Record<string, unknown>>("/api/train/launches", { method: "POST", body: payload }, config);
      const runId = typeof res.run_id === "string" ? res.run_id : undefined;
      const project = typeof payload.distillProject === "string" ? payload.distillProject : undefined;
      return { ...res, links: buildTrainLinks(baseUrl, { project, runId }) };
    },

    stopRun: (runId: string) =>
      trainRequestJson<Record<string, unknown>>("/api/train/runs/stop", { method: "POST", body: { run_id: runId } }, config),

    inspectRun: async (runId: string, opts: { errorsOnly?: boolean; limit?: number; project?: string } = {}) => {
      const raw = await trainRequestJson<{ games?: RolloutGameSummary[] }>(
        `/api/train/rollouts?run_id=${encodeURIComponent(runId)}`,
        { method: "GET" },
        config,
      );
      const all = Array.isArray(raw.games) ? raw.games : [];
      const solvedCount = all.filter((g) => Boolean(g.solved)).length;
      const forcedTotal = all.reduce((s, g) => s + Number(g.forced_answers ?? 0), 0);
      const rejectedTotal = all.reduce((s, g) => s + Number(g.rejected ?? 0), 0);
      const avgTokens = all.length > 0 ? Math.round(all.reduce((s, g) => s + gameTokens(g), 0) / all.length) : 0;
      const filtered = opts.errorsOnly
        ? all.filter((g) => !g.solved || Number(g.forced_answers ?? 0) > 0 || Number(g.rejected ?? 0) > 0)
        : all;
      const limit = Math.max(1, opts.limit ?? 15);
      return {
        run_id: runId,
        summary: {
          total_tasks: all.length,
          solved: solvedCount,
          solve_rate: all.length > 0 ? Number((solvedCount / all.length).toFixed(4)) : null,
          avg_tokens: avgTokens,
          forced_answers: forcedTotal,
          rejected_stops: rejectedTotal,
          matching_filter: filtered.length,
        },
        tasks: filtered.slice(0, limit).map((g, i) => ({
          task: gameKey(g, i),
          solved: Boolean(g.solved),
          guesses: g.guesses ?? g.turns?.length ?? null,
          tokens: gameTokens(g),
          forced_answers: Number(g.forced_answers ?? 0),
          rejected: Number(g.rejected ?? 0),
          ...(g.termination_reason ? { termination_reason: g.termination_reason } : {}),
        })),
        links: buildTrainLinks(baseUrl, { project: opts.project, runId }),
      };
    },

    diffRuns: async (runA: string, runB: string, opts: { project?: string; limit?: number } = {}) => {
      const [rawA, rawB] = await Promise.all([
        trainRequestJson<{ games?: RolloutGameSummary[] }>(`/api/train/rollouts?run_id=${encodeURIComponent(runA)}`, { method: "GET" }, config),
        trainRequestJson<{ games?: RolloutGameSummary[] }>(`/api/train/rollouts?run_id=${encodeURIComponent(runB)}`, { method: "GET" }, config),
      ]);
      const gamesA = Array.isArray(rawA.games) ? rawA.games : [];
      const gamesB = Array.isArray(rawB.games) ? rawB.games : [];
      const mapA = new Map(gamesA.map((g, i) => [gameKey(g, i), g]));
      const mapB = new Map(gamesB.map((g, i) => [gameKey(g, i), g]));
      const sharedKeys = [...mapA.keys()].filter((k) => mapB.has(k));

      let bothSolved = 0;
      let bothFailed = 0;
      const gains: Array<{ task: string; tokensA: number; tokensB: number }> = [];
      const regressions: Array<{ task: string; tokensA: number; tokensB: number }> = [];
      let sumTokA = 0;
      let sumTokB = 0;

      for (const key of sharedKeys) {
        const a = mapA.get(key)!;
        const b = mapB.get(key)!;
        const tokA = gameTokens(a);
        const tokB = gameTokens(b);
        sumTokA += tokA;
        sumTokB += tokB;
        if (a.solved && b.solved) bothSolved += 1;
        else if (!a.solved && !b.solved) bothFailed += 1;
        else if (!a.solved && b.solved) gains.push({ task: key, tokensA: tokA, tokensB: tokB });
        else regressions.push({ task: key, tokensA: tokA, tokensB: tokB });
      }

      const n = sharedKeys.length;
      const solveA = n > 0 ? (bothSolved + regressions.length) / n : null;
      const solveB = n > 0 ? (bothSolved + gains.length) / n : null;
      const limit = Math.max(1, opts.limit ?? 20);
      return {
        runA,
        runB,
        shared_tasks: n,
        solve_rate_a: solveA != null ? Number(solveA.toFixed(4)) : null,
        solve_rate_b: solveB != null ? Number(solveB.toFixed(4)) : null,
        solve_delta: solveA != null && solveB != null ? Number((solveB - solveA).toFixed(4)) : null,
        avg_tokens_a: n > 0 ? Math.round(sumTokA / n) : null,
        avg_tokens_b: n > 0 ? Math.round(sumTokB / n) : null,
        token_delta: n > 0 ? Math.round((sumTokB - sumTokA) / n) : null,
        counts: {
          both_solved: bothSolved,
          both_failed: bothFailed,
          gains_a_fail_b_pass: gains.length,
          regressions_a_pass_b_fail: regressions.length,
        },
        gains: gains.slice(0, limit),
        regressions: regressions.slice(0, limit),
        links: buildTrainLinks(baseUrl, { project: opts.project, runId: runA, compareRunId: runB }),
      };
    },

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

    createEnvironment: async (input: {
      name: string;
      slug: string;
      description?: string;
      verifierType?: "programmatic" | "rubric" | "hybrid";
      includeStarterDockerfile?: boolean;
      attachToProject?: string;
    }) => {
      const res = await trainRequestJson<{ ok: boolean; environment: Record<string, unknown> }>(
        "/api/train/environments/registry",
        { method: "POST", body: { ...input, kind: "harbor", version: "1.0.0" } },
        config,
      );
      return { ...res, links: buildTrainLinks(baseUrl, { project: input.attachToProject, envSlug: input.slug }) };
    },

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

    freezeEnvironment: async (slug: string, opts: { bump?: "patch" | "minor" | "major"; version?: string; note?: string; project?: string } = {}) => {
      const { project, ...body } = opts;
      const res = await trainRequestJson<{ ok: boolean; snapshot: Record<string, unknown> }>(
        `/api/train/environments/${encodeURIComponent(slug)}/freeze`,
        { method: "POST", body },
        config,
      );
      return { ...res, links: buildTrainLinks(baseUrl, { project, envSlug: slug }) };
    },

    listEnvSnapshots: (slug: string) =>
      trainRequestJson<{ slug: string; snapshots: Array<Record<string, unknown>> }>(
        `/api/train/environments/${encodeURIComponent(slug)}/freeze`,
        { method: "GET" },
        config,
      ),

    analyzeEnvironment: async (slug: string, opts: { focus?: string; count?: number; model?: string; project?: string } = {}) => {
      const { project, ...body } = opts;
      const res = await trainRequestJson<{ analysis: Record<string, unknown>; recommendedTasks: Array<Record<string, unknown>>; modelUsed: string }>(
        `/api/train/environments/${encodeURIComponent(slug)}/analyze`,
        { method: "POST", body },
        config,
      );
      return { ...res, links: buildTrainLinks(baseUrl, { project, envSlug: slug }) };
    },

    get: (path: string) => trainRequestJson<unknown>(path, { method: "GET" }, config),
  };
}
