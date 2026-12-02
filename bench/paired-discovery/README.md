# Paired unattended GitHub discovery — observed results

This report summarizes two historical discovery trials. The paired discovery protocol describes their conditions and acceptance criteria. [Protocol](PROTOCOL.md)

## Setup and host availability

Both paired runs used identical frozen code, identical budgets (`300s` wall-clock, `120s` per attempt, `1,000,000` total tokens, `2` max attempts), identical isolated MCP-only tool access (`recipe-author` only; shell, filesystem, web search, and subagent tools excluded), zero manually written recipes, and zero human intervention.

- **Agent host / model**: Gemini CLI (`gemini-3.1-flash-lite-preview`). Codex CLI was unavailable due to usage quota exhaustion (`try again at 8:52 AM`), Claude Code returned a billing error, and an initial `gemini-3-flash-preview` trial hit daily model quota mid-run (`infrastructureFailure: true`, evidence preserved in `.harnesses/.paired-OGEMQu/result.json`).
- **Analysis Docker image**: warm before both runs (`analysisImageWarmBeforeRun: true`). Static analysis runtime is charged inside the `source-analysis` arm's `totalMs`.

## Trial 1: `https://github.com/hjson/hjson-js` (held-out, `analysis-first`)

Commit `5734a70a17b94f12b59081aa6fdf966aac066b23` (`archiveSha256: 7059a9b8cd2876cb48615beeb0bab19d13f8260faa7e8d626a0e02a833ece3b6`, verified identical across arms). Evidence: `.harnesses/.paired-PgNOZJ/result.json`.

| Metric | `source-analysis` | `source-only` |
|---|---:|---:|
| Unattended result | **PASS** | **PASS** |
| Within budget | yes | yes |
| Attempts / submissions | 1 / 1 | 1 / 1 |
| Manual edits / interventions | 0 / 0 | 0 / 0 |
| Tool calls | 5 | 4 |
| Source analysis time / findings | 3.14s / 13 | 0s / — |
| Authoring time | 50.28s | 59.89s |
| **Total wall time** | **58.80s** | **64.29s** |
| Total tokens (cached / uncached) | 292,500 (83,854 / 208,646) | 275,497 (210,712 / 64,785) |
| Cross-workspace MCP reuse (no rebuild) | **PASS** (0.78s) | **PASS** (0.86s) |

Both arms independently discovered the extensionless Node shebang entrypoint `bin/hjson` and the `-json` flag, cited lines 29 and 81 of `bin/hjson`, packaged the identical content-addressed runtime image (`sha256:897109d0e17c75e15fc43c5130369d4dea2b2d11eae7050b19bf50c45b5b5cf2`), passed all three independent Hjson conversion checks plus invalid-input and overwrite checks, and converted a fourth Hjson fixture over standalone MCP stdio in a separate workspace without rebuilding.

## Trial 2: `https://github.com/json5/json5` (counterbalanced, `source-first`)

Commit `6d21f2f86f58379171dbbadc5b00d0ae17ab9919` (`archiveSha256: c1aeceaeee8875a67af8380b9b6212f19bf65832a794103564b9b5d2d9206994`, verified identical across arms). Evidence: `.harnesses/.paired-FvuOyD/result.json`.

| Metric | `source-only` | `source-analysis` |
|---|---:|---:|
| Unattended result | **PASS** | **FAIL** |
| Within budget | yes | yes |
| Attempts / submissions | 1 / 2 | 2 / 4 |
| Manual edits / interventions | 0 / 0 | 0 / 0 |
| Tool calls | 5 | 14 |
| Source analysis time / findings | 0s / — | 2.67s / 16 |
| Authoring time | 82.53s | 180.36s |
| **Total wall time** | **86.98s** | **184.01s** |
| Total tokens (cached / uncached) | 277,546 (186,109 / 91,437) | 774,415 (590,914 / 183,501) |
| Cross-workspace MCP reuse (no rebuild) | **PASS** (0.92s) | — |

In `source-only`, Submission 1 was rejected for omitting `unknowns`, and the agent self-repaired on Submission 2, built the runtime image (`sha256:567f981035e0f73eca67c32e25a150d1f3ee774eaa9a6dd48b69b7ff35c2a753`), passed all conversion/negative checks, and passed cross-workspace MCP reuse without rebuilding.

In `source-analysis`, the agent identified the right entrypoint (`lib/cli.js`), right argument (`["{input}"]`), and valid `sourceFinding` (`8a97cee833c3377fd0a7`) on Submission 1, but failed contract formatting: Attempt 1 spent its two submissions on a line-range mismatch followed by a missing `unknowns` field; Attempt 2 ran automatically (`repair-recipe`), received only the summary `"Agent did not submit a valid recipe"` (not the rejected draft/error), and copied `read_source` line-number prefixes into `quote`.

## What this establishes — and what it does not

- **Established**: Fully unattended, zero-intervention GitHub URL → isolated Docker MCP capability → independent acceptance → cross-workspace reuse succeeded repeatedly across two distinct repositories (`hjson/hjson-js` CommonJS shebang CLI and `json5/json5` ESM CLI), passing 3 of 4 unattended arms within budget.
- **Not established**: Built-in static source analysis did **not** outperform `source-only` in this two-repo pilot (`1/2` pass vs `2/2` pass). On `hjson/hjson-js`, `source-analysis` was 5.5s faster end-to-end (58.8s vs 64.3s) while using slightly more total tokens (292.5k vs 275.5k). On `json5/json5`, `source-analysis` lost to contract-formatting friction in the retry handoff. Demonstrating whether static source analysis yields a measurable advantage requires fixing rejected-submission diagnostics across repair attempts and evaluating larger multi-entrypoint repositories (e.g., 5+ repos across hosts).
- **Release status**: Separate from subsystem and benchmark checks (`releaseVerdict: "NOT_EVALUATED"`).
