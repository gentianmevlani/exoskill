# Catalog package revisions

Hashes are sha256 of each package's `ability.yaml` (the file installs pin byte-for-byte).

## undo-delete
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.5.0 | 7fca517fe4d3b8c4462dbf570c11068b8112b08fc15015bad1702673cbf00f46 | 2026-11-24 | Prisma: `requires.stack` is now drizzle or prisma. Adds `provides.prisma` (`files/prisma/undo.js.tmpl`, same exports, policy passed as a Prisma `where` object, returns true/false), `checks/prisma/` (`reads-filter-deleted-prisma`, `no-hard-delete-prisma`) and `verify/prisma/` (same tests as Drizzle). On Prisma, `table` is the model name and `schema` is the `.prisma` file. Drizzle files unchanged. End-to-end test passes on the `demo/undo-delete-prisma` fixture with Prisma 6.19.3 + SQLite. `demo/crm/FROZEN.json` refrozen. |
| 0.4.0 | 3746f6cc77dd5b91e8b50b928d6175c3299f050e500d34fc0a1fdf34140244c7 | 2026-11-24 | Ships a component: `provides.drizzle` copies `files/drizzle/undo.js.tmpl` to `{{component}}` (default `src/{{table}}.undo.js`, exports `softRemove` / `restoreRemoved`; the caller passes the policy as a `where`). New param `component`. Behaviors, invariants, checks and test template unchanged. Not copied with `--tests agent` or `--no-files`. `demo/crm/FROZEN.json` refrozen for the new hash; `bench/v2/FROZEN.json` left at 0.3.0 (closed study). |
| 0.3.0 | 95a5670852bb56a4c6d9a8ddcbedd830dc1c405fec833cf21d9bb9b389f227fe | 2026-11-22 | `restore-authorized` no longer says "owner": it binds `restore_policy` (policy doc path[#section] or `inline: <rule>`) and its enforcer (`{{restore}}`); new `policy` anchor; unbound → verify reports *unknown*. Reason: v1 transfer showed owner wording did not fit tenant/role apps. |
| 0.2.0 | 3c4bcc3ffc714ff52d99c63b5987fc92068c08898d4e85ef9a807e85370a5907 | 2026-11-22 | Params `remove`/`restore` (Class.method allowed), optional `related`; new behavior `restore-keeps-relationships` (`when: related`); `readers` anchor reads the schema to report raw SQL as unknown. Same behaviors and invariants as 0.1.0 otherwise. |
| 0.1.0 | not recorded (pre-revision log) | 2026-11-22 | First version: 4 behaviors, 2 invariants, Drizzle test template, 3 checks. |

## search
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | aa2fded6c49dcac47aac9ed2cc4af66d9c9c7e0655607c5d18d423376d3a6c00 | 2026-11-22 | First version: requires `undo-delete@{{table}}`; behaviors `search-finds`, `search-hides-deleted`; no own checks, no test template. |

## audit-log
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.2.0 | 3df898c325d6376946124cd108469bbed6f40601be6f14d1b79d1754beb87d3e | 2026-11-24 | Preserves bigint snapshot precision as decimal strings and rejects updates that would change row identity. |
| 0.1.1 | 904d1bb1b75e1f60f5e6c836dfb9da0b9d391ee32c8154b9a37d4ad013597117 | 2026-11-24 | Groups supplemental conditions, records every batch row, tests rollback on audit rejection. |
| 0.1.0 | 603db3541e1e1984ce1be1e0b895309ab74712705a08eca366f669b056a17d08 | 2026-11-24 | First version. Drizzle. Component `auditedCreate/Update/Delete`, `record`, `history`; write and entry in one transaction. Invariant `writes-go-through-audit`. |

## cursor-pagination
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.1 | 67b8dc944b4227fc3b18819edfa96b9d42991fe5356eb826c26c4f6030b69b09 | 2026-11-24 | Handles UUID and bigint ids and tests database order with out-of-order inserts. |
| 0.1.0 | 9ecab20f3fb9eec06fe0531b8cb2f5537af281b410ce465ac8d30d94b7484401 | 2026-11-24 | First version. Drizzle. Component `paginate` (keyset on id, opaque cursor, capped limit). Invariant `no-offset`. |

## idempotency-keys
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.3.0 | 34d27ca7419f03b110a4b1b533360338d16c2a92fe85537ae079d357bd29e943 | 2026-11-24 | Rejects in-flight reuse in the same transaction. Requires a completed boolean column defaulting to true for existing keys. |
| 0.2.0 | 316f72762a67214b6352a29898b79e9ce2eebb833d093142cbd651670f752558 | 2026-11-24 | Requires an authenticated caller scope as a second argument. Migrate legacy keys before wiring callers to the new API. |
| 0.1.0 | 315d274d4fe095b2fc6a8229bf0641b51a3dd89f20df6fe4e15b5f3e3fd94942 | 2026-11-24 | First version. Drizzle. Component `withIdempotency(db, key, fn)`; key and side effect in one transaction. No invariants. |

## rate-limit
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.1 | 76d662b0a0edd6bbf753ca7685bbcc1fb8ed390017eca2cf68d26a2214391641 | 2026-11-24 | Uses a monotonic clock and validates key types. |
| 0.1.0 | 365f505af729f598d3ffb69d2518392dfd6bc0e6fdcfb74f3c227f8792fa4b68 | 2026-11-24 | First version. Any stack. Component `createRateLimiter` (sliding window, per key, injectable clock, in-memory store). No invariants. |

## tenant-scope
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.1 | dce2e27d635ceb535a498c013dedd23ae5d963b2979cedad2521c0936415e4e1 | 2026-11-24 | Keeps chained reads scoped, guards deletes, and declares a conflict with audit-log on the same table. |
| 0.1.0 | d340232540f64dcdee8650ff2566bebabd1b9bb4f6fede1253ab0178bb513899 | 2026-11-24 | First version. Drizzle. Component `scoped`, `selectScoped`, `insertScoped`, `updateScoped`, `deleteScoped`. Invariants `reads-scoped-to-tenant`, `writes-scoped-to-tenant`. |

## webhook-signature
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.1 | ddae62b2606f7bc1d482bf3d2c46d5a92a8bc0fb32f75e4c711b33620429a73a | 2026-11-24 | Rejects invalid replay options and tests the entire digest. |
| 0.1.0 | d010a816c6f0b7fd04fd73dac169229d7d1e7f8657c43ae09b32da3444789f7a | 2026-11-24 | First version. Any stack. Component `verifyWebhook` / `signWebhook` (HMAC-SHA256, timestamp tolerance, never throws). Invariant `constant-time-compare`. |

## role-check
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | fec4fea227cbe6eb0f4df5038b09fe7f84fe52b9a47711c1748213025ac67f04 | 2026-12-03 | First version. Any stack. Component `createRoleGuard` / `guard` (default-deny action → roles policy, 401/403 status, prototype-safe lookups). Invariant `no-boolean-admin-flag`. |

## password-reset
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | 2e3df91f9106ee29d693c6a58318d4a66d35fb131b9d43103dc33a7fc57a4b79 | 2026-12-03 | First version. Any stack. Component `createPasswordReset` / `passwordReset` (single-use tokens, monotonic TTL, SHA-256 digest at rest). Invariant `constant-time-digest-compare`. |

## input-validation
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | 4c7cdd28d8bc72bef8efdf7a915b72ba6a16eb9d09175eef437e7a517cd34e07 | 2026-12-03 | First version. Any stack. Component `createValidator` / `fields` (strict types, bounded strings, unknown-key rejection/strip, prototype-pollution protection). Invariant `no-dynamic-code-eval`. |

## upload-limits
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | b3e06d8e014b51ce91f190fcedf109a11626b1db6750fd92a0c99517dfc80c38 | 2026-12-03 | First version. Any stack. Component `createUploadPolicy` / `uploadPolicy` (magic-byte MIME verification, byte cap, safe basename check). No invariants. |

## retry-backoff
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | f2e26bfefc7d037480a042b4dd2a4fc4b8c31dcc3219811797b8b25c0637ecf3 | 2026-12-03 | First version. Any stack. Component `createRetryPolicy` / `retryPolicy` (bounded exponential backoff with jitter, transient-only retry, preserved idempotency key). No invariants. |

## ssrf-guard
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | 0b52d8f4a184a813d19ff2d915eb29e3d5a80ee6c5fc01265bba4d6a73f0b1c7 | 2026-12-03 | First version. Any stack. Component `createSafeFetch` (DNS resolved upfront, private/loopback/link-local/metadata/IPv4-mapped destinations refused, vetted IP pinned, every redirect re-validated, scheme and port restricted). Check flags raw outbound calls. |

## secret-redaction
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | 266c6b4b5550b6f89f91ed10e525a0f7171d36ef4374389f951c6640540039ce | 2026-12-03 | First version. Any stack. Component `createRedactor` (sensitive keys and secret-shaped strings masked, cycle-safe, non-mutating). Check flags logging raw headers or `process.env`. |

## circuit-breaker
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | d8d1dc4dc232632b42e97d7990007c41640711c8fe0e31bc8096ff39bd2c9fe1 | 2026-12-03 | First version. Any stack. Component `createCircuitBreaker` (closed/open/half-open over an injectable monotonic clock, bounded half-open probes, fail-fast `CIRCUIT_OPEN`). No invariants. |

## csrf-origin
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | 7b957913d9824b93a393f1e09603cb2808e8eb9d40462f6543d6ba7af3119b12 | 2026-12-03 | First version. Any stack. Component `createCsrfGuard` / `issueToken` (safe methods pass, cross-site Origin/Sec-Fetch-Site rejected, session-bound HMAC double-submit token compared in constant time). Check flags `SameSite=None` cookies without `Secure`. |

## session-cookie
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | ce4e1ab7b946f2ee197dd80e59723da71bdffbedc5b6dc5d03d1f4d2714c031b | 2026-12-03 | First version. Any stack. Component `createSessionStore` (SHA-256 token digests at rest, idle + absolute expiry on a monotonic clock, rotation invalidates the old token, `HttpOnly; Secure; SameSite=Lax`). Check flags raw tokens used as storage keys. |

## job-lease
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | f1d1f240851dd53c6af69b46ccc3ff1e6ace926cf04007a07132185ee834d20e | 2026-12-03 | First version. Any stack. Component `createLeaseStore` (exclusive claim, strictly increasing fencing token, stale holders rejected, heartbeat extends; compare-and-set is the atomicity point). No invariants. |

## feature-flag
| Version | ability.yaml sha256 | Date | Change |
|---|---|---|---|
| 0.1.0 | 5d6e125195671f837a2193192a42ebfeeefe81f39140fd685997cdeec693dc2e | 2026-12-03 | First version. Any stack. Component `createFlags` (kill switch wins, allowlist always on, deterministic SHA-256 bucketing over 0..10000 bps, monotonic rollout, unknown flags fail closed). No invariants. |

Rule from now on: any change to a package's ability.yaml, checks or templates bumps its version and adds a row here.
