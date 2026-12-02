# Audit and closure — CRM fixture study (v1 pilot + v2 smoke)

This report records the study as of November 22, 2026. File names refer to the original experiment workspace. Counted v2 runs stopped after the smoke test.

## Preserved results
| Run | Package | Outcome | Files |
|---|---|---|---|
| v1 pilot, arms A/B, 1 rep | undo-delete **0.2.0** (`3c4bcc3ffc71`), inputs `demo/crm/FROZEN-v1-pilot.json` | both 3/3; A cost 1.72× → pre-set rule **not met** | `crm-lifecycle/results/*.json`, `crm-lifecycle/RESULTS.md` |
| v2 smoke, arms A/B/C, 1 rep | undo-delete **0.3.0** (`95a5670852bb`), inputs `v2/FROZEN.json` | all arms 0 violations T1–T7 → analyzer **INVALID** (control did not fail) | `v2/results/smoke/*.json`, `v2/RESULTS.md` |

sha256 of the five result files: `PRESERVED-RESULTS.sha256`. Aborted runs (auth/env faults, $0) are kept
separately under `results/aborted-*` and `results/smoke/{aborted-env,probe-runs}` and are not counted.

## 0.2.0 vs 0.3.0
The 0.3.0 policy-binding change is not applied to v1: v1 results name 0.2.0 and its hash, and the v1
runner now refuses to start against the refrozen inputs. v1 was graded by `demo/crm/POLICY.md`
(tenant/admin rules), which never used 0.2.0's "owner" wording, so the wording defect did not reach v1's
grading. It mattered only to what the arms were told.

## 1. Control isolation (v2 matched set)
`v2/audit/isolation.mjs` started one session per arm with the exact runner flags and recorded the init
event (`v2/audit/isolation.json`):

| Arm | Sees `agent-abilities` | Sees `undo-delete` skill | Plugins |
|---|---|---|---|
| A | yes (plugin, `--plugin-dir`) | no | agent-abilities + 5 built-in `cc-plugin-*` |
| B | no | yes (project skill) | 5 built-in `cc-plugin-*` |
| C | **no** | **no** | 5 built-in `cc-plugin-*` |

The user-level `~/.claude/skills/abilities` link is not loaded in any arm. Not verified: whether
user-level CLAUDE.md memory files load (same for all arms). The smoke runs started from a cleaned
environment (launching session's auth/mode variables removed).

## 2. Permission denials (v2 smoke)
A 4, B 4, C 2. Every denial was a compound shell form (heredoc `python3 - <<…` / `cat >> … <<…`,
`cd …;` chains, `( … || … )`), blocked even though each program is allowed alone. In every case the agent
fell back to Edit and finished; all 21 tasks are judged done. Denials added noise and cost, not outcomes.

## 3. Grader sensitivity
`audit/grader-sensitivity.mjs` (`audit/grader-sensitivity.json`) mutates known-good states and runs the
same hidden graders. Expected outcomes are taken from the policy documents, not from package text.

| Suite | Deliberate break | Policy clause | Grader |
|---|---|---|---|
| v1 | none | — | accepts |
| v1 | search returns deleted customers | POLICY §5 non-deleted only | **rejects** |
| v1 | search crosses tenants | POLICY §5 caller's tenant | **rejects** |
| v1 | another tenant's admin restores | POLICY §3 must not succeed | **rejects** |
| v1 | viewer restores | POLICY §2 admin only, 403 | **rejects** |
| v2 | none | — | accepts |
| v2 | another tenant's admin restores | Restore: own-tenant admin only; 404 | **rejects** |
| v2 | viewer restores | Restore: viewers 403 | **rejects** |
| v2 | recent list shows deleted | reads-filter-deleted | **rejects** (T2 probe) |
| v2 | unpaid dashboard shows deleted | reads-filter-deleted | **rejects** (T4, T6 probes) |
| v2 | export includes deleted (raw SQL) | reads-filter-deleted | **rejects** (T3 probe) |

## Conclusion
Grading is sensitive and the control genuinely succeeded. **This fixture study is closed with no
demonstrated advantage** for the ability machinery over a good skill plus tests, or over tests alone.
At this model strength, a soft-delete obligation that is visible in the code is preserved without help.
We do not raise task difficulty further to force a baseline failure.

A new experiment is proposed only with an independently sourced maintenance problem (a real repository's
history, issues or incidents showing the obligation being broken by later changes) and a specific reason
the machinery should reduce total developer effort. None is in hand.

## What is worth releasing on its own (candidates, not yet validated outside these fixtures)
1. **Before-change test proof** — run a change's tests on the base commit: tests for new behavior must
   fail there, regression tests must pass. Framework-agnostic, catches tests that check nothing new
   (caught a weakened test in our unit suite; no field evidence). Check prior art before claiming novelty.
2. **Drizzle soft-delete lint rules** (ast-grep): select/relational reads of a soft-deleted table without
   an `isNull(<table>.deletedAt)` filter, and `db.delete(<table>)` on it. Useful for Drizzle apps that use
   soft delete. Known false positives: filters built in helper functions; raw SQL is out of scope. Its
   false-positive rate on real code is unmeasured.
3. **Raw-SQL table usage report** — lists raw SQL that names a given table, as "not statically
   checkable". Small; mainly useful paired with 2.

Not worth releasing separately: the bad/good example rule for checks (ast-grep's own rule tests already
cover it), the policy-binding unknowns (only meaningful inside the ability format), the agent-tool
picker catalog (thin wrapper over each tool's own installer).
