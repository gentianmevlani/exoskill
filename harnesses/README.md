# Harness pack prototype

Executable capability milestone: [GitHub → isolated FFmpeg video tools](ffmpeg/README.md). Supports source inspection, container build, standalone MCP adapter, captured environment, installation into another project, and real video checks. This is separate from the static-check prototype below.

A harness pack binds a pinned tool, declared source inputs, checks, and a host control adapter. This first slice uses the existing `@ast-grep/napi` **0.33.0** dependency from [ast-grep](https://github.com/ast-grep/ast-grep). It does not download or integrate an arbitrary GitHub repository.

```sh
exoskill harness plan --host claude
exoskill harness add code-reliability --root /path/to/app --host claude
exoskill harness verify code-reliability --root /path/to/app
exoskill harness status code-reliability --root /path/to/app
```

`verify` exits 1 for findings, no matching source, unreadable inputs, parse errors, unavailable tools, or changed contracts. It checks JavaScript and TypeScript files for `debugger` statements using the actual AST, not a string search. Detector bad/good examples must pass first. The pack reports file and line for every finding.

## Persistent configuration and receipts

`add` creates `.harnesses/code-reliability/pack.json`. With `--host claude`, it also emits `claude-hooks.json`. It never edits agent settings. Keep the pack contract in version control; receipts and generated absolute-path hook configuration are local files. Ignore `.harnesses/*/receipt.json` and `.harnesses/*/claude-hooks.json` in the target project's Git configuration.

A receipt binds the source contents and file set to the installed pack, this runtime, Node version, pinned tool version, expected npm package integrity, and loaded tool files (including its native module). Added, deleted, renamed, or changed matching source files invalidate it. Source changes during verification are rejected. Dependency absence is an error, not a clean scan. `tools.lock.json` ships the pin because npm omits `package-lock.json` from published packages; a regression test checks their agreement. The integrity is the expected package pin, not proof that npm's original downloaded archive was verified by this runtime.

Inputs exclude directories named `.git`, `node_modules`, and `.harnesses`. Other files outside the declared source globs are not checked. Symlinks in the scanned tree or harness state are unsupported and fail explicitly. Empty source sets cannot pass. Tree-sitter parse-error detection is a syntax backstop, not a replacement for the language compiler.

## Host controls

| Control | CLI | Claude Code adapter | Codex adapter |
|---|---|---|---|
| Explicit verification command | Enforced by command exit status | Same CLI | Same CLI |
| Completion hook | Unsupported | Available; requires activation | Unsupported; config emission fails |
| Permission isolation | Unsupported | Unsupported | Unsupported |

For a one-session Claude Code trial, use the emitted file with `claude --settings /path/to/app/.harnesses/code-reliability/claude-hooks.json` from that app's root. The command is printed here for manual activation; the prototype does not launch a session or establish that these hooks are loaded. Config uses the invoking Node executable and this checkout's absolute path; regenerate it if either moves. Only the configured workspace root is accepted.

The adapter checks current evidence on `Stop`, including after shell edits and repeated stop attempts. A matching passing receipt returns no block; missing, failed, or stale evidence returns `decision: block`. Loading a skill cannot satisfy this gate. Errors exit 2 and explain the failure on stderr. Claude Code owns continuation limits and may ultimately end a turn despite a hook's request; this hook is a workflow check, not an unbypassable policy boundary. See the [official hook reference](https://code.claude.com/docs/en/hooks#stop).

Receipts are local, unsigned files. They are not tamper-resistant attestations or authorization grants. Permission declarations describe this built-in runtime's intended access; they do not sandbox a tool. A passing no-debugger check establishes that specific static condition for the declared inputs, not working application behavior or a release decision.

## Executable experiment

From the source checkout, `npm run demo:harness` creates a temporary app, proves it runs with a debugger statement before the pack, invokes the real CLI and emitted hook command, shows detection and repair, invalidates evidence after an edit, detects a new violating file, and rejects Codex hook emission. It removes its temporary app afterward.

This is an integration fixture. Live agent activation, automatic installation of a new GitHub tool, and improved agent outcomes remain untested. The earlier abilities fixture study still has [no demonstrated advantage](../bench/AUDIT.md).
