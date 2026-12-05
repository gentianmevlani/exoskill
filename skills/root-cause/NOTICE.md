# NOTICE: root-cause

`SKILL.md` in this folder is adapted from the sources below: condensed and merged; wording changed throughout. Tool-specific debugger steps were replaced with harness-neutral reproduction, boundary tracing and verification rules.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| systematic-debugging | the owner's own skill | owner's own work; ships under this repository's license | failing-test-first reproduction, single-hypothesis experiments, banned symptom-masking and quality gates |
| root-cause-tracing | the owner's own skill | owner's own work; ships under this repository's license | upstream boundary value tracing, first-wrong-hop fixes and sibling call-site sweeps |
