# Attempt Memory and optional ISL experiments — observed results

This report records historical discovery, defect-detection, and repair experiments. File names in the results refer to the original experiment workspace. [Protocol](PROTOCOL.md)

## 1. Attempt Memory + deterministic format repair

- **Historical JSON5 failure replay** (`test/attempt-memory.test.js` + direct replay of `.harnesses/.paired-FvuOyD/`): all 4 preserved rejected submissions from the earlier failing `json5` `source-analysis` run pass strict validation immediately under deterministic format normalization (defaulting omitted `unknowns: []`, stripping verified `read_source` line-number prefixes, and aligning unique ±5-line ranges for exact verbatim quotes), without weakening quote verification or touching semantic fields.
- **Live JSON5 `source-analysis` regression check** (same model `gemini-3.1-flash-lite-preview`, same budgets `300s`/`120s`/`1M`/`2`, unchanged acceptance tests): **PASS** on Attempt 1, Submission 1 in `21.24s` (`246,602` tokens, `58,517` uncached) + cross-workspace MCP reuse **PASS**. *(Counted as a regression check on a historical failure, not proof of general improvement.)*
- **Fresh semantic failure repair** (`bench/attempt-memory/fresh-semantic-repair.mjs`, evidence in `.harnesses/fresh-repair-latest.json`): Attempt 1 injected a real semantic failure on `hjson/hjson-js` (right entrypoint `bin/hjson` and `sourceFinding`, wrong `argv: ["{input}"]` omitting `-json` → real Docker strict-JSON acceptance failure). Both conditions repaired on Attempt 2:
  - `with-attempt-memory`: **PASS**, 4 tool calls, `60.70s`, `242,880` tokens (`62,899` uncached).
  - `without-attempt-memory`: **PASS**, 5 tool calls, `51.07s`, `223,279` tokens (`49,423` uncached; ran second with warmer cache).

## 2. Experiment 1: 2×2 Factorial Discovery (`A / B / C / D`)

Same model (`gemini-3.1-flash-lite-preview`), identical budgets (`300s` wall, `120s`/attempt, `1,000,000` tokens, `2` attempts), Attempt Memory enabled on all arms, unchanged independent acceptance checks, and `@isl-lang/parser`-verified `.isl` contracts (`harnesses/contracts/*.isl`). Evidence: `.harnesses/isl-factorial-latest.json`.

| Repo | Arm | Result | Attempts / Subs | Wall Time (Analysis) | Total Tokens (Uncached) | Reuse | Notes |
|---|---|---|---:|---:|---:|---|---|
| `hjson/hjson-js` | **A** `source-only` | **PASS** | 1 / 1 | **43.73s** (0s) | 273,272 (**64,608**) | PASS | Clean 1st attempt |
| `hjson/hjson-js` | **B** `source-analysis` | **PASS** | 2 / 4 | 122.87s (3.17s) | 576,178 (113,922) | PASS | Attempt Memory fixed missing `sourceFinding`; format repair defaulted `unknowns` |
| `hjson/hjson-js` | **C** `source-only + ISL` | **PASS** | 1 / 1 | 72.15s (0s) | **272,994** (121,618) | PASS | Contract read |
| `hjson/hjson-js` | **D** `source-analysis + ISL` | **PASS** | 1 / 1 | 103.23s (3.16s) | 339,123 (69,138) | PASS | Contract + findings read |
| `json5/json5` | **A** `source-only` | **PASS** | 1 / 1 | **14.34s** (0s) | **181,448** (**34,171**) | PASS | Format repair fixed off-by-one line range (`64..65` → `64..66`) |
| `json5/json5` | **B** `source-analysis` | **PASS** | 1 / 2 | 109.64s (2.62s) | 348,534 (43,879) | PASS | In-session retry |
| `json5/json5` | **C** `source-only + ISL` | **PASS** | 1 / 1 | 53.98s (0s) | 183,556 (52,703) | PASS | Contract read |
| `json5/json5` | **D** `source-analysis + ISL` | **PASS** | 2 / 3 | 158.06s (2.61s) | 642,017 (139,064) | PASS | Attempt Memory fixed live runtime `ENOENT` from `argv: ["lib/cli.js","{input}"]` |

**Finding**: All **8 / 8** runs passed unattended and passed cross-workspace MCP reuse (including 2 live Attempt Memory repairs and 1 live format repair). For simple single-entrypoint CLI discovery, **Arm A (`source-only`) remained fastest and cheapest**; adding source analysis (`B`), ISL (`C`), or both (`D`) did not beat `source-only` on latency or token usage.

## 3. Experiment 2: 10-Defect Stateful Invoice Partial-Payments Benchmark

Evidence: `.harnesses/isl-defect-benchmark-latest.json`. Contract: [invoice-ability.isl](invoice-ability.isl) (`@isl-lang/parser` valid: `true`, `0` errors).

| Checker | Defects Caught (of 10) | False Alarms (of 3 valid) | Extra Runtime | Notes |
|---|---:|---:|---:|---|
| **Existing unit tests alone** | **2 / 10** | 0 / 3 | — (`1.56 ms` base) | Caught `D08-early-paid-status`, `D09-stuck-partial-status`; missed 8 stateful invariants |
| **Existing tests + Optional ISL** | **10 / 10** | 0 / 3 | `+0.85 ms` | Caught all 10 with exact violated ISL requirement IDs (`50` lines `.isl` + reusable verifier) |
| **Existing tests + Ordinary JS assertions** | **10 / 10** | 0 / 3 | `+0.52 ms` | Caught the exact same 10/10 at lower runtime and smaller footprint (`38` lines plain JS) |

*Note*: During setup, both ISL and ordinary assertions also caught an accidental real bug in `benign-refactor-map`'s legacy migration (empty payment map for a pre-existing `PAID` invoice), which was fixed before the final 0/3 false-alarm measurement.

## Honest Verdict

- **Attempt Memory + deterministic format repair** earned its place in ExoSkill immediately: it turned prior formatting and semantic retry failures into structured cross-attempt evidence and delivered `8/8` unattended passes including 2 real live Attempt-2 repairs (`hjson` Arm B, `json5` Arm D).
- **Optional ISL** caught 8 stateful defects missed by basic unit tests with zero false alarms, **but** equivalent ordinary JS assertions caught the exact same 10/10 defects slightly faster and with less code, and ISL did not beat `source-only` on CLI discovery. Keep ISL strictly **optional** (`--isl`), not a required dependency, until a multi-stack or multi-update evolution benchmark shows an advantage over ordinary assertions.
- **Release status**: Private preview only; ShipGate release verification has not been run (`releaseVerdict: "NOT_EVALUATED"`).
