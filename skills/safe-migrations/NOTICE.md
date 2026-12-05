# NOTICE: safe-migrations

`SKILL.md` in this folder is adapted from the sources below: condensed and merged; wording changed throughout. ORM examples were condensed into portable expand-and-contract DDL rules.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| expand-contract-migrations | the owner's own skill | owner's own work; ships under this repository's license | multi-deploy column/type evolution, dual-writes, batched resumable backfills and reversibility gates |
| zero-downtime-ddl | the owner's own skill | owner's own work; ships under this repository's license | NOT VALID constraints, CONCURRENTLY index builds, lock/statement timeouts and long-transaction checks |
