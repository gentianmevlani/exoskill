# Changelog

## 0.2.0 (2026-12-10)

**Breaking:** `@ast-grep/napi` and `playwright-core` are no longer installed by default. Install drops from about 60 MB to about 5 MB.

- AST-based checks need `npm i -D @ast-grep/napi@0.33.0` in your project. Without it, `verify` fails and prints that command. It never passes silently.
- `frontend-audit` needs `npm i -D playwright-core@1.65.1`, and says so when it is missing.
- Harness packs load only the pinned `@ast-grep/napi` installed next to exoskill (`npm i -g exoskill @ast-grep/napi@0.33.0`).
- The `reflex` command is gone from this package; it collided with `@reflexes/cli`. Use that package for routing.
- `abilities`, `agent-abilities` and `exo-skeleton` print a deprecation note. Use `exoskill`.
- New code abilities: role-check, password-reset, input-validation, upload-limits, retry-backoff.
- New super skills: taste, motion, craft, Spatial Web, accessibility and copy.
- First-run walkthrough: running `exoskill` with no arguments guides you through preview, install and verify.

## 0.1.1 (2026-12-02)

First public release.
