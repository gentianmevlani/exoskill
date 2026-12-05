---
name: test-design
description: Anti-mock-theater testing for any feature. Test behavior through the public interface, mock only true boundaries, inject clock and RNG, cover edges and errors, see every test fail first. Use when writing tests or building a feature.
---

# Test design

A test is evidence only if it can fail. Write tests that break when behavior breaks, and stay green when internals change.

## 1. Red first

1. Write the test before the code. Run it and read the real failure; it must fail for the intended reason, not a typo or import error.
2. Testing existing code? Break one line on purpose (flip a condition, drop a clause), watch the test go red, restore the line.
3. A test that never failed proves nothing. Delete or fix it.

## 2. Test behavior, not wiring

- Call the public interface; assert on return values, persisted state, emitted output or visible effects.
- Never mock the function or module under test. Never assert on private fields, call counts of internal helpers, or call order unless order is the contract.
- A refactor that keeps behavior must not change a single test.
- Mock only true boundaries: network, clock, RNG, filesystem, third-party services. Prefer a fake or in-memory implementation (in-memory repo, temp dir, local HTTP stub) over a mock with scripted answers.
- Inject the clock and RNG as parameters or dependencies. Never patch globals (`Date.now`, `Math.random`) in the code under test.

## 3. Cover the edges

For every input, try: `0`, `1`, max, max+1, empty (`""`, `[]`, `{}`), `null`/missing, negative, duplicates, unicode (emoji, combining marks, RTL), whitespace-only.

Also cover:

- Error paths: invalid input, dependency failure, timeout. Assert the error type and message the caller sees.
- Invariants: round trip (`decode(encode(x)) == x`), idempotence, ordering, "never negative", "sum is preserved". Use property tests where the stack has them.
- State changes: before, after, and the unchanged remainder.

## 4. One behavior per test

- Name states the behavior: `rejects a quantity of zero`, not `test1` or `works`.
- One reason to fail. Arrange, act, assert; no loops or branches in the test body.
- Tests are deterministic and order-independent: no shared mutable state, no reliance on run order, no network, fixed seeds, fixed time zone.
- No sleeps. Use fake timers or an awaitable signal (promise, event, polling a condition with a deadline).
- Snapshots: never the only assertion, never a large blob. Assert the fields that matter; keep snapshots small and reviewed.

## 5. Banned theater

- Mocking the thing under test, then asserting the mock was called.
- Assertions that restate the implementation (`expect(add(2,2)).toBe(2+2)`).
- `expect(x).toBeDefined()` or "does not throw" as the only check.
- Skipped, `.only`, loosened or deleted tests to get green.
- Coverage-chasing tests with no assertion.

## 6. Quality gates

- [ ] Tests written first; each seen failing for the intended reason, then passing.
- [ ] Only true boundaries are mocked; clock and RNG injected.
- [ ] Boundary values, error paths and at least one invariant covered.
- [ ] One behavior per test, named for it; no sleeps, no order dependence.
- [ ] No snapshot-only assertions; no skipped or weakened tests.
- [ ] Full suite and typecheck run; report the commands and their real output (never paraphrased), plus anything not verified.
