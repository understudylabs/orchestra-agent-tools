// `orchestra train mcp` — stdio MCP server wrapping Orchestra Train's /api/train/* endpoints
// using the user-scoped WorkOS PKCE credential stored by `orchestra train login` (or train-auth.py).
// All stdout is MCP JSON-RPC; diagnostics go to stderr only.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { trainRequestJson, type TrainAuthConfig } from "./auth.js";
import { createTrainClient } from "./client.js";

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

const projectInput = z.object({ project: z.string().min(1) });
const checkInput = projectInput.extend({ connection: z.uuid().optional() });
const receiptInput = projectInput.extend({ run_id: z.string().min(1) });
const onboardingInput = checkInput.extend({ run_id: z.string().min(1).optional() });

export const TRAIN_MCP_TOOLS = [
  { name: "train_projects", description: "List accessible Train projects and their slugs.", inputSchema: {type: "object", properties: {}} },
  { name: "train_check", description: "Run one zero-cost Wordle verifier. Use train_open_run for its exact run_id.", inputSchema: z.toJSONSchema(checkInput) },
  { name: "train_open_run", description: "Open the returned private view_url immediately, including its fragment, in the connected browser. Keep it out of chat.", inputSchema: z.toJSONSchema(receiptInput) },
  { name: "train_onboarding", description: "Read onboarding status. Supply the exact run_id and its connection to update that receipt.", inputSchema: z.toJSONSchema(onboardingInput) },
  {
    name: "train_whoami",
    description: "Return the authenticated Orchestra Train user, organization, and actorType (agent).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "train_list_projects",
    description: "List all shared Orchestra Train projects in the organization.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "train_create_project",
    description: "Create a new Orchestra Train project attributed to the signed-in user.",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "Display name for the project (e.g. 'Team Demo')." },
        template: { type: "string", enum: ["wordle-fresh", "blank"], description: "Starting template." },
      },
    },
  },
  {
    name: "train_list_runs",
    description: "List recorded and active evaluation/training runs for a project, including who launched each run and how.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project slug (defaults to wordle-solver)." },
        running_only: { type: "boolean", description: "Return only currently running jobs." },
      },
    },
  },
  {
    name: "train_list_launches",
    description: "List recent training/eval/GEPA launches with status, actor_name, and how.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project slug." },
      },
    },
  },
  {
    name: "train_audit_log",
    description: "Read the Orchestra Train audit log showing who ran what and how (Web vs CLI, approvals, stops).",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Optional project slug filter; omit for all projects." },
        limit: { type: "number", description: "Max events to return (default 50)." },
      },
    },
  },
  {
    name: "train_launch_eval",
    description: "Launch a cloud evaluation run on Orchestra Train.",
    inputSchema: {
      type: "object",
      required: ["model"],
      properties: {
        model: { type: "string", description: "Model ID (e.g. gemini-4-neon, inkling-2-small)." },
        project: { type: "string", description: "Project slug." },
        wordCount: { type: "number", description: "Number of words to evaluate (1-300, default 10)." },
        split: { type: "string", enum: ["unseen", "train"], description: "Evaluation split (default unseen)." },
        reasoningEffort: { type: "string", enum: ["minimal", "low", "medium", "high"] },
        maxTokens: { type: "number" },
        label: { type: "string" },
        systemPrompt: { type: "string" },
      },
    },
  },
  {
    name: "train_launch_gepa",
    description: "Launch a cloud-native GEPA prompt optimization run on Modal.",
    inputSchema: {
      type: "object",
      required: ["model"],
      properties: {
        model: { type: "string", description: "Student model ID." },
        project: { type: "string", description: "Project slug." },
        generations: { type: "number" },
        populationSize: { type: "number" },
        reasoningEffort: { type: "string", enum: ["minimal", "low", "medium", "high"] },
        label: { type: "string" },
      },
    },
  },
  {
    name: "train_launch_training",
    description: "Dispatch a weights training launch (SFT/ORPO/GRPO) via POST /api/train/launches with server-side spend guards and actor attribution.",
    inputSchema: {
      type: "object",
      required: ["payload"],
      properties: {
        payload: { type: "object", description: "Launch request JSON body for /api/train/launches." },
      },
    },
  },
  {
    name: "train_stop_run",
    description: "Stop an active run (and cancel its Modal function call if running) with audit attribution.",
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: {
        run_id: { type: "string", description: "Run ID to stop." },
      },
    },
  },
  {
    name: "train_list_datasets",
    description: "List available SFT/ORPO/RL training datasets for a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
      },
    },
  },
  {
    name: "train_promote_knowledge",
    description: "Promote a sanitized lab note to understudy-knowledge via /api/train/knowledge.",
    inputSchema: {
      type: "object",
      required: ["payload"],
      properties: {
        payload: { type: "object", description: "Knowledge promotion payload." },
      },
    },
  },
  {
    name: "train_list_environments",
    description: "List registered Harbor environments and show which environment is attached to a project.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Optional project slug." },
      },
    },
  },
  {
    name: "train_create_environment",
    description: "Create a new empty Harbor environment (0 tasks, starter spec.json + optional Dockerfile) and optionally attach it to a project.",
    inputSchema: {
      type: "object",
      required: ["name", "slug"],
      properties: {
        name: { type: "string", description: "Display name (e.g. 'SQL Migration Bench')." },
        slug: { type: "string", description: "Slug (e.g. 'sql-migration-bench')." },
        description: { type: "string" },
        verifierType: { type: "string", enum: ["programmatic", "rubric", "hybrid"] },
        includeStarterDockerfile: { type: "boolean" },
        attachToProject: { type: "string", description: "Optional project slug to attach to." },
      },
    },
  },
  {
    name: "train_list_env_tasks",
    description: "List all tasks currently in a Harbor environment (with train/test counts and verifier targets).",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Environment slug." },
      },
    },
  },
  {
    name: "train_add_env_tasks",
    description: "Add one or more tasks incrementally to a Harbor environment (updates train/test counts and audit log).",
    inputSchema: {
      type: "object",
      required: ["slug", "tasks"],
      properties: {
        slug: { type: "string", description: "Environment slug." },
        tasks: {
          type: "array",
          items: { type: "object" },
          description: "Array of task objects ({ title, prompt, split, difficulty, verifierType, expectedOutput?, testCommand?, rubric?, tags?, source? }).",
        },
      },
    },
  },
  {
    name: "train_analyze_environment",
    description: "Run the AI Task Analyst & Recommender agent on a Harbor environment to understand the nature of its tasks, diagnose coverage/verifier gaps, and get concrete recommended new tasks.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Environment slug." },
        focus: { type: "string", description: "Optional focus area (e.g. 'multi-step edge cases')." },
        count: { type: "number", description: "Number of recommended tasks (1-6, default 4)." },
      },
    },
  },
  {
    name: "train_freeze_environment",
    description: "Freeze a Harbor environment's current tasks into an immutable SHA-256 versioned snapshot before running evaluations or training.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Environment slug." },
        bump: { type: "string", enum: ["patch", "minor", "major"], description: "Semver bump (default patch)." },
        version: { type: "string", description: "Optional explicit semver version (e.g. 1.1.0)." },
        note: { type: "string", description: "Optional snapshot release note." },
      },
    },
  },
  {
    name: "train_list_env_snapshots",
    description: "List all immutable frozen snapshots of a Harbor environment.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Environment slug." },
      },
    },
  },
  {
    name: "train_inspect_run",
    description: "Inspect per-task rollouts for a run, summarize solve rate/tokens/forced answers, optionally filter to failing or forced tasks, and return deep UI links.",
    inputSchema: {
      type: "object",
      required: ["run_id"],
      properties: {
        run_id: { type: "string", description: "Run ID to inspect." },
        errors_only: { type: "boolean", description: "Only return failed, forced, or rejected tasks." },
        limit: { type: "number", description: "Max task rows to return (default 15)." },
        project: { type: "string", description: "Optional project slug for deep UI links." },
      },
    },
  },
  {
    name: "train_diff_runs",
    description: "Compare two runs task-by-task on shared tasks, reporting solve delta, token delta, gains (A fail -> B pass), regressions (A pass -> B fail), and deep UI diff links.",
    inputSchema: {
      type: "object",
      required: ["run_a", "run_b"],
      properties: {
        run_a: { type: "string", description: "Baseline run ID." },
        run_b: { type: "string", description: "Candidate run ID." },
        limit: { type: "number", description: "Max gain/regression examples (default 20)." },
        project: { type: "string", description: "Optional project slug for deep UI links." },
      },
    },
  },
] as const;

export function createTrainMcpServer(config: TrainAuthConfig = {}): Server {
  const client = createTrainClient(config);
  const server = new Server(
    { name: "orchestra-train", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...TRAIN_MCP_TOOLS],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const args = asObj(req.params.arguments);
    try {
      let result: unknown;
      switch (req.params.name) {
        case "train_whoami":
          result = await client.whoami();
          break;
        case "train_check": {
          const {project, connection} = checkInput.parse(args);
          const query = new URLSearchParams({project});
          if (connection) query.set("connection", connection);
          const check = await trainRequestJson<Record<string, unknown>>(`/api/train/check?${query}`, {method: "POST"}, config);
          result = {...check, project};
          break;
        }
        case "train_open_run":
          result = await trainRequestJson("/api/train/open-run", {method: "POST", body: receiptInput.parse(args)}, config);
          break;
        case "train_onboarding":
          result = await trainRequestJson("/api/train/onboarding", {method: "POST", body: onboardingInput.parse(args)}, config);
          break;
        case "train_projects":
        case "train_list_projects":
          result = await client.listProjects();
          break;
        case "train_create_project":
          result = await client.createProject(
            String(args.name ?? ""),
            args.template === "blank" ? "blank" : "wordle-fresh",
          );
          break;
        case "train_list_runs": {
          const data = await client.listRuns(typeof args.project === "string" ? args.project : undefined);
          result = args.running_only ? { runs: data.runs.filter((r) => r.state === "running") } : data;
          break;
        }
        case "train_list_launches":
          result = await client.listLaunches(typeof args.project === "string" ? args.project : undefined);
          break;
        case "train_audit_log":
          result = await client.getAuditLog({
            project: typeof args.project === "string" ? args.project : undefined,
            limit: typeof args.limit === "number" ? args.limit : 50,
          });
          break;
        case "train_launch_eval":
          result = await client.launchEval({
            model: String(args.model ?? ""),
            ...(typeof args.project === "string" ? { project: args.project } : {}),
            ...(typeof args.wordCount === "number" ? { wordCount: args.wordCount } : {}),
            ...(args.split === "train" || args.split === "unseen" ? { split: args.split } : {}),
            ...(typeof args.reasoningEffort === "string"
              ? { reasoningEffort: args.reasoningEffort as "minimal" | "low" | "medium" | "high" }
              : {}),
            ...(typeof args.maxTokens === "number" ? { maxTokens: args.maxTokens } : {}),
            ...(typeof args.label === "string" ? { label: args.label } : {}),
            ...(typeof args.systemPrompt === "string" ? { systemPrompt: args.systemPrompt } : {}),
          });
          break;
        case "train_launch_gepa":
          result = await client.launchGepa({
            model: String(args.model ?? ""),
            ...(typeof args.project === "string" ? { project: args.project } : {}),
            ...(typeof args.generations === "number" ? { generations: args.generations } : {}),
            ...(typeof args.populationSize === "number" ? { populationSize: args.populationSize } : {}),
            ...(typeof args.reasoningEffort === "string"
              ? { reasoningEffort: args.reasoningEffort as "minimal" | "low" | "medium" | "high" }
              : {}),
            ...(typeof args.label === "string" ? { label: args.label } : {}),
          });
          break;
        case "train_launch_training":
          result = await client.launchTraining(asObj(args.payload));
          break;
        case "train_stop_run":
          result = await client.stopRun(String(args.run_id ?? ""));
          break;
        case "train_list_datasets":
          result = await client.listDatasets(typeof args.project === "string" ? args.project : undefined);
          break;
        case "train_promote_knowledge":
          result = await client.promoteKnowledge(asObj(args.payload));
          break;
        case "train_list_environments":
          result = await client.listEnvironments(typeof args.project === "string" ? args.project : undefined);
          break;
        case "train_create_environment":
          result = await client.createEnvironment({
            name: String(args.name ?? ""),
            slug: String(args.slug ?? ""),
            ...(typeof args.description === "string" ? { description: args.description } : {}),
            ...(args.verifierType === "rubric" || args.verifierType === "hybrid" || args.verifierType === "programmatic"
              ? { verifierType: args.verifierType }
              : {}),
            ...(typeof args.includeStarterDockerfile === "boolean"
              ? { includeStarterDockerfile: args.includeStarterDockerfile }
              : {}),
            ...(typeof args.attachToProject === "string" ? { attachToProject: args.attachToProject } : {}),
          });
          break;
        case "train_list_env_tasks":
          result = await client.listEnvTasks(String(args.slug ?? ""));
          break;
        case "train_add_env_tasks":
          result = await client.addEnvTasks(
            String(args.slug ?? ""),
            Array.isArray(args.tasks) ? args.tasks.map(asObj) : [],
          );
          break;
        case "train_analyze_environment":
          result = await client.analyzeEnvironment(String(args.slug ?? ""), {
            ...(typeof args.focus === "string" ? { focus: args.focus } : {}),
            ...(typeof args.count === "number" ? { count: args.count } : {}),
          });
          break;
        case "train_freeze_environment":
          result = await client.freezeEnvironment(String(args.slug ?? ""), {
            ...(args.bump === "minor" || args.bump === "major" || args.bump === "patch" ? { bump: args.bump } : {}),
            ...(typeof args.version === "string" ? { version: args.version } : {}),
            ...(typeof args.note === "string" ? { note: args.note } : {}),
          });
          break;
        case "train_list_env_snapshots":
          result = await client.listEnvSnapshots(String(args.slug ?? ""));
          break;
        case "train_inspect_run":
          result = await client.inspectRun(String(args.run_id ?? ""), {
            errorsOnly: Boolean(args.errors_only),
            ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
            ...(typeof args.project === "string" ? { project: args.project } : {}),
          });
          break;
        case "train_diff_runs":
          result = await client.diffRuns(String(args.run_a ?? ""), String(args.run_b ?? ""), {
            ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
            ...(typeof args.project === "string" ? { project: args.project } : {}),
          });
          break;
        default:
          throw new Error(`Unknown tool: ${req.params.name}`);
      }
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      };
    }
  });

  return server;
}

export async function runTrainMcpServer(config: TrainAuthConfig = {}): Promise<void> {
  const server = createTrainMcpServer(config);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
