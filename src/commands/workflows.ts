import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Command } from "commander";

import { emitResult, runAction } from "../internal/output.js";
import { packagePath } from "../internal/package-root.js";

const recipe = "optimize-workload";
const files = ["workflow.ts", "workload.ts"];

function initWorkflow(name: string, directory: string): string {
  if (name !== recipe) throw new Error(`Unknown workflow "${name}". Choose ${recipe}.`);
  const root = process.cwd();
  const destination = resolve(root, directory);
  const path = relative(root, destination);
  if (!path || isAbsolute(path) || path.split(sep)[0] === "..") {
    throw new Error("Choose a new directory under the current project directory.");
  }

  // Check the complete template before creating anything in the project.
  const templates = files.map(file => readFileSync(packagePath("runtime-assets", "workflows", recipe, file)));
  let current = root;
  for (const part of path.split(sep)) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`Workflow paths cannot contain symbolic links: ${current}`);
    if (stat && current === destination) throw new Error(`Destination already exists: ${destination}`);
    if (stat && !stat.isDirectory()) throw new Error(`Expected a directory: ${current}`);
    if (!stat) mkdirSync(current);
  }
  files.forEach((file, i) => writeFileSync(join(destination, file), templates[i], { flag: "wx" }));
  return destination;
}

export function registerWorkflowsCommand(program: Command): void {
  const workflows = program.command("workflows").description("Set up Orchestra workflows in your project");
  workflows.command("init <recipe>")
    .description(`Copy the ${recipe} workflow into a new directory without running it`)
    .option("--dir <directory>", "New directory inside the current project", `workflows/${recipe}`)
    .action(async function (this: Command, name: string, opts: { dir: string }) {
      await runAction(this, async () => {
        const dir = initWorkflow(name, opts.dir);
        emitResult(this, `Created ${files.join(" and ")} in ${dir}`, { ok: true, recipe, dir, files });
      });
    });
}
