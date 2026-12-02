# Optional ISL in ExoSkill — frozen experimental protocol

Two controlled experiments evaluate whether optional ISL behavioral contracts improve ExoSkill beyond simpler alternatives.

## Experiment 1: 2×2 Factorial Discovery (`A / B / C / D`)

Compare four discovery configurations on the exact same pinned repositories, model, fixed budgets (`300s` wall-clock, `120s` per attempt, `1,000,000` total tokens, `2` max attempts), isolated MCP-only agent sandbox, Attempt Memory, and **unchanged** host-owned acceptance checks:

| Arm | Configuration | Question |
|---|---|---|
| **A** | `source-only` | Current baseline |
| **B** | `source-analysis` | Does built-in static source analysis help? |
| **C** | `source-only + isl` | Does an optional ISL behavioral contract help? |
| **D** | `source-analysis + isl` | Do source analysis and ISL work better together? |

- **Repositories**: `https://github.com/hjson/hjson-js` (`5734a70a17b94f12b59081aa6fdf966aac066b23`) and `https://github.com/json5/json5` (`6d21f2f86f58379171dbbadc5b00d0ae17ab9919`).
- **Optional ISL contracts**: `harnesses/contracts/hjson-to-json.isl` and `harnesses/contracts/json5-to-json.isl`, verified syntactically valid by `@isl-lang/parser`. Contracts specify behavioral requirements only (strict JSON stdout, invalid-input rejection, no overwrites) and never reveal repo filenames or CLI flags.
- **Reuse**: Every passing arm is verified in a fresh second workspace via `bench/recipe-authoring/reuse.mjs` without rebuilding.

## Experiment 2: 10-Defect Stateful Ability Benchmark (`Tests` vs `Tests + ISL` vs `Tests + Ordinary Assertions`)

Domain: stateful Invoice Partial-Payments ability (`bench/isl-experiment/invoice-store.mjs`) with 10 realistic injected defects (overpayment, duplicate charges, non-atomic persistence crash, legacy migration corruption, non-positive payment, paying a VOID invoice, ledger rounding drift, early PAID status, stuck PARTIALLY_PAID status, conflicting idempotency replay) plus 3 valid implementations (baseline + 2 benign refactors to measure false alarms).

Compare:
1. Existing unit tests alone.
2. Existing unit tests + optional ISL contract verifier (`bench/isl-experiment/invoice-ability.isl`, verified by `@isl-lang/parser`).
3. Existing unit tests + equivalent ordinary JavaScript assertions (same rules, no ISL parser).

Report defects caught (`X/10`), false alarms (`Y/3`), runtime overhead, code footprint, and diagnostic precision honestly. Release verification (`ShipGate`) remains strictly separate (`releaseVerdict: "NOT_EVALUATED"`).
