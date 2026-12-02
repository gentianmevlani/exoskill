# Exo Skeleton artifact analysis

Static inspection records observations about an artifact. Exo Skeleton executes reviewed recipes in Docker and validates their outputs independently.

## Implemented

| Project | Integration class | Working capability |
|---|---|---|
| FFmpeg | Existing specialized video adapter | Generate, resize, trim, transform, inspect video; PNG thumbnails |
| Google Brotli | Shared declarative native-CLI adapter | Compress/decompress; independent lossless byte check |
| jq | Same declarative adapter | JSON filtering/aggregation; expected-byte and valid-JSON checks |

The new native adapter uses reviewed JSON recipes for build steps, declared executables, typed parameters, argv templates and output checks. Templates become individual argv tokens, never host shell commands. Both new projects use this same compiler/runtime class. Builds and execution retain the existing offline, non-root Docker boundary. Unknown repositories still require a reviewed recipe; automatic unfamiliar-repository discovery is not implemented.

jq's first static build failed because the distribution lacked a static Oniguruma library. Its data recipe was corrected to a JSON-only build with regex functions disabled. This happened before the replay. Do not interpret the replay's zero manual interventions as zero work authoring recipes.

## Optional analysis path

```sh
# Import from a reviewed recipe.
exoskill harness import https://github.com/google/brotli --root /path/to/project

# Inspect the built executable.
exoskill harness import https://github.com/google/brotli --root /path/to/another-project --inspect-artifact

# Recorded evidence is also accepted, bound to the source artifact.
exoskill harness import https://github.com/google/brotli --root /path/to/third-project --analysis /path/to/analysis.json
```

Exo Skeleton builds the binary, then runs static inspection offline before generating the adapter. It prepares the analyzer image from a locked dependency set on first use. The analysis container receives the target as a read-only file.

The evidence envelope retains:

- Source archive digest and a separate digest for the inspected binary.
- `compiled-from` relationship identifying the runtime image and binary.
- Producer/version/operation, evidence ID, elapsed time and original raw result.
- Observations, hypotheses, limitations and unknowns in their original record.
- Explicit `completed`, `partial`, `unavailable` or `failed` state.

The adapter checks a reported subject digest when present. Wrong-artifact or unreviewed-version evidence is rejected. Original source and derived binary identities are never substituted for one another. `observed-output` means that this producer output was observed, not that every hypothesis inside it is established fact. Records remain local and unsigned.

Recipe commands and permissions come from the reviewed recipe. Output verification always runs. An unavailable analyzer records its limitations and the recipe can still be tested. Choose either `--analysis FILE` or `--inspect-artifact`.

This inspection supports built ELF artifacts and reports bounded static hypotheses. Use [GitHub discovery](../recipe-authoring/README.md#github-discovery) for source analysis.

## Executed results

`npm test`: **52 passed**.

`node bench/source-analysis/mcp-demo.mjs` runs independent expected-byte checks. Both native MCP adapters passed.

`node bench/source-analysis/replay.mjs` replays all three reviewed recipes with and without artifact analysis. The original replay passed **3/3** in each condition. Its analysis phases totaled approximately **5.30 seconds**. The report records evidence IDs, input and binary hashes, image IDs, limitations, and stage timings.

The replay used previously downloaded sources, cached dependencies, and one ordered run per condition. Its measurements cover compatibility, provenance, and analysis overhead.

`ENGINE-FREEZE.json` preserves the preliminary compiler snapshot. Each replay writes its own engine and input hashes to `FROZEN.json`.

## Live agent evidence

The original experiment ran the video MCP adapter through Codex and Claude. The results below refer to that run.

Live Codex successfully used generated video MCP tools to generate a clip, resize it, extract a thumbnail and inspect output. Two independent artifact checks passed. One invalid thumbnail argument was rejected and the agent corrected it without human help. The smoke configured only that MCP server, disabled shell/multi-agent tools and retained a read-only agent sandbox. Scoped approval applied to those three requested video operations; global host configuration was not changed.

Claude connected to the MCP server, but inference was rejected with HTTP 403 `oauth_not_allowed_for_organization`; it used no model tokens. That is a host/account result, not a failed media capability. No account or billing settings were changed.

The Codex smoke used the CLI's default model. Its event stream did not expose a resolved model ID or monetary cost; those fields remain null. This is live integration evidence, not a reproducible matched-model benchmark. Raw events preserve the initial permission-denied attempt and successful scoped-approval run separately.

Local evidence:

- `.harnesses/agent-codex-video-latest.json` and its referenced event stream/output workspace.
- `.harnesses/.agent-video-*` workspaces preserve all smoke attempts, including host failures.
- New native MCP checks write `.harnesses/analysis-native-mcp.json`.
- New replay runs write `.harnesses/analysis-replay-latest.json` and a run directory with raw evidence.

## Measuring the effect of source analysis

Use unfamiliar repositories and freeze requirements, commits, acceptance checks, model, and budget. Give both conditions normal access to project documentation and source. Provide static findings in the assisted condition.

Record source acquisition, prerequisite builds, analyzer preparation and run time, model tokens, failed attempts, and human corrections per condition. Counterbalance order and cache state. Grade independent task outputs.

Comparative authoring performance and release verification remain open. [Video benchmark protocol](../video-capability/PROTOCOL.md)
