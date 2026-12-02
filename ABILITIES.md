# Abilities — spec v0.1 (draft)

**A skill tells an agent how. An ability is installed in the repo and keeps checking that it is still true.**

Skills live in agent memory and get forgotten. Codemods change code once and leave. An ability is a
capability (undo delete, audit log, rate limiting, i18n …) that is **installed into a specific repo**,
**bound to the exact places it lives**, and **verified on every change** by any agent, person or CI run.

Permanent = in git, not in the agent.

**Two kinds, one catalog.** `/abilities` (or `abilities list`) offers both:

| Kind | Goes into | Examples | "Installed" means |
|---|---|---|---|
| `agent` | the agent harness (Claude Code, Codex) | caveman, headroom, taste | detected in the harness (plugin, skill dir, hook, CLI on PATH) |
| `code` | this repo (`.abilities/`) | undo-delete | `abilities verify` passes on the current tree |

Agent-tool entries are thin: `source` repo, `detect` rules per harness, and the tool's own documented
`install` commands, run only after the user confirms. A repo's own `abilities-catalog/` is loaded last,
can never shadow a shipped or `~/.abilities/catalog` entry, and its agent entries are never installed.

---

## 1. Principles

1. **Verification-first.** Contract, bindings and checks are required. A transformer is optional.
   Any agent can implement an ability freehand on any stack; the ability decides whether it is installed.
2. **Trusted checks only.** Every detector must fire on its `bad` example and stay silent on its `good`
   example (the Reflexes check rule). Every behavior test must fail on the pre-install tree (mutation proof).
3. **Bound to this repo.** An ability names its anchors here (tables, routes, symbols, files). Checks
   scope to anchors, so they are precise instead of repo-wide guesses.
4. **Agent-agnostic.** Plain files + a CLI. Hooks for Claude Code (and others) are adapters, not the core;
   that hook runtime is called **Reflexes**.
5. **Open formats.** YAML + the project's own test runner. No proprietary contract language.

## 2. Layout

```
.abilities/
  undo-delete@records/          # <ability>@<scope>; one install per scope
    ability.yaml                # contract, pinned exactly as shipped by the package (never edited)
    overrides.yaml              # optional local changes to the contract (see 3.1)
    bindings.yaml               # where it lives in THIS repo
    checks/*.yaml               # detectors (Reflexes check format)
    verify/                     # behavior tests, run with the project's test runner
    recipe/                     # optional transformer (codemod, OpenRewrite, script, or agent prompt)
abilities.lock                  # package name, version, source hash, install tree hash per install
```

An ability **package** (registry / git) has the same files minus `bindings.yaml` and with
parameterized checks/tests (`{{table}}`, `{{route}}`). Installing = binding + instantiating.

## 3. `ability.yaml` — the contract

```yaml
ability: undo-delete
version: 0.1.0
summary: Deleting a record hides it; it can be restored within a window; only permitted users can restore.
params:
  table:     { kind: table, required: true }
  window:    { kind: duration, default: 30d }
behaviors:                       # each maps to >=1 test in verify/
  - id: delete-hides
    kind: preserves              # must already pass before install (regression guard)
    says: After delete, the record is absent from every list and get query.
  - id: restore-keeps-identity
    kind: adds                   # must fail before install, pass after
    says: Restoring returns the same id and fields as before delete.
  - id: restore-authorized
    says: A user without delete permission on the record cannot restore it.
  - id: survives-restart
    says: Deleted/restored state persists across process restart.
invariants:                      # each maps to >=1 check in checks/
  - id: reads-filter-deleted
    says: Every read of {{table}} excludes rows where deleted_at is set, unless explicitly opted in.
requires:                        # other abilities or stack facts
  stack: { any: [drizzle] }      # v0.1: Drizzle only (see 4)
```

### 3.1 Pinned contract + overrides

`ability.yaml` is a byte-for-byte copy of the package version in `abilities.lock` (hash-checked by
`verify`). Local changes go in `overrides.yaml`, applied on top:

```yaml
params:   { window: 7d }               # change a param
disable:  [restore-authorized]         # turn off a behavior or invariant; reason required
reasons:  { restore-authorized: "single-user app, no permission model" }
add:                                   # extra local behaviors/invariants (need their own tests/checks)
  behaviors:
    - id: purge-after-window
      says: Rows deleted longer than {{window}} are hard-deleted by the nightly job.
```

Upgrading a package replaces `ability.yaml`; overrides are re-applied, and any override pointing at an
id the new version removed is reported, not silently dropped.

## 4. `bindings.yaml` — the anchors

```yaml
params: { table: records, window: 30d }
anchors:
  column:   { table: records, name: deleted_at }                 # schema
  delete:   { route: "DELETE /api/records/:id", symbol: deleteRecord, file: src/server/records.ts }
  restore:  { route: "POST /api/records/:id/restore", symbol: restoreRecord }
  ui:       { symbol: RestoreButton, file: src/components/RestoreButton.tsx }
  readers:  { query_on: records }                                # dynamic: every query touching the table
```

Anchor kinds v0.1: `file`, `symbol` (exported name, found by ast-grep), `route` (method + path),
`component` (exported UI component), `table`/`column` (from schema file), `query_on` (dynamic set: ORM
calls naming the table). See 11.5 for what `route`, `component` and Prisma schemas resolve today.

**v0.1 supports Drizzle only** for `table`/`column` (read from `pgTable(...)` definitions) and `query_on`
(`db.select().from(t)`, `db.query.<t>.findMany/findFirst`, `db.update(t)`, `db.delete(t)`, where `t`
resolves to the bound table's import). Raw SQL strings and other ORMs (Prisma next) are out of scope;
an ability whose `requires.stack` is not met refuses to install instead of half-working.

**Drift** = an anchor no longer resolves (symbol renamed, route gone, column dropped) **or** a new
member joins a dynamic anchor without satisfying its invariant (new `records` query with no deleted filter).

## 5. Lifecycle

| Command | Does |
|---|---|
| `abilities add <pkg> --on <scope>` | Resolve params, write the install dir with **unresolved** bindings, then implement (recipe if present, else hand to the agent with contract + tests as the brief). |
| `abilities bind` | Resolve anchors against the tree; report missing ones. |
| `abilities verify [<install>]` | Resolve anchors → run checks (scoped to anchors) → run behavior tests. Exit 1 on any failure. |
| `abilities status` | Per install: installed / drifted / broken, with file:line. |
| `abilities capture <name>` | Turn the current diff into a draft package: contract from the agent, anchors from touched symbols, tests from the session; checks must pass the trust rule before it is saved. |
| `abilities remove <install>` | Remove install dir + lock entry (code removal is the recipe's or agent's job, verified by checks inverting). |

**Installed** is a state, not an event: an install is `installed` only while `verify` passes on the current tree.
The lock records the tree hash of the last passing verify.

## 6. Where it runs

1. **Agent hooks** (Reflexes runtime): on prompt, surface installs whose anchors match the request;
   after each edit, run checks for installs whose anchors cover the file; before commit/stop, run `verify`
   for touched installs.
2. **CI:** `abilities verify` — the backstop independent of which agent or person changed the code.
3. **Install time:** `add` is not done until `verify` passes.

### 6.1 `/abilities` inside agents

One skill file, `skills/abilities/SKILL.md` (Agent Skills format: `name` + `description` frontmatter),
works in both harnesses. The skill is thin: it routes subcommands to the CLI and tells the agent it is
the implementer, never the judge.

| Harness | Install location | Invoke |
|---|---|---|
| Claude Code | `~/.claude/skills/abilities/` or project `.claude/skills/abilities/` | `/abilities status`, `/abilities add undo-delete --on records` |
| Claude Code (plugin) | plugin `skills/abilities/` | `/abilities:abilities` when namespaced — prefer the skills-dir install for a bare `/abilities` |
| Codex | `~/.codex/skills/abilities/` | `$abilities …` or pick it from `/skills` (Codex has no bare custom `/name`; deprecated custom prompts give `/prompts:abilities`) |
| Others | any harness that reads Agent Skills, or plain `abilities` CLI | — |

`abilities setup-agents` copies the skill into the folders above **after asking**, and prints what it
wrote; it never edits harness settings files.

## 7. Trust rules (normative)

- A check without passing `bad`/`good` examples is not loaded.
- A behavior test is accepted only if, on the tree before install (the `baseline` commit in the lock),
  it **fails** for `kind: adds` behaviors and **passes** for `kind: preserves` behaviors. `verify` re-runs
  this proof whenever the test files change (`--prove` forces it).
- Tests come from two sources, same rule for both:
  1. **Package templates** — `verify/<stack>/` in the package, instantiated with params. Used when the
     package ships a template for the repo's stack.
  2. **Agent-written** — otherwise the agent writes tests from `behaviors[].says` during `add`.
  Every behavior must end with ≥1 accepted test; `add` fails if one is missing. The lock records each
  test's source (`template` or `agent`) so reviewers know which ones a human never wrote.
- Generated checks/tests (by a model) follow the same rules; the model is never the judge.
- `verify` never calls a model.

## 8. Reuse from Reflexes

| Reflexes piece | Role here |
|---|---|
| `checks.js` (ast-grep runner + `validateCheck`) | detectors + trust rule |
| `generate.js` (model once, validate, repair) | `capture` and package authoring |
| hooks / adapters / engine | agent-side runtime |
| router (BM25) | surface installs relevant to a prompt |

New code: anchor resolver, param templating, behavior-test runner glue, lockfile, `capture`.

## 9. Non-goals (v0.1)

- Universal transformers across frameworks (use Codemod / OpenRewrite as recipe backends).
- Proving semantics formally. Checks + tests are evidence, not proofs.
- A hosted registry. Packages are git URLs first.

## 10. Prior art

- **Codemod, OpenRewrite** — transformations; no ongoing binding or verification. Recipe backends.
- **SIGIL** (arXiv 2607.27309) — executes a skill's procedure in a session; nothing persists in the repo.
- **archfit** — architecture invariants (layers, imports, cycles) in an agent repair loop. Closest in spirit;
  architecture-wide rules, not installed feature capabilities with per-repo anchors.
- **ArchUnit / fitness functions** — hand-written structural assertions; no packaging or install model.
- **Contract-drift tools** (repoinvariant, repo-drift, evolith-contracts) — manifest/config drift, not feature behavior.

See [the component audit](bench/COMPONENT-AUDIT.md#prior-art) for precedents and the evidence behind the narrower integration claim.

## 11. First demo — Undo Delete

Stack: Next.js + Drizzle + Postgres, one `records` table.

1. `abilities add undo-delete --on records` → agent implements from contract + tests; `verify` goes green; show diff.
2. Restart app; `survives-restart` passes.
3. Second agent adds `db.select().from(records)` with no filter → after-edit check flags it with file:line; CI `verify` fails.
4. Rename `restoreRecord` → `status` reports drift on anchor `restore`.
5. `abilities add undo-delete --on notes` in a fresh session → reuses the package; only bindings differ.

**Done when:** all five steps reproduce from a clean clone with one script, and each behavior test is shown
failing on the pre-install tree.

## 11.1 Status (2026-11-22)

Built in this repo: `abilities` CLI (`list`, `add`, `bind`, `verify [--prove]`, `status`, `remove`),
agent catalog (caveman, headroom, taste), the `undo-delete` package (Drizzle template tests + 3 checks),
`/abilities` skill with a picker, and Reflexes after-edit checks reading `.abilities/*/checks`.
`npm run demo` runs steps 1–5 above (plus restart and drift) in a throwaway git repo on PGlite
(in-process Postgres) and exits 1 if any step misbehaves. Not built yet: `capture`, `setup-agents`,
route/UI anchors, Next.js in the demo (it uses plain modules).
Distribution: npm package `exoskill` (`npx -y exoskill …`), MCP server
(`exoskill mcp`: abilities_list/add/verify/status/bind; agent-tool installs return a plan only),
GitHub Action (`action.yml`, inline annotations + job summary), Claude plugin marketplace manifest.

### 11.2 Transfer experiment (2026-11-22)
Second app `demo/crm` (tenants, admin/viewer roles, related orders, repository class, API router, one raw
SQL read), inputs frozen in `demo/crm/FROZEN.json` (packages, baseline tree, `POLICY.md`, acceptance
suite). `node demo/crm/run.mjs`: 10 steps pass, covering the same undo-delete 0.2.0 contract with
agent-written tests in a different style, raw SQL reported as **unknown**
(result `PASS WITH 1 UNKNOWN`; `--strict` fails), a report regression the app's own tests miss but verify
names, a repair that leaves all seeded rows and orders byte-identical, and `search` composed on
undo-delete (refused without it; leaky first version caught; active/deleted/foreign-tenant matches judged
by frozen acceptance; inherited unknown propagated). Package revisions: `catalog/CHANGELOG.md`.
Baseline protocol: `bench/crm-lifecycle/PROTOCOL.md` (judge validated with scripted drivers; not yet run
with a model).

New runner rules: `when: <param>` behaviors; `Class.method` symbol anchors; `requires.abilities` (install
refused if absent; verify carries required obligations and unknowns); `--tests agent`; overall state
`pass | pass-with-unknowns | fail`.

### 11.3 Protocol v2 built (2026-11-22)
`bench/v2`: CRM-L (25 files, customer reads in repo, reporting, raw-SQL exports, admin), arms A/B/C,
tasks T1–T7 (install, near, far×3, refactor, interaction), cumulative hidden probes tagged by obligation,
stream-json tool logging, `analyze.mjs` applying the pre-registered rules. Judge validated with scripted
correct/forgetful chains in all arms (every injected slip counted once, no false alarms). Package
undo-delete 0.3.0 binds the restore policy. Fixed on the way: the before-install proof now copies helper
files next to tests. Not run with a model yet. Untailored-app track waits for approval to download code.

### 11.4 Fixture study closed (2026-11-22)
v1 pilot: rule not met (tie, A 1.72× cost). v2 smoke: all arms incl. tests-only control 0 violations →
invalid by its own rule. Audit (`bench/AUDIT.md`): control isolated, denials did not decide outcomes,
graders reject every deliberate break. **No demonstrated advantage** of the ability machinery on this
fixture. Next experiment only with an independently sourced maintenance problem. Release candidates on
their own: before-change test proof, Drizzle soft-delete lint rules, raw-SQL usage report.

## North star
Software that gains capabilities and evolves without losing the behaviors people depend on: abilities
published, installed, composed, upgraded and checked across applications and agents. The project should
be able to answer, at any time: which behaviors this app depends on, where they live, what evidence
supports them, what a change invalidated, and what remains unverified. A passing check is evidence for a
declared behavior in a particular configuration; unsupported bindings and untested conditions stay visible.

### 11.5 Components (2026-11-24)
A package can now ship its implementation, not only its contract.

- **`provides: { <stack>|any: [{ from, to }] }`** in `ability.yaml`. `add` fills the files with the
  params and copies them into the repo (`{{rel:param}}` = import path from the file to that param).
  The files belong to the repo afterwards. Each one is bound as a `file` anchor, its hash is in the
  lock, and a pristine copy is kept in `.abilities/<install>/base/`. `add` refuses to overwrite a
  different existing file. `--no-files` (and `--tests agent`, for apps not shaped like the package)
  skips the copy: the agent then implements freehand, as before. The agent's job with a component is
  wiring it into call sites; `verify` is still the only judge.
- **`abilities upgrade [install] [--from <git package>]`** replaces the pinned contract, checks and
  template tests, and merges each component file three ways (`git merge-file`: your file, the copy in
  `base/`, the new version). Conflicts are left as markers and exit 1. Overrides naming an id the new
  version dropped are reported. Installs made without the component are never given one by an upgrade.
- **`abilities capture <name> [--base <ref>] [--param k=v]`** drafts a package in `abilities-catalog/`
  from the diff since `<ref>`: added files → component, added tests named `"<id>: …"` → test template and
  behaviors, exports added to existing files → `symbol` anchors; `--param table=records` turns `records`
  back into `{{table}}`. No model is called, so `summary` and each `says` are left as TODO. It does not
  generate checks.
- **Packages from git:** `abilities add github:owner/repo/dir[#branch-or-tag]` or a git URL with
  `--path dir`. Cloned shallow into `~/.abilities/cache`; the lock records the commit. Code abilities
  only (agent tools from a URL are refused), and the CLI asks before adding (`--yes` to skip), because
  the package's files land in the repo and its tests run on `verify`. `abilities search <words>` looks
  through the local catalogs; there is still no hosted registry.
- **Required abilities:** `add` still refuses when one is absent; `--with-requires` (MCP: `with_requires`)
  adds them first, on the same scope. Each must pass its own `verify`.
- **Conflicts:** `conflicts: [{ ability, match, reason }]` declares an incompatible pair. Install and
  upgrade compare the listed binding fields with installed packages in either direction. Tenant Scope
  and Audit Log declare a conflict when their schema path and table export match.
- **New anchor kinds:** `route` (`route: "DELETE /api/records/:id"`; Next.js app-router `route.*` file or
  a `.delete('/path')` router call) and `component` (named export or `export default function Name`).
  `table` / `column` / `query_on` read a Prisma schema when `file` ends in `.prisma` (model, field,
  `prisma.<model>.<op>()` calls, `$queryRaw`/`$executeRaw` reported as unknown).
- **Test database convention** (open question 2): tests run with `ABILITIES_TEST=1`; the module named
  by the `db` param is the test factory and must not open a real database when that is set.
- `abilities raw-sql <table>` lists raw SQL naming a table, on its own.

- **Per-stack checks:** a package may ship `checks/<stack>/` next to `checks/`; the repo's first detected
  stack picks its folder, else `checks/` is used. `{{lcfirst:param}}` lowercases the first letter
  (Prisma model `Record` → client delegate `record`).
- **`undo-delete` 0.5.0 on Prisma:** `abilities add undo-delete --on Record --param schema=prisma/schema.prisma
  --param module=src/records.js` writes a Prisma component, Prisma checks and the test template.
  Fixture app: `demo/undo-delete-prisma`.

Limits: the Prisma path is tested end to end on one fixture app only (Prisma 6.19.3, SQLite: verify
fails before wiring, passes after, each `adds` test fails on the baseline tree). The test is skipped
unless `npm install` was run in `demo/undo-delete-prisma`. The before-install proof reuses
HEAD's `node_modules`, so a Prisma client generated into `node_modules` would be the new one on the old
tree; the fixture generates the client into the repo for that reason. The Prisma checks match
`<x>.<model>.<op>()` calls only — reads through a renamed delegate or `$queryRaw` are not seen (raw SQL
is reported as unknown). Route and component anchors are regex matches,
not a router model. `capture` and git packages are tested against local repositories only.

### 11.6 One command, upgrade PRs, package preview (2026-11-24)
- **`abilities add <id> --on <scope> --wire`** (or `abilities wire <install>`): after the component is
  copied in, an agent CLI gets a brief (contract, component files, unresolved anchors, verify's
  problems, test output) on stdin and edits the repo; `verify` runs again; repeat up to `--rounds`
  (default 3). `--agent claude` runs `claude -p` with file tools only (no shell) and project settings
  only. `--agent codex` runs `codex exec` with a workspace-write sandbox and an ephemeral session.
  `--agent-cmd "<cmd>"` runs a command that reads the brief on stdin. The agent is never the
  judge: `ability.yaml`, `checks/` and package-template tests are restored if it changes them, and the
  before-install proof still applies to tests it writes. `src/abilities/wire.js`.
- **`abilities outdated`** lists installs whose package has a newer contract. The GitHub Action has
  `mode: upgrade` (outputs `upgraded`, `report`); README shows a scheduled workflow that turns it into
  a pull request. Not yet run on GitHub.
- **`abilities add … --dry-run`** prints every file the package would write and the tests and checks
  it brings, and writes nothing. A git package always prints this before asking. The lock records
  `packageHash` (one sha256 over every file of the package); `--expect <sha256>` refuses a package
  whose hash differs.
- **`verify/any/`**: test templates for packages that need no particular stack.

- **Sandboxed tests.** An install whose package came from git runs its behavior tests and its
  before-install proof in a container: no network, repo mounted read-only, non-root, all capabilities
  dropped, only a discarded `/tmp` writable. `verify --sandbox` does the same for any install;
  `--no-sandbox` is the user's explicit choice to run a git package's tests on the host. The image
  (`node:22-bookworm-slim`, or `ABILITIES_SANDBOX_IMAGE`) is never pulled automatically: without
  Docker or the image, the tests **do not run** and verify fails saying so. The MCP tool can turn the
  sandbox on but not off. The lock's `lastVerify.tests` records `container` or `host`.
  Limits: the container runs Linux, so native modules built for another OS (e.g. a macOS Prisma
  engine in `node_modules`) will not load there; tests that need a database server get none (PGlite and
  SQLite work); the repo must be on a path the Docker daemon can see. The sandbox covers the package's
  tests only — component files become part of your app and run wherever your app runs, which is what
  `--dry-run` is for. ast-grep checks are data, not code, and run on the host.

Still open: no measured comparison against a no-abilities baseline on an independently sourced app
(11.4 still stands).

## 12. Decisions (2026-11-22)

1. **Tests:** both sources: package templates when one exists for the stack, otherwise agent-written; same trust rule (7).
2. **Dynamic anchors:** Drizzle only in v0.1 (4).
3. **Contract:** pinned + `overrides.yaml` (3.1).
4. **Name:** the product is **Abilities**. **Reflexes** is its agent-side runtime: hooks that surface, check and gate.

## 13. Open questions

1. Who reviews agent-written tests? A failing-before/passing-after test can still be weak (e.g. asserts too little). Require a human approve flag in the lock for `agent` tests before CI treats them as binding?
2. Behavior tests need a database. The demo uses PGlite through the app's own `openDb()`; real apps with
   Docker Postgres need a test-db convention (env var? `db` param pointing at a test factory?).
3. Agent-tool install commands are copied from each tool's README and can go stale; add a CI job that
   dry-runs and checks `source` still exists?
