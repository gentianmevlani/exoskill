# Abilities security model

Review the source of any package before installing it. A component becomes application code. Its behavior tests run as executable JavaScript. Pin remote packages with `--expect` and inspect the rendered files with `--dry-run`.

| Surface | Checks and limits |
| --- | --- |
| Install and upgrade | Package files reject symlinks. Component destinations reject absolute paths, repo escapes, symlinks and writes to Git, dependency and Abilities state. Reserved path names are compared case-insensitively. Rendered components, checks and tests accept a restricted character set for names, numbers and relative paths. Free-form policy text can remain in bindings. |
| Wiring | Claude and Codex have separate launchers. Codex uses its workspace-write sandbox. The engine snapshots selected verifier and Git files and restores detected edits, then verifies again. This restoration covers those paths only and should not be used as a sandbox for a custom agent command. |
| Verification | Contract and generated-file hashes detect edits against the lock. Verification reports individual behavior outcomes, baseline evidence and unknowns. Keep the lock and its associated changes under review. A passing verdict covers the checks and tests actually run. |
| Git-sourced tests | The default container runs with a read-only project mount, no network, non-root identity, resource limits and masking for selected credential files. Assume tests can read other project files. Host mode executes tests with the caller's permissions. |

Tenant filtering is an application helper. It requires a tenant ID from authenticated context and a trusted Drizzle predicate. Static checks cover recognized query forms. Use database controls for an independent isolation boundary where required. Idempotency keys similarly require an authenticated caller scope. The database transaction covers effects performed through its transaction handle.

See [the component audit and comparison protocol](bench/COMPONENT-AUDIT.md) for findings, validation scope and migration details.
