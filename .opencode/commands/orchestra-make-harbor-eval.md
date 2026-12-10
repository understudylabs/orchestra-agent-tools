---
description: Author and validate a Harbor 1.4 separate-verifier eval
agent: build
---

Use the `make-harbor-eval` skill (`skills/make-harbor-eval/SKILL.md`) to author,
calibrate, and validate a canonical Harbor 1.4 (`schema_version = "1.4"`)
separate-verifier eval with HUD tri-state verdicts (`pass | fail | infra_error`),
World Snapshot `W0`, 3 model-blind calibration cards, and a 3-Point
Anti-Reward-Inversion Gate receipt (`nop=0%`, `oracle=100%`, `decoy=0%`,
`CanonicalGroupSplitGuard`).
