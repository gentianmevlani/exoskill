---
name: security-audit
description: Launch-readiness security audit, boundary by boundary (authn, object-level authz (IDOR), SSRF, raw SQL, leaked secrets, rate limits, idempotency, webhook signatures, CSRF, uploads). Report-only findings table mapped to ExoSkill and Jarix installs.
---

# Security audit

Audit by boundary, not by file. Report only; change nothing unless asked. Every finding needs a file:line and a one-sentence exploit; no exploit, no finding.

## 1. Map the boundaries

List every route, handler, server action, job, webhook and CLI entry that takes outside input. Mark each: public, session, or service. This list is the audit's scope; state any part you could not read.

## 2. Check each boundary

- **Authn:** every non-public handler rejects a missing or expired session before any work.
- **Authz, object level (IDOR):** does the query scope by owner or tenant (`WHERE id = $1 AND org_id = $2`)? A role check without an ownership check fails. Try another user's id in your head.
- **Input schemas:** validate body, query and params at the boundary with strict types, length/range caps, unknown-key rejection and prototype-pollution guards before use.
- **SSRF:** any server-side fetch of a user-supplied URL needs scheme allowlist, host allowlist, block of private, loopback and link-local (`169.254.169.254`) ranges after DNS resolution, no redirects to them, a timeout and a size cap.
- **SQL:** string concatenation or template interpolation into a query is critical; parameters only. Same for shell, `eval` and NoSQL operators.
- **Client-exposed env:** `NEXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `PUBLIC_` variables holding a secret, key or service token.
- **Secrets in logs:** request bodies, headers, tokens, reset links or card data reaching log, error tracker or analytics calls.
- **Rate limits:** login, signup, reset, OTP, email/SMS sends and expensive or AI endpoints without a per-IP and per-account limit.
- **Idempotency:** payment, refund, order and webhook handlers that double-apply on retry; need an idempotency key stored with the effect.
- **Webhook signatures:** verify HMAC over the raw body with a constant-time compare and a timestamp window, before parsing.
- **CSRF:** cookie-session mutations without SameSite or a token; GET that mutates.
- **Uploads:** no size, count, type (sniff the bytes), name or storage-path limits; user files served from the app origin.
- **Money math:** floats for currency, rounding done per line, refunds or discounts unbounded, negative balances. Check it.

## 3. Findings table

| Severity | file:line | Exploit (one sentence) | Fix |
|---|---|---|---|

Severity: critical (remote, unauthenticated, data or money), high (needs a login), medium (needs a condition), low (defence in depth). Sort by severity. Group repeats of one root cause into one row listing every file:line.

## 4. Map fixes to installs

Use the real tool when one exists; otherwise describe the fix in the row.

- ExoSkill: `npx exoskill add <ability> --on <name>` with `rate-limit`, `role-check`, `tenant-scope`, `idempotency-keys`, `webhook-signature`, `input-validation`, `upload-limits`, `password-reset`, `audit-log`, `ssrf-guard`, `secret-redaction`, `csrf-origin`, `session-cookie`, `circuit-breaker`.
- Jarix proven kernels for money: `npx jarix add <kernel>` with `prorated-refund`, `balance-floor`, `discount-cap`, `tax-rounding`, `split-allocation`, `escrow-release`, `quota-overage`, `invoice-state`.

## 5. Quality gates

- [ ] Every boundary in the map appears as checked or as "not reviewed: reason".
- [ ] Each IDOR check names the scoping column, or flags its absence.
- [ ] Each finding has severity, file:line, exploit, fix.
- [ ] Install names come from the lists above, never invented.
- [ ] No code changed, no secret printed; redact values in the report.
- [ ] Ends with the count per severity and the top three to fix first.
