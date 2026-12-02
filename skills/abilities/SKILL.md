---
name: abilities
description: Pick and install agent tools (caveman, headroom, taste…) and code abilities (undo delete…) that are installed into this repo and verified on every change. Use when the user types /abilities or $abilities, asks what tools or capabilities they can add, asks to add a capability to the app, or asks whether an installed capability still holds.
argument-hint: "[list | add <id> [--on <scope>] | verify [install] | status | remove <install>]"
---

# /abilities

The `abilities` CLI is the judge; you are the hands. Never say a code ability is installed or passing
on your own — only `abilities verify` can. Arguments: `$ARGUMENTS`.

## No arguments → the picker

1. Run `abilities list --json`. Each row has `id`, `kind` (`agent` | `code`), `summary`, `tags`,
   `source`, and `installed` (`{claude, codex}` for agent tools; install ids in this repo for code).
2. Show the choices, grouped:
   - **Agent tools** (go into Claude Code / Codex): e.g. caveman (fewer tokens), headroom (context
     compression), taste (frontend design). Mark the ones already installed for this harness.
   - **Code abilities** (go into this repo, checked on every change): e.g. undo-delete.
3. Ask which to add. In Claude Code use AskUserQuestion with `multiSelect: true` (one question per
   group, up to 4 options each; put already-installed ones last and say so). In Codex, show a numbered
   list and ask for numbers.
4. For each pick, follow **add** below.

## add <id>

**Agent tool:** run `abilities add <id> --dry-run --harness <this harness>` and show the user the exact
commands and source repo. The tool's install commands download from that repo. Only after the user
says yes, run `abilities add <id> --yes --harness <this harness>`. Report what it detected afterwards.
Some tools need a restart of the agent to load.

**Code ability:**
1. Ask for the scope if not given (e.g. which table), then run `abilities add <id> --on <scope>`.
   It prints the contract (behaviors + invariants), anchors, and where the tests are.
   `--dry-run` first shows every file it would write and the tests it brings, without writing.
   If the package ships a component, it also prints the files it copied into the repo. A git package
   (`github:owner/repo/dir`) asks first: show the user the source and commit before passing `--yes`.
2. If component files were written, wire them into the app (call them from the existing modules,
   add the schema column, routes, UI) rather than re-implementing them. Otherwise implement the
   contract in the repo's own style. Either way every anchor must resolve.
3. If it said no tests ship for this stack, write one test per behavior in
   `.abilities/<install>/verify/*.test.js`, each named `"<behavior-id>: …"`.
4. Run `abilities verify <install>`. Fix and repeat until PASS. If the proof says a test already
   passes before install, the test checks nothing new: strengthen it, never drop the behavior.
5. Report the diff summary and the verify output.

## verify [install] · status

Run it and report results with file:line. For drift, offer to fix, then re-run `abilities verify`.
Never edit `ability.yaml`; local changes go in `overrides.yaml` with a reason per disabled id.

## upgrade [install] · capture <name>

`abilities upgrade` moves installs to the newer package version and merges component files with local
edits. If it reports conflicts, resolve the markers, then run `abilities verify`.
`abilities capture <name> --param <k>=<v>` drafts a package in `abilities-catalog/` from the current
diff. Then write its `summary` and each behavior's `says`; never invent behaviors that have no test.

## remove <install>

Confirm with the user first. Remove the code, then run `abilities remove <install>`.

If the harness exposes the Exo MCP server, use its `abilities_*` tools. With shell access, `exoskill tools`
lists their names and schemas and `exoskill invoke <tool-name> < input.json` takes the same JSON arguments.
Use `abilities_verify_result` to check required fields and independently known values from another skill
or plugin. Its `pass` covers the supplied checks.
