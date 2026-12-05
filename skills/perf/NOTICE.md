# NOTICE: perf

`SKILL.md` in this folder is adapted from the sources below: condensed and merged; wording changed throughout. Profiling recipes were distilled into measure-first web and database optimization rules.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| web-vitals-profiling | the owner's own skill | owner's own work; ships under this repository's license | baseline capture, Core Web Vitals targets (LCP, INP, CLS), waterfall removal and bundle splitting |
| query-bundle-optimization | the owner's own skill | owner's own work; ships under this repository's license | N+1 and unbounded query elimination, EXPLAIN verification, cache invalidation discipline and before/after reporting |
