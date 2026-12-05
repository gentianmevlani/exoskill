---
name: reproduce-result
description: Recompute a reported metric or benchmark claim from its underlying records. Use when a result needs a repeatable calculation, an independent cross-check, and a verdict on the stated claim.
---

# Reproduce a reported result

Start with one verbatim claim and its cited dataset or run. Write down the comparison, unit of observation, time window, denominator, aggregation order, treatment of missing cases and precision. Use the original protocol if it exists. If the claim admits multiple calculations, show which definition each answer uses.

1. Identify the input snapshot and exact selection. For paired comparisons, join by the independent unit (for example scenario ID), check for duplicate keys, and show counts unique to each side. Keep incomplete or failed runs visible. If a missing value or a zero denominator makes a ratio undefined, report it separately and state how that affects coverage.
2. Execute the calculation from the underlying records. Independently check it with a different route, such as manual per-unit arithmetic against a grouped query. Record numerator, denominator, unit count, unrounded result and the rounding rule. If only a chart or previously rounded summary is available, state the precision it supports.
3. Verify each part of the claim separately. A matching point estimate can coexist with an unverified interval or p-value. For an uncertainty claim, reproduce the unit of independence, pairing or clustering, and any multiple-comparison adjustment specified by the protocol. Keep exploratory sensitivity checks distinct from the original result.
4. Return a compact table with reported value, recomputed value, difference and verdict (reproduced, disagrees, or insufficient evidence). Attach a rerunnable query or command, input revision and relevant output. A passing process exit alone does not establish numerical agreement.

**Worked check.** Two paired scenarios go from 100 to 50 and from 10 to 10 tokens. Mean per-scenario saving is (50% + 0%)/2 = 25%. Saving on pooled tokens is 50/110 = 45.45%. Both describe these records. Only 25% reproduces a claim explicitly about mean per-scenario saving.

When a discrepancy appears, show the first unit or aggregation step where the calculations diverge. If inputs changed, report the new snapshot's result separately from the historical claim.
