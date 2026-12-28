import { chmodSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

import { localSftRecipeRegistry } from "../local-sft/index.js";
import { TINKER_LORA_SCOPE, tinkerSftRecipeRegistry } from "../tinker-sft/index.js";
import { TINKER_PRICE_CATALOG } from "../tinker-sft/catalog.js";
import {
  type PortableTrainingPlan,
  type PortableTrainingRecipe,
  verifyPortableTrainingPlan,
} from "../training-plan/index.js";

export const TRAINING_BACKEND_COMPILE_SCHEMA = "understudy.training.backend_compile.v1";

export const TrainingBackendIdSchema = z.enum(["mlx-local", "tinker"]);
export type TrainingBackendId = z.infer<typeof TrainingBackendIdSchema>;

export type BackendCompileReceipt = {
  schema_version: typeof TRAINING_BACKEND_COMPILE_SCHEMA;
  generated_at: string;
  plan_id: string;
  plan_path: string;
  plan_sha256: string;
  split_hash: string;
  recipe_id: string;
  evaluator: string;
  backend: TrainingBackendId;
  compatible: boolean;
  adapter_implemented: boolean;
  execution_ready: boolean;
  blocked_reasons: string[];
  /** Truthful limits that do not block this backend but do bound what its result means. */
  portability_notes: string[];
  model_resolution: {
    strategy: "cached_local_default" | "provider_live_catalog";
    requested_profile: string;
    concrete_model: null;
  };
  execution: Record<string, unknown>;
  budget: {
    approved_max_usd: number;
    spend_incurred_usd: 0;
    provider_called: false;
    upload_performed: false;
    remote_job_created: false;
    requires_explicit_upload_consent: boolean;
    requires_explicit_spend_consent: boolean;
  };
  cleanup: Record<string, unknown>;
  artifact_manifest: Array<{
    role: string;
    sha256: string;
    size_bytes: number;
    row_count: number;
  }>;
  receipt_path: string;
};

export type CompileTrainingBackendOptions = {
  planPath: string;
  backend: TrainingBackendId;
  outputPath?: string;
  now?: Date;
  platform?: NodeJS.Platform;
  architecture?: string;
};

function backendContract(
  backend: TrainingBackendId,
  plan: PortableTrainingPlan,
  recipe: PortableTrainingRecipe,
  platform: NodeJS.Platform,
  architecture: string,
  now: Date,
): Pick<BackendCompileReceipt, "compatible" | "adapter_implemented" | "execution_ready" | "blocked_reasons" | "portability_notes" | "model_resolution" | "execution" | "cleanup"> {
  const compatible = recipe.supportedBackends.includes(backend);
  if (backend === "mlx-local") {
    const runtimeReady = platform === "darwin" && architecture === "arm64";
    const executorImplemented = compatible && plan.recipe_id in localSftRecipeRegistry;
    return {
      compatible,
      adapter_implemented: executorImplemented,
      execution_ready: executorImplemented && runtimeReady,
      blocked_reasons: [
        ...(!compatible ? [`Recipe ${plan.recipe_id} has no MLX executor.`] : []),
        ...(compatible && !executorImplemented ? [
          `Recipe ${plan.recipe_id} is not implemented by understudy training run-local-sft`
            + ` (implemented: ${Object.keys(localSftRecipeRegistry).join(", ")}).`,
        ] : []),
        ...(executorImplemented && !runtimeReady ? ["MLX local SFT requires Apple Silicon."] : []),
      ],
      portability_notes: [],
      model_resolution: {
        strategy: "cached_local_default",
        requested_profile: plan.model_profile,
        concrete_model: null,
      },
      execution: {
        transport: "local_process",
        command: "understudy training run-local-sft",
        plan_argument: plan.plan_path,
        network_policy: "offline",
        evaluator: recipe.evaluator,
      },
      cleanup: {
        remote_resources: [],
        local_artifacts_retained: ["adapter", "baseline_evaluation", "heldout_evaluation", "run_receipt"],
      },
    };
  }
  const tinkerImplemented = compatible && plan.recipe_id in tinkerSftRecipeRegistry;
  const priceBasisStale = now.getTime() >= Date.parse(TINKER_PRICE_CATALOG.expires_at);
  return {
    compatible,
    adapter_implemented: tinkerImplemented,
    execution_ready: false,
    blocked_reasons: [
      ...(!compatible ? [`Recipe ${plan.recipe_id} has no Tinker executor.`] : []),
      ...(compatible && !tinkerImplemented ? [
        `Recipe ${plan.recipe_id} is not implemented by understudy training run-tinker-sft`
          + ` (implemented: ${Object.keys(tinkerSftRecipeRegistry).join(", ")}).`,
      ] : []),
      ...(tinkerImplemented && plan.maximum_spend_usd === 0 ? [
        "No remote spend is approved in this local-only plan; select Tinker and approve a live cap.",
      ] : []),
      ...(tinkerImplemented && priceBasisStale ? [
        `The bundled Tinker price basis expired at ${TINKER_PRICE_CATALOG.expires_at}; refresh it before spending.`,
      ] : []),
      ...(tinkerImplemented ? [
        "Execution readiness requires a fresh live model catalog, TINKER_API_KEY, upload consent, and spend consent.",
      ] : []),
    ],
    portability_notes: tinkerImplemented ? [
      "This LoRA trains the unembedding layer (train_unembed), which Fireworks LoRA addons cannot host:"
        + " embedding target modules are unsupported and lm_head is accepted only for specific base families."
        + " The trained adapter therefore stays on Tinker; only the plan, split, and evaluator are portable.",
    ] : [],
    model_resolution: {
      strategy: "provider_live_catalog",
      requested_profile: plan.model_profile,
      concrete_model: null,
    },
    execution: {
      transport: "tinker_python_sdk",
      command: "understudy training run-tinker-sft",
      service_preflight: "ServiceClient.get_server_capabilities_async",
      training_client: "ServiceClient.create_lora_training_client_async",
      dataset_conversion: "conversation_to_datum",
      loss_mask: "last_assistant_message",
      lora_scope: TINKER_LORA_SCOPE,
      evaluator: recipe.evaluator,
      checkpoint_contract: "one_hour_sampler_weights",
    },
    cleanup: {
      required: true,
      checkpoint_ttl_seconds: 3_600,
      provider_resources: ["sampler_weights"],
      verified_by: "tinker run receipt",
    },
  };
}

export function compileTrainingBackend(options: CompileTrainingBackendOptions): BackendCompileReceipt {
  const backend = TrainingBackendIdSchema.parse(options.backend);
  const verified = verifyPortableTrainingPlan(options.planPath);
  const now = options.now ?? new Date();
  const contract = backendContract(
    backend,
    verified.plan,
    verified.recipe,
    options.platform ?? process.platform,
    options.architecture ?? process.arch,
    now,
  );
  const receiptPath = resolve(options.outputPath ?? join(verified.root, `backend-${backend}.json`));
  if (receiptPath === verified.path || dirname(receiptPath) !== verified.root) {
    throw new Error("Backend compile receipt must stay inside the immutable plan root.");
  }
  const receipt: BackendCompileReceipt = {
    schema_version: TRAINING_BACKEND_COMPILE_SCHEMA,
    generated_at: now.toISOString(),
    plan_id: verified.plan.plan_id,
    plan_path: verified.path,
    plan_sha256: verified.planSha256,
    split_hash: verified.plan.split_hash,
    recipe_id: verified.plan.recipe_id,
    evaluator: verified.plan.evaluator,
    backend,
    ...contract,
    budget: {
      approved_max_usd: backend === "mlx-local" ? 0 : verified.plan.maximum_spend_usd,
      spend_incurred_usd: 0,
      provider_called: false,
      upload_performed: false,
      remote_job_created: false,
      requires_explicit_upload_consent: backend !== "mlx-local",
      requires_explicit_spend_consent: backend !== "mlx-local",
    },
    artifact_manifest: [verified.artifacts.train, verified.artifacts.validation, verified.artifacts.heldout]
      .map((artifact) => ({
        role: artifact.artifact_role,
        sha256: artifact.sha256,
        size_bytes: artifact.size_bytes,
        row_count: artifact.row_count,
      })),
    receipt_path: receiptPath,
  };
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(receiptPath, 0o600);
  return receipt;
}
