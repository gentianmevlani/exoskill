---
name: root-cause
description: Scientific debugging for any bug. Reproduce with a failing test first, test one hypothesis at a time, trace the bad value back to where it first goes wrong, fix there, ban symptom-masking, then sweep sibling call sites. Use when fixing a bug, flaky test or regression.
---

# Root cause

A bug is a wrong value that crossed a boundary. Find where it first went wrong; fix there. Never fix where it hurts.

## 1. Reproduce first

1. Write a failing test (or a script that exits non-zero) from the report before touching production code. Run it and read the real failure; it must fail for the reported reason, not a typo.
2. Smallest input that fails: shrink data, remove steps, pin time, seed and locale. Flaky means a hidden input; find it, never rerun until green.
3. Cannot reproduce? Say so and list what you lack (log, version, data). Do not ship a guess.

## 2. One hypothesis at a time

- State it as a falsifiable sentence: "`total` is NaN because `parseQty` returns undefined for `""`".
- Run the cheapest experiment that could prove it wrong (a log, an assert, a bisect, a debugger stop). Change one thing per run.
- Wrong? Record it, drop it, form the next. Never stack two guesses in one edit.
- `git bisect` when it used to work; compare against the last good commit before theorising.

## 3. Trace the bad value upstream

Walk the value backwards across each trust boundary: input -> parse -> validate -> store -> read -> transform -> render. At each hop print the value. The first hop where it is already wrong is the fault; the hops after it are victims. Fix the earliest hop that owns the invariant (the parser, the writer, the schema), not the last one that crashed.

## 4. Banned symptom-masking

Each of these turns a loud bug into a silent one. Refuse them:

- Empty `catch {}` or a catch that only logs and continues.
- Blind `?.` or `?? default` on state that must never be missing; make the absence impossible or fail loudly.
- `setTimeout`, sleep or an extra `await` to "fix" a race; fix the ordering, lock or missing await.
- A retry loop around a deterministic failure.
- Deleting, skipping, loosening or `.only`-ing the failing test; widening an assertion to match wrong output.
- Casting (`as any`, `!`) or a type-level suppress to silence the error.
- A special case for the one reported input.

A guard is fine only when absence is a legal state; then it gets its own test.

## 5. Fix and sweep

1. Smallest change at the root. Re-run the failing test: it must pass now.
2. Grep every call site and sibling of the changed function, and every copy of the pattern (same parse, same query shape). For each: fix it, or write one line why it is safe.
3. Add a test for each sibling you fixed.
4. Run the full suite, plus lint and typecheck if the repo has them.

## 6. Quality gates

- [ ] A test failed before the fix for the reported reason and passes after.
- [ ] The fix sits at the first wrong hop, not the crash site.
- [ ] No banned masking in the diff; no test deleted, skipped or weakened.
- [ ] Every sibling call site fixed or justified in writing.
- [ ] Full suite green.
- [ ] Report: root cause in one sentence, the commands run and their real output (never paraphrased), and anything not verified.
