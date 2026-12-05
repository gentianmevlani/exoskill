---
name: reconcile-records
description: Match two exports by business key and explain differences. Use for ledgers, orders, or inventory when matching totals can hide missing, duplicated, or offsetting records.
---

# Reconcile two record sets

Use the original exports or read-only queries. Establish what one row represents on each side, the common cutoff (including time zone), the matching key, units, sign convention and any allowed tolerance. Keep identifiers such as `001` as text. Compare quantities within compatible units or currencies. If a conversion is required, record the rate, date and source.

1. Before joining, record row count, distinct keys, null keys, and signed control total per side and unit. Use integer minor units or exact decimals for monetary amounts. Keep original row references.
2. Partition missing keys and ambiguous duplicates into exceptions. A repeated key can represent legitimate line items. Aggregate to a common grain only when the source contract explains the grouping, and keep contributing row IDs. Never silently pair duplicates by row order.
3. Compare the union of keys. Assign each source row once to matched, differing value, left only, right only, or unresolved. Timing is an explanation only when a posting date or later record supports it. Keep a tolerance match's actual residual.
4. Prove coverage with the original row counts on each side. Per unit, sum the signed differences across **all** buckets, including unresolved and tolerated rows. This must equal the original left total minus the original right total. Report unmatched counts and positive and negative differences separately so cancellation stays visible.

**Worked check.** Left has A=100, B=50. Right has A=90, C=60. Both totals are 150. A differs by +10, B contributes +50 and C contributes −60. Zero net difference and three exceptions is the correct finding.

Return the source snapshots, comparison rules, both control totals, and an exception table with key, source references, values, signed difference and supporting evidence. Flag missing evidence explicitly. Source corrections are a separate action.
