# Source → agent-authored executable capability

This feasibility runner asks Codex to derive a native SHA-256 CLI recipe from pinned RHash source. There is no RHash recipe in `harnesses/argv`. Build commands and CLI arguments come from the agent, with exact source citations.

The host owns source identity, dependencies, Docker policy, tool schema, and acceptance checks. The source MCP offers only listing, bounded reads, and recipe submission. Generated commands run offline as a nonroot user in the existing restricted Docker profile. Proposals cannot supply shell hooks, Dockerfiles, network access, expected results, or tests. Citations establish traceability to source text; they do not prove the proposed interpretation.

The pilot used authenticated Codex and local Docker to build RHash at commit `6562de382954d9893442b89b0e8b5c513eea6a88`. A second workspace exercised the resulting pack.

The archive must match `source.json` exactly. Supported class is deliberately narrow: Linux arm64 native CLI, fixed native builder, one staged input, SHA-256 digest on stdout. This is not automatic integration of arbitrary repositories. No candidate is added to the reviewed registry or global agent configuration.

## Observed run

Evidence: `.harnesses/.proposal-61vSUo/result.json`; reuse: `.harnesses/.proposal-reuse-8rRdWD/result.json`. Generated artifacts are local and ignored by git.

- Codex submitted one recipe; no manual recipe corrections or rejected submissions.
- Built RHash ELF, packaged generated MCP tool, and passed three independent digest checks plus overwrite refusal.
- Standalone MCP invocation from a second workspace passed without rebuilding.
- Authoring took 48.93 seconds; authoring plus preparation and validation took 57.72 seconds. Source acquisition preceded the run and builder cache was warm. Reuse check was separate.
- CLI reported 588248 input tokens, including 509312 cached input tokens, and 1408 output tokens. Resolved model ID and dollar cost were unavailable. No claim of economy follows from this run.
- Runtime image: `sha256:ee017329e28fff55d47239858520de5d7bb1312ad5d2f455389a232e0f659a82`.
- Full subsystem suite: 56 tests passed.

An initial sandboxed host launch failed before inference; its report remains in `.harnesses/.proposal-f1CAJX`. The successful run wrote its immutable result, then the old latest-report writer failed with `EEXIST`. The writer now permits replacement of the latest pointer; the pointer was restored from the preserved result. No candidate or validation evidence was edited.

This pilot used source-only authoring. Comparative performance and release verification remain open.

## GitHub discovery

```sh
exoskill harness discover https://github.com/json5/json5
```

This example targets a dependency-free Node CLI that converts JSON5 to JSON. It uses GitHub CLI, authenticated Codex, and a local Linux arm64 Docker daemon. Discovery reads the pinned source by default. Add `--source-analysis` to inspect imports offline before the agent proposes an entrypoint. In that mode, the proposal must cite an import finding and the source lines that explain how to invoke the CLI.

Exo Skeleton resolves the repository to a commit, hashes its archive, and packages staged files with a pinned Node image. Tests compare strict JSON values, reject invalid input, and check overwrite refusal. A failed proposal can trigger one fresh authoring session using the saved diagnostics. `--model MODEL` selects the requested Codex model. `--source-only` skips static analysis for comparison runs. Per-attempt proposals, timings, available token usage, and validation live under `.harnesses/.proposal-discover-*/`.

Run the generated pack in a second workspace with its `argv-server.js` and that workspace's absolute path as the argument. The pack contains Claude and Codex MCP configurations. On another compatible Docker host, load `runtime-image.tar` with `docker load -i` and update the configuration paths to match that host.

The first pilot used JSON5 commit `6d21f2f86f58379171dbbadc5b00d0ae17ab9919`. Source analysis returned 15 import findings in 3.60 seconds using a prepared image. The standalone Codex invocation hit its usage limit before inference. Evidence remains in `.harnesses/.proposal-discover-LQY8YB/attempt-1/`.

The active Codex session read the same MCP findings and submitted a recipe citing the import from `lib/cli.js` to `lib/index.js`. It passed the input as a positional argument after confirming the stdout branch in source. The pack passed three conversion fixtures, invalid-input and overwrite checks. Preparation and validation took 4.49 seconds after submission. A second workspace passed an additional conversion over MCP without rebuilding. The records are in `.harnesses/.proposal-discover-LQY8YB/current-session/result.json` and `.harnesses/.proposal-reuse-bOHnoZ/result.json`.

The pilot recorded one successful submission and zero human recipe edits. Standalone authoring time, token usage, comparative performance, and live repair remain unmeasured.
