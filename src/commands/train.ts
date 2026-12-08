import type { Command } from "commander";
import { loginTrain, logoutTrain } from "../train/auth.js";
import { createTrainClient } from "../train/client.js";
import { runTrainMcpServer } from "../train/mcp.js";

function jsonEnabled(program: Command, opts: { json?: boolean }): boolean {
  return Boolean(opts.json || program.opts().json);
}

function handleErr(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  process.exitCode = 1;
}

export function registerTrainCommand(program: Command): void {
  const train = program
    .command("train")
    .description("Orchestra Train cloud workbench CLI & MCP server (user-scoped WorkOS PKCE auth)");

  train
    .command("login")
    .description("Sign in to Orchestra Train via browser PKCE flow (shares ~/.config/orchestra-train/credentials.json)")
    .option("--base-url <url>", "Override Orchestra Train URL (default https://optimizemyllm.com)")
    .action(async (opts: { baseUrl?: string; json?: boolean }) => {
      try {
        const result = await loginTrain({ baseUrl: opts.baseUrl });
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(`Signed in to Orchestra Train. Credentials saved to ${result.credentialsPath}`);
          console.log(JSON.stringify(result.whoami));
        }
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("logout")
    .description("Remove saved Orchestra Train credentials")
    .action((opts: { json?: boolean }) => {
      try {
        const removed = logoutTrain();
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify({ ok: true, removed }));
        } else {
          console.log(removed ? "Removed saved Orchestra Train credentials." : "No saved Orchestra Train credentials found.");
        }
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("whoami")
    .description("Show the authenticated Orchestra Train user, org, and actor type")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (opts: { baseUrl?: string; json?: boolean }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const me = await client.whoami();
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify(me, null, 2));
        } else {
          const label = me.displayName ?? me.email ?? me.userId;
          console.log(`${label} (${me.actorType}) · org=${me.orgId} · id=${me.userId}`);
        }
      } catch (err) {
        handleErr(err);
      }
    });

  const projects = train.command("projects").description("List or create Orchestra Train projects");
  projects
    .command("list", { isDefault: true })
    .description("List all Orchestra Train projects")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (opts: { baseUrl?: string; json?: boolean }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const data = await client.listProjects();
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify(data, null, 2));
        } else {
          for (const p of data.projects) {
            console.log(`${p.slug.padEnd(20)}  ${p.name.padEnd(22)}  ${p.environment ?? "no-env"}`);
          }
        }
      } catch (err) {
        handleErr(err);
      }
    });

  projects
    .command("create <name>")
    .description("Create a new Orchestra Train project")
    .option("--template <template>", "Template: wordle-fresh or blank", "wordle-fresh")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (name: string, opts: { template: string; baseUrl?: string; json?: boolean }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const template = opts.template === "blank" ? "blank" : "wordle-fresh";
        const data = await client.createProject(name, template);
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify(data, null, 2));
        } else {
          console.log(`Created project ${data.project.slug} (${data.project.name})`);
        }
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("runs")
    .description("List evaluation and training runs (with solve rate, tokens, who ran it, and how)")
    .option("--project <slug>", "Project slug")
    .option("--running", "Show only currently running jobs")
    .option("--limit <n>", "Max rows to display", "25")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (opts: { project?: string; running?: boolean; limit: string; baseUrl?: string; json?: boolean }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const data = await client.listRuns(opts.project);
        const filtered = opts.running ? data.runs.filter((r) => r.state === "running") : data.runs;
        const limit = Math.max(1, Number(opts.limit) || 25);
        const rows = filtered.slice(0, limit);
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify({ runs: rows }, null, 2));
        } else if (rows.length === 0) {
          console.log("No matching runs.");
        } else {
          for (const r of rows) {
            const pct = typeof r.solve_rate === "number" ? `${(r.solve_rate * 100).toFixed(1)}%` : "—";
            const tok = typeof r.tokens_per_game === "number" ? `${Math.round(r.tokens_per_game)}t` : "—";
            const who = r.actor_name ? `by ${r.actor_name}` : "";
            const how = r.how ? `(${r.how})` : "";
            console.log(`${r.state.padEnd(9)} ${pct.padStart(6)} ${tok.padStart(6)}  ${r.label}  ${who} ${how}`.trimEnd());
          }
        }
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("audit")
    .description("Show the Orchestra Train audit log (who ran what and how)")
    .option("--project <slug>", "Filter to one project slug")
    .option("--limit <n>", "Max events", "30")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (opts: { project?: string; limit: string; baseUrl?: string; json?: boolean }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const data = await client.getAuditLog({ project: opts.project, limit: Number(opts.limit) || 30 });
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify(data, null, 2));
        } else {
          for (const ev of data.events) {
            console.log(`${ev.timestamp.slice(0, 19)}  ${ev.actorName}  [${ev.how}]  ${ev.action}: ${ev.target} (${ev.projectSlug})`);
          }
        }
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("eval")
    .description("Launch a cloud evaluation run on Orchestra Train")
    .requiredOption("--model <id>", "Model ID (e.g. gemini-4-neon, inkling-2-small)")
    .option("--project <slug>", "Project slug")
    .option("--words <n>", "Word count (1-300)", "10")
    .option("--split <split>", "Split: unseen or train", "unseen")
    .option("--effort <level>", "Reasoning effort: minimal, low, medium, high")
    .option("--label <text>", "Custom run label")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(
      async (opts: {
        model: string;
        project?: string;
        words: string;
        split: string;
        effort?: string;
        label?: string;
        baseUrl?: string;
        json?: boolean;
      }) => {
        try {
          const client = createTrainClient({ baseUrl: opts.baseUrl });
          const res = await client.launchEval({
            model: opts.model,
            project: opts.project,
            wordCount: Number(opts.words) || 10,
            split: opts.split === "train" ? "train" : "unseen",
            ...(opts.effort ? { reasoningEffort: opts.effort as "minimal" | "low" | "medium" | "high" } : {}),
            ...(opts.label ? { label: opts.label } : {}),
          });
          console.log(JSON.stringify(res, null, 2));
        } catch (err) {
          handleErr(err);
        }
      },
    );

  train
    .command("gepa")
    .description("Launch a cloud-native GEPA prompt optimization run on Modal")
    .requiredOption("--model <id>", "Student model ID")
    .option("--project <slug>", "Project slug")
    .option("--generations <n>", "Generations", "8")
    .option("--effort <level>", "Reasoning effort: minimal, low, medium, high")
    .option("--label <text>", "Custom run label")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(
      async (opts: {
        model: string;
        project?: string;
        generations: string;
        effort?: string;
        label?: string;
        baseUrl?: string;
      }) => {
        try {
          const client = createTrainClient({ baseUrl: opts.baseUrl });
          const res = await client.launchGepa({
            model: opts.model,
            project: opts.project,
            generations: Number(opts.generations) || 8,
            ...(opts.effort ? { reasoningEffort: opts.effort as "minimal" | "low" | "medium" | "high" } : {}),
            ...(opts.label ? { label: opts.label } : {}),
          });
          console.log(JSON.stringify(res, null, 2));
        } catch (err) {
          handleErr(err);
        }
      },
    );

  train
    .command("stop <runId>")
    .description("Stop an active Orchestra Train run (and cancel its Modal call)")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (runId: string, opts: { baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const res = await client.stopRun(runId);
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("get <path>")
    .description("Perform an authenticated GET against any /api/train/* path")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (path: string, opts: { baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const res = await client.get(path);
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  const envCmd = train.command("env").description("Create empty Harbor environments, add tasks, and run the AI Task Analyst");

  envCmd
    .command("list", { isDefault: true })
    .description("List registered Harbor environments")
    .option("--project <slug>", "Project slug")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (opts: { project?: string; baseUrl?: string; json?: boolean }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const data = await client.listEnvironments(opts.project);
        if (jsonEnabled(program, opts)) {
          console.log(JSON.stringify(data, null, 2));
        } else {
          for (const e of data.environments) {
            console.log(`${String(e.slug).padEnd(24)} ${String(e.name).padEnd(24)} ${String(e.trainTasksCount ?? 0)} train / ${String(e.testTasksCount ?? 0)} test`);
          }
        }
      } catch (err) {
        handleErr(err);
      }
    });

  envCmd
    .command("create <name>")
    .description("Create an empty Harbor environment (0 tasks, starter spec.json)")
    .option("--slug <slug>", "Explicit slug (defaults to kebab-case of name)")
    .option("--description <text>", "Domain description")
    .option("--verifier <type>", "Verifier type: programmatic, hybrid, or rubric", "programmatic")
    .option("--project <slug>", "Attach to this project")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(
      async (
        name: string,
        opts: { slug?: string; description?: string; verifier: string; project?: string; baseUrl?: string },
      ) => {
        try {
          const slug =
            opts.slug ??
            name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, 48);
          const client = createTrainClient({ baseUrl: opts.baseUrl });
          const res = await client.createEnvironment({
            name,
            slug,
            ...(opts.description ? { description: opts.description } : {}),
            verifierType: opts.verifier === "rubric" || opts.verifier === "hybrid" ? opts.verifier : "programmatic",
            includeStarterDockerfile: true,
            ...(opts.project ? { attachToProject: opts.project } : {}),
          });
          console.log(JSON.stringify(res, null, 2));
        } catch (err) {
          handleErr(err);
        }
      },
    );

  envCmd
    .command("tasks <slug>")
    .description("List tasks in a Harbor environment")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (slug: string, opts: { baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const data = await client.listEnvTasks(slug);
        console.log(JSON.stringify(data, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  envCmd
    .command("add-task <slug>")
    .description("Add a task to a Harbor environment")
    .requiredOption("--title <title>", "Task title")
    .requiredOption("--prompt <prompt>", "Task prompt")
    .option("--split <split>", "Split: train or test", "train")
    .option("--difficulty <level>", "Difficulty: easy, medium, or hard", "medium")
    .option("--expected <text>", "Expected output")
    .option("--test-command <cmd>", "Programmatic verification command")
    .option("--rubric <text>", "Rubric criteria")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(
      async (
        slug: string,
        opts: {
          title: string;
          prompt: string;
          split: string;
          difficulty: string;
          expected?: string;
          testCommand?: string;
          rubric?: string;
          baseUrl?: string;
        },
      ) => {
        try {
          const client = createTrainClient({ baseUrl: opts.baseUrl });
          const res = await client.addEnvTasks(slug, [
            {
              title: opts.title,
              prompt: opts.prompt,
              split: opts.split === "test" ? "test" : "train",
              difficulty: opts.difficulty === "easy" || opts.difficulty === "hard" ? opts.difficulty : "medium",
              ...(opts.expected ? { expectedOutput: opts.expected } : {}),
              ...(opts.testCommand ? { testCommand: opts.testCommand } : {}),
              ...(opts.rubric ? { rubric: opts.rubric } : {}),
              source: "manual",
            },
          ]);
          console.log(JSON.stringify(res, null, 2));
        } catch (err) {
          handleErr(err);
        }
      },
    );

  envCmd
    .command("analyze <slug>")
    .description("Run the AI Task Analyst & Recommender agent on a Harbor environment")
    .option("--focus <text>", "Optional focus area")
    .option("--count <n>", "Number of recommended tasks (1-6)", "4")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (slug: string, opts: { focus?: string; count: string; baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const res = await client.analyzeEnvironment(slug, {
          ...(opts.focus ? { focus: opts.focus } : {}),
          count: Number(opts.count) || 4,
        });
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  envCmd
    .command("freeze <slug>")
    .description("Freeze current tasks into an immutable SHA-256 versioned snapshot")
    .option("--bump <level>", "Semver bump: patch, minor, or major", "patch")
    .option("--version <semver>", "Explicit semver version (e.g. 1.1.0)")
    .option("--note <text>", "Optional release note")
    .option("--project <slug>", "Optional project slug for deep UI links")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(
      async (
        slug: string,
        opts: { bump: string; version?: string; note?: string; project?: string; baseUrl?: string },
      ) => {
        try {
          const client = createTrainClient({ baseUrl: opts.baseUrl });
          const bump = opts.bump === "minor" || opts.bump === "major" ? opts.bump : "patch";
          const res = await client.freezeEnvironment(slug, {
            bump,
            ...(opts.version ? { version: opts.version } : {}),
            ...(opts.note ? { note: opts.note } : {}),
            ...(opts.project ? { project: opts.project } : {}),
          });
          console.log(JSON.stringify(res, null, 2));
        } catch (err) {
          handleErr(err);
        }
      },
    );

  envCmd
    .command("snapshots <slug>")
    .description("List immutable frozen snapshots for a Harbor environment")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (slug: string, opts: { baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const res = await client.listEnvSnapshots(slug);
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("inspect <runId>")
    .description("Inspect per-task rollouts for a run (with solve/token summary and deep UI links)")
    .option("--errors", "Show only failed, forced, or rejected tasks")
    .option("--limit <n>", "Max tasks to return", "15")
    .option("--project <slug>", "Project slug for deep UI links")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (runId: string, opts: { errors?: boolean; limit: string; project?: string; baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const res = await client.inspectRun(runId, {
          errorsOnly: Boolean(opts.errors),
          limit: Number(opts.limit) || 15,
          project: opts.project,
        });
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("diff <runA> <runB>")
    .description("Compare two runs task-by-task (gains, regressions, token delta, and deep UI diff link)")
    .option("--limit <n>", "Max gain/regression examples", "20")
    .option("--project <slug>", "Project slug for deep UI links")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (runA: string, runB: string, opts: { limit: string; project?: string; baseUrl?: string }) => {
      try {
        const client = createTrainClient({ baseUrl: opts.baseUrl });
        const res = await client.diffRuns(runA, runB, {
          limit: Number(opts.limit) || 20,
          project: opts.project,
        });
        console.log(JSON.stringify(res, null, 2));
      } catch (err) {
        handleErr(err);
      }
    });

  train
    .command("mcp")
    .description("Start the Orchestra Train stdio MCP server for coding agents")
    .option("--base-url <url>", "Override Orchestra Train URL")
    .action(async (opts: { baseUrl?: string }) => {
      try {
        await runTrainMcpServer({ baseUrl: opts.baseUrl });
      } catch (err) {
        handleErr(err);
      }
    });
}
