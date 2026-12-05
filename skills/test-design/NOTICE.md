# NOTICE: test-design

`SKILL.md` in this folder is adapted from the sources below: condensed and merged; wording changed throughout. Framework-specific test helpers were replaced with stack-neutral behavioral testing rules.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| anti-mock-testing | the owner's own skill | owner's own work; ships under this repository's license | red-first regression proof, public-interface assertions, true-boundary fakes and banned mock theater |
| boundary-test-design | the owner's own skill | owner's own work; ships under this repository's license | adversarial/boundary input matrix, injectable clock/RNG rules, invariants and one-behavior-per-test discipline |
