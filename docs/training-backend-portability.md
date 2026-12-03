# Training backend portability

One immutable portable plan (`understudy.training.plan.v1`) compiles to a
backend receipt (`understudy.training.backend_compile.v1`) for `mlx-local`
and Tinker. Compilation performs no provider work: no
upload, no spend, no provider call. Its only job is to say, truthfully, what
would happen if the plan were executed on that backend.

This note records what "the same plan on another backend" does and does not
guarantee, and which readiness claims the compiler is allowed to make.

The managed remote-training backend (`fireworks`, run through a hosted training
API) has been removed: that service is shut down, so `compile-backend` no longer
accepts it. The portable recipe registry and the environment-proposal schema
still list `fireworks` as a compatibility id; nothing in this repo can execute
it.

## What is portable, and what is not

Portable across backends:

- the plan and its content-addressed artifacts (`plan_sha256`, `split_hash`),
- the train/validation/heldout split and the leakage group field,
- the evaluator and the promotion thresholds,
- the receipt shape used to compare runs.

Not portable:

- **the trained adapter.** Tinker returns time-limited sampler weights (one
  hour) referenced by a `tinker://` checkpoint path; MLX writes a local
  adapter. Neither is an artifact the other backend can host.
- **the concrete base model.** Each backend resolves a model from its own live
  catalog at execution time, so `model_resolution.concrete_model` stays `null`
  at compile time.

Comparing backends therefore means comparing *receipts* — the same plan, the
same held-out split, the same evaluator — not moving weights between them.

### Tinker `train_unembed`

The Tinker runtime trains attention, MLP, and the unembedding layer, and the
scope is now sent explicitly (`TINKER_LORA_SCOPE` in `src/tinker-sft/index.ts`),
carried into the run request, echoed in the run receipt, and rejected if the
receipt reports a scope the run did not approve.

Making the knob explicit matters because it is the one training choice with a
cross-provider consequence: a LoRA that adapts the unembedding layer cannot be
hosted as a Fireworks LoRA addon. Fireworks' custom-addon documentation excludes
embedding target modules and supports `lm_head` only for specific base families.

The compile receipt states this in `portability_notes` for the Tinker backend
instead of implying the adapter is interchangeable.

**Deferred decision (not made here).** Setting `train_unembed=false` would make
a Tinker-trained adapter closer to Fireworks' accepted target-module set, at an
unmeasured quality cost, and would not by itself make the adapter deployable
(the export/convert/upload path does not exist). Flipping the default is a
training-quality and deployment-architecture decision with no evidence in this
repo to settle it, so the value stays at the provider default and the
consequence is disclosed. Whoever takes that decision should change the single
constant, not the runtime call sites.

## Readiness claims the compiler may make

| Field | Meaning |
| --- | --- |
| `compatible` | The portable recipe declares support for this backend. |
| `adapter_implemented` | An executor for this recipe exists **in this repo** (`localSftRecipeRegistry` or `tinkerSftRecipeRegistry`). |
| `execution_ready` | The run could start now with no further approval or live check. |
| `blocked_reasons` | Everything that would stop the run, each locally checkable. |
| `portability_notes` | Truthful limits that do not block the run but bound what its result means. |

Declared support is not an implementation: `chat_sft_exact_response_v1` names
`mlx-local` and `tinker` as supported backends, but only `gsm8k_chat_sft_v1` has
a local or Tinker executor today. Those receipts report
`adapter_implemented: false` and name the CLI command that would have to grow
the recipe, rather than reporting a run that would fail at launch.

Tinker stays `execution_ready: false` at compile time. It requires a fresh live
model catalog, `TINKER_API_KEY`, upload consent, spend consent, and a price
basis that has not expired (`TINKER_PRICE_CATALOG.expires_at`, reported as a blocker once stale).

## Known gaps left open

- `text_classification_exact_label_v1` declares only the removed `fireworks`
  backend, so no backend in this repo can execute it, although its environment
  proposal still reports a compatible backend.
