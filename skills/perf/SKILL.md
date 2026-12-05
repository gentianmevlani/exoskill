---
name: perf
description: Measure-first performance work. Use on "it's slow", slow render, slow page, slow query, high LCP/INP/CLS or large bundle size. Capture a baseline, change one thing, re-measure, report both numbers. No optimizing without a measurement.
---

# Perf

Measure first, change second. A fix without a before and after number is a guess.

## 1. Baseline

Capture a number before touching code, in the environment that matters (production build, realistic data, throttled CPU/network).

- Page: Lighthouse or `web-vitals` for LCP, INP, CLS. Judge the 75th percentile.
- Query: `EXPLAIN (ANALYZE, BUFFERS)` with production-sized data; note time, rows, scans.
- Bundle: the bundler's analyzer (`vite-bundle-visualizer`, `webpack-bundle-analyzer`, `next experimental-analyze`); note total and per-route kB.
- Cannot measure? Say so and list what you lack. Do not ship a guess.

Targets at p75: LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1.

## 2. Find the one bottleneck

Profile (Performance panel, flame graph, query plan, analyzer). Name the biggest cost in one sentence, then fix only that. One change per measurement.

## 3. Frontend fixes

- LCP: size the hero image, `fetchpriority="high"` (or framework `priority`), no lazy-load above the fold, modern format.
- CLS: reserve dimensions (`width`/`height`, `aspect-ratio`); `font-display: swap` with `size-adjust` fallback; no late-injected banners above content.
- INP: break tasks over 50 ms (yield, split, move to a worker); debounce input work.
- Waterfalls: parallelize requests, preload critical assets, fetch on the server.
- Ship less: code-split routes, remove dead dependencies, import by name, virtualize long lists.
- Memoize only after profiling shows the render cost.

## 4. Backend and DB fixes

- Kill N+1: eager load, batch, or dataloader. Count queries per request before and after.
- Bound every list query: `LIMIT` plus a cursor, never offset deep pages. Install: `npx exoskill add cursor-pagination --on <name>`.
- Index the `WHERE` and `ORDER BY` columns; confirm with `EXPLAIN` that the scan became an index scan.
- No `SELECT *`; fetch needed columns.
- Search by `LIKE '%x%'` over a big table? `npx exoskill add search --on <name>`.
- Cache with an explicit key, TTL and invalidation rule. No invalidation plan, no cache.

## 5. Re-measure

Same tool, same conditions, same data. Report before and after. No improvement? Revert the change.

## 6. Banned

- Optimizing without a measurement.
- Micro-optimizations that hurt readability for under 5% gain.
- Caching to hide a missing index or an N+1.
- Measuring a dev build or an empty database.

## 7. Quality gates

- [ ] Baseline captured before any change, with tool and conditions.
- [ ] Bottleneck named from a profile, not a hunch.
- [ ] One change per measurement; no unmeasured tweaks in the diff.
- [ ] Re-measured with the same method; both numbers reported against the targets.
- [ ] Every list query bounded; new filters and sorts indexed and checked with `EXPLAIN`.
- [ ] Tests and typecheck pass; report commands and real output (never paraphrased), plus anything not verified.
