# Declarative native CLI packs

Supported reviewed recipes: [Brotli](brotli.json), [jq](jq.json). Shared compiler runs declared build steps inside offline, restricted Docker containers. Shared MCP adapter expands typed values into argv tokens and validates outputs.

```sh
exoskill harness import https://github.com/google/brotli --root /path/to/project
exoskill harness native brotli_compress --id brotli-cli --root /path/to/project --args '{"input":"data.txt","output":"data.br","quality":5}'
exoskill harness native brotli_decompress --id brotli-cli --root /path/to/project --args '{"input":"data.br","output":"restored.txt"}'

exoskill harness import https://github.com/jqlang/jq --root /path/to/project
exoskill harness native json_query --id jq-cli --root /path/to/project --args '{"input":"orders.json","output":"total.json","filter":".items|map(.price)|add"}'
exoskill harness verify-native --id jq-cli --root /path/to/project
```

Pack directories persist at `.harnesses/<id>`. They contain pinned source, reviewed recipe, generated standalone MCP server/runtime, captured runtime image, environment inventory and actual validation result. Generated `claude.mcp.json` and `codex.mcp.toml` register the server for the selected project; registration itself remains an explicit host action. The server advertises executable tools without requiring a skill to be loaded.

The current native class supports a local Linux arm64 Docker daemon and Docker-shared pack staging paths. Inputs/outputs are bounded to 8 MiB. Jobs are offline and non-root, use a read-only root filesystem and scratch output, and reject workspace traversal, symlinks, reserved directories and overwrites. No host execution fallback. The generic adapter does not yet have a dedicated cross-machine installer command; the FFmpeg install command applies only to its original video pack format.

Brotli compression is checked by Node's independent decoder against the original bytes. Decompression's self-test compares exact expected restored bytes. jq emits validated JSON lines and its self-test checks an independently specified result. Regex functionality is intentionally unavailable in the minimal jq build. These checks are bounded evidence, not full upstream feature coverage or a release verdict.

`--inspect-artifact` runs Exo Skeleton's static analysis on the built executable. `--analysis FILE` accepts previously recorded evidence. [Integration replay](../../bench/source-analysis/README.md)
