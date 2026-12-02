# Paired unattended GitHub discovery experiment — frozen protocol

This protocol is frozen before running the live paired experiment.

## Question

Given a fresh public GitHub repository with **zero manually written integration instructions** and a fixed time, token, and attempt budget, can ExoSkill unattendedly investigate the repository, derive a valid recipe, package an isolated MCP capability, validate it against independent host-owned acceptance checks, repair a failed first attempt if needed, and reuse the resulting capability in a second workspace without rebuilding?

And how do the two discovery modes compare under identical budgets on the same pinned commit and model?

1. **With built-in source analysis (`source-analysis`)**: ExoSkill runs offline static JavaScript analysis inside its locked Docker analyzer image before authoring, provides source-bound import/require findings through `get_source_findings`, and requires the proposed entrypoint to cite a matching finding. Analysis time is charged to this arm's total elapsed time.
2. **Without built-in source analysis (`source-only`)**: ExoSkill skips static analysis and exposes only `list_source`, `read_source`, and `submit_recipe`.

## Held-out repository

- Repository: `https://github.com/hjson/hjson-js`
- Pinned commit: `5734a70a17b94f12b59081aa6fdf966aac066b23`
- Profile: `hjson-to-json` (dependency-free Node CLI that converts one Hjson file to strict JSON on stdout)
- Registry status: no Hjson recipe exists in `harnesses/argv/`.

## Identical controls and budgets

Both arms receive identical limits and isolation:

- Same pinned commit SHA (identical `archiveSha256` verified in the report).
- Same agent host (`codex` or `gemini`) and same requested model.
- Agent tools restricted solely to `recipe-author` MCP (`list_source`, `read_source`, `submit_recipe`, plus `get_source_findings` in `source-analysis`). Shell, filesystem, web search, and subagent tools are disabled.
- Wall-clock budget: `300,000 ms` (5 minutes per arm, including source acquisition, static analysis when enabled, authoring/repair, Docker runtime packaging, and acceptance validation).
- Per-attempt timeout: `120,000 ms` (2 minutes).
- Token budget: `1,000,000` total tokens per arm (input + output). Cached and uncached tokens are reported separately alongside totals.
- Max attempts: `2`. Attempt 2 runs automatically only if Attempt 1 fails contract, build, or independent validation, receiving the saved diagnostics and previous draft.
- Zero manual recipe edits and zero human intervention.
- Separate clean workspace per arm so generated packs never collide.

## Independent acceptance and reuse checks

All fixtures and assertions are host-owned and frozen in `src/capability/argv-runtime.js` and `bench/recipe-authoring/reuse.mjs`:

1. Three independent Hjson inputs (comments, unquoted strings, nested structures, UTF-8 escapes, negative floats) compared by `isDeepStrictEqual` against expected JSON values.
2. Invalid Hjson rejected without creating an output file.
3. Existing output overwrite refused.
4. For every passing arm, `bench/recipe-authoring/reuse.mjs` invokes the generated `argv-server.js` over standalone MCP stdio in a brand-new second workspace without rebuilding, converting a fourth independent Hjson fixture.

## Reporting and limits

- Record every attempt, submission, tool call count, elapsed time (including analysis overhead), total/cached/uncached tokens, repair count, reuse pass/fail, and infrastructure errors separately from integration failures.
- Record whether the analysis Docker image was warm before the run.
- This is an `N = 1` paired comparison on a single held-out repository (`hjson/hjson-js`). It tests unattended end-to-end execution and gives one paired data point, not statistical generalization across arbitrary repositories.
- Release verification (`ShipGate`) remains separate (`releaseVerdict: "NOT_EVALUATED"`).
