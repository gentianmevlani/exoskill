# Component audit and comparison protocol

## Observed results

The handoff recorded independent reviews of six packages that passed their own verification. Those reviews found correctness and security defects in the implementation as well as tests that missed material regressions. The table records work on the named findings.

| Package | Change and evidence |
| --- | --- |
| Webhook signature | Rejects invalid replay tolerance and clocks, including non-finite values. Option access stays inside the exception handler. Tests check that changing each digest byte invalidates the signature. |
| Rate limit | Uses a monotonic default clock and handles a backward step in an injected clock. Validates keys before looking up a bucket. Tests check expiry and invalid key types. |
| Cursor pagination | Supports UUID and bigint IDs, uses database ordering in the test oracle, and seeds out of ID order. The order-removal mutation fails. Native PostgreSQL runs the shipped tests against both ID types. |
| Tenant scope | Chained filters keep the tenant predicate. Additional conditions are grouped. An omitted delete predicate is rejected. Tests cover batch stamping and chained reads. |
| Audit log | Groups additional conditions and records each created row. Native PostgreSQL verifies audit rollback, full bigint precision and one history per row ID. |
| Idempotency keys | Namespaces keys by authenticated caller and operation. Native PostgreSQL tests cover concurrent replay, caller isolation, in-flight rejection across nested savepoints, completed null replay and retry after rollback. |

The two pending engine reports concerned case handling of protected destinations and unvalidated values in generated source. The engine now checks protected destinations case-insensitively and validates rendered values before install or upgrade writes. [Trust model and scope](../SECURITY.md).

### Remaining audit findings

- The tenant and audit linters recognize common source patterns. The independent review found false positives on some safe wrappers and false negatives on equivalent direct operations. Audit history relies on app and database permissions to protect the log itself.
- Actor attribution requires a trusted value from the app.
- Idempotency concurrency evidence covers distinct PostgreSQL connections under READ COMMITTED. Callbacks must use the supplied transaction for database effects. Expiry and cleanup are application responsibilities.
- Cursor tokens validate shape and ID type. They are position markers. Fetching a page still requires the application's own authorization and filter on every request.
- The test runner distinguishes wrong assertions, execution errors and tests that never ran. An execution error inside a named test can still satisfy the before-install check for a new behavior, for example when an import is absent. Review the stored before result alongside the passing current result.

### Composition

- **Undo Delete + Search, same table.** The frozen CRM fixture exercises a declared dependency. Search verification fails when a query violates Undo Delete, and inherits the raw SQL unknown after repair.
- **Tenant Scope + Audit Log, same table.** A test loads both components with the conflict declaration removed and runs both linters. Each flags the other's component. The packages expose different app-facing contracts and each expects to control writes. The catalog now declares a conflict on matching schema path and table export. Tests cover both install orders, an upgrade that introduces the conflict, and different-table acceptance.
- **Tenant Scope + Audit Log + Idempotency Keys, one app.** One PostgreSQL transaction claims the caller's key, creates a tenant-scoped project and creates an audited review task on a separate table. A failed submission rolls back both writes, the audit record and the key. A retry commits once. Another tenant can use the same key independently. The separate two-connection charge test checks real transaction contention.

The composition checks cover these named cases. Different exports can alias one physical table, and the declaration compares bound fields. General pairwise compatibility remains unmeasured.

Dependencies can carry an installed package's verification results, as the CRM demonstrates. Conflicts can reject known incompatible bindings. Shared obligations could reuse a named verifier with a bound resource and a required assumption such as a shared transaction handle. Pairwise verifier code would then be needed only where the obligations or assumptions differ. The current engine implements dependency and conflict evaluation. Evidence for shared transaction behavior comes from the combined fixture. Broader automatic composition would require a model of resource identity, callers and transaction boundaries. [Assume-guarantee precedent](https://ntrs.nasa.gov/citations/20030017771).

### Upgrade note

Audit Log 0.2.0 writes bigint values as decimal strings in JSONB snapshots. Row results keep their database types. Audited updates that would change the row ID are rejected and leave the row and history intact.

Idempotency Keys 0.3.0 requires a `completed` boolean on the key table. Before upgrading, add `completed: boolean('completed').notNull().default(true)` to the Drizzle schema and run the matching migration for your table. The default marks all existing results as completed, including stored nulls.

```sql
ALTER TABLE idempotency_keys ADD COLUMN completed boolean NOT NULL DEFAULT true;
```

The native PostgreSQL upgrade test installs the pinned 0.2.0 fixture, writes four results through the old component, applies the migration, and upgrades the install to 0.3.0. Replaying an object result, SQL nulls and a JSON null leaves all four original charges unchanged. The test also verifies the installed contract before and after the upgrade and checks that the component merge preserves a local edit.

The rolling deploy test runs 0.2.0 and 0.3.0 workers against the migrated table on separate database connections. Each version can claim a key first. PostgreSQL reports that the other worker waits on the claim, then replays the committed result, including `null`, without a second charge.

The same rolling deploy test forces either version to roll back after inserting a charge and after PostgreSQL confirms the other worker is blocked. The waiting worker takes over and commits the only charge. Both versions then replay the takeover result without running another callback.

The connection-loss cases terminate the first PostgreSQL session while its charge is still uncommitted and the other worker is blocked. In both version orders, the waiting worker commits the only charge and both versions replay its result.

The lost-commit-reply cases use a Unix socket proxy to drop PostgreSQL's successful `COMMIT` response before it reaches the first worker. In both version orders, the waiting worker and a fresh retry replay the first worker's result. Exactly one charge remains committed. [PostgreSQL protocol message formats](https://www.postgresql.org/docs/16/protocol-message-formats.html)

The crash-recovery cases hold the successful `COMMIT` response while the disposable server stops in immediate mode. The tests confirm `fsync` and `synchronous_commit` are enabled, check the startup log for WAL redo, then retry from fresh connections with both versions. The original result and exactly one charge survive, with either version going first. [PostgreSQL immediate shutdown](https://www.postgresql.org/docs/16/server-shutdown.html)

The concurrent post-commit cases also confirm that both fresh retry connections are blocked at the same PostgreSQL table lock before releasing it. After release, both versions replay the original result without calling the charge handler. The original charge and its completed key are the only records for the operation in both version orders.

The pre-commit crash cases stop the server while the first worker has an uncommitted charge and PostgreSQL confirms the other worker is blocked. After recovery, the charge and key claim are absent. The waiting version retries on a fresh connection and commits one charge. Both versions replay that result. The test covers both version orders.

The concurrent retry cases repeat that crash in both version orders, then launch both retries on fresh connections before awaiting either. PostgreSQL confirms the losing retry waits behind the new claimant. Exactly one callback runs, both retries return the same result, and the database contains one charge and one completed key.

The two-crash cases stop PostgreSQL again while both retry transactions are active. When the first charge committed and its reply was lost, both final retries replay that charge. When both crashes interrupt an uncommitted charge, the second restart leaves an empty key and charge slot, then exactly one final retry charges and both return its receipt. Each case runs with either version first.

Idempotency Keys 0.2.0 changed the call to `withIdempotency(db, caller, key, fn)`. Existing operation-only rows remain in the table. Before enabling the caller-scoped wiring, migrate any still-live keys whose caller can be established from trusted records to the JSON tuple scope `[operation, caller]`. Keep unresolved legacy keys out of automatic replay until your application can resolve them without risking duplicate effects.

## Prior art

| Mechanism | Precedent |
| --- | --- |
| Copy code into the consumer and update it while preserving local changes | [Copier update](https://copier.readthedocs.io/en/stable/updating/), [Cruft](https://github.com/cruft/cruft), [Git three-way file merge](https://git-scm.com/docs/git-merge-file) |
| Explicit component contracts | [Meyer, Applying Design by Contract](https://se.inf.ethz.ch/~meyer/publications/computer/contract.pdf) |
| Bind structural checks and transformations to code | [Coccinelle semantic patches](https://coccinelle.gitlabpages.inria.fr/website/rules/) |
| Require new behavior to fail before a patch and existing behavior to continue passing | [SWE-bench Verified test criteria](https://openai.com/index/introducing-swe-bench-verified/) |
| Declare compatibility and study interactions | [Debian package relationships](https://www.debian.org/doc/debian-policy/ch-relationships.html), [Jackson and Zave, Distributed Feature Composition](https://www.pamelazave.com/dfctse.pdf) |

The product claim supported here is that a single installation links copied implementation, a pinned behavior contract, repository anchors, before-and-after evidence and a three-way update base. Benefit over simpler workflows is an empirical question. The earlier paired CRM experiment found no demonstrated advantage on its fixture. SWE-Skills-Bench reported 92 of 98 tested skills without a statistically significant effect, with average pass ratio moving from 76.6% to 76.9%. Its result concerns the skills and conditions it tested. [Earlier local experiment](AUDIT.md), [SWE-Skills-Bench v2](https://arxiv.org/abs/2603.15401v2).

## Proposed comparison

Choose a maintenance task from an independently sourced app before writing the ability. Freeze the base commit, user-visible requirements, existing regressions, a later change and a later package revision. Have a reviewer author a hidden acceptance suite that covers existing behavior, the new requirement and cross-component effects. Validate that suite against a known-good implementation and representative faulty implementations.

Randomize independent runs across four arms. Give all arms the same task, model, tool permissions, token and time budgets, and time to review results.

1. Repository and shared visible tests.
2. Same repository and tests, plus a plain skill that documents the procedures.
3. Same repository and tests, plus a conventional package exposing the same implementation and public API as the ability, with ordinary version pinning and updates.
4. Same repository and tests, plus the implementation packaged as an ability, with pinned bindings, baseline proof and upgrade checks.

Measure initial acceptance, later regression detection, successful upgrade with local edits intact, false failures, unknowns, model cost and review time. Score every arm against the same hidden suite. Report paired differences with uncertainty, all exclusions and the original results. Power the study from pilot variance before collecting primary results. Treat the current fixtures as engineering checks and keep them out of the primary evaluation.

## Reproduction

`npm test` covers the local engine, package verification, composition checks, the Codex command adapter with a scripted stand-in, and the Bash upgrade step from `action.yml`. A separate live Codex CLI 0.171.0 check passed on a synthetic app using the included ChatGPT allowance. The first two attempts guessed the component export and failed verification. After the Codex brief explicitly allowed read-only inspection, one round wired the actual named export and `verify --prove` passed. Hosted GitHub PR creation remains unverified.

To run the native PostgreSQL check with the fixture's Drizzle version:

```sh
pg_deps=$(mktemp -d)
npm install --prefix "$pg_deps" --no-audit --no-fund pg@8.16.3 drizzle-orm@0.38.4
REFLEXES_PG_BIN=/path/to/postgresql/bin \
REFLEXES_PG_NODE_MODULES="$pg_deps/node_modules" node --test test/catalog-postgres.test.js
```

The test creates a temporary cluster, listens only on a private Unix socket and stops it during teardown. `npm run demo` and `node demo/crm/run.mjs` exercise the original demos.
