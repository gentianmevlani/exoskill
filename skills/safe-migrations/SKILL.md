---
name: safe-migrations
description: Zero-downtime schema changes. Use on migrations, schema changes, ALTER TABLE, SQL DDL, Prisma, Drizzle, Knex, Rails or Django migrations. Expand/contract, NOT VALID constraints, concurrent indexes, batched backfills, lock timeouts, rollbacks.
---

# Safe migrations

Old and new code run side by side during a deploy, and DDL takes locks that queue every query behind it. Every migration must be safe for both code versions and cheap to hold a lock.

## 1. Expand, then contract

Never drop or rename a live column in one deploy. Sequence, one deploy per step where code changes:

1. Add the new column or table (nullable, no default rewrite).
2. Dual-write old and new from the app.
3. Backfill existing rows in batches.
4. Switch reads to the new column.
5. Stop writing the old column.
6. Drop the old column in a later deploy, after a full release cycle.

Same for type changes, splits and table renames: new object beside the old one, never in place.

## 2. Constraints without long locks (Postgres)

- NOT NULL: add the column nullable, batch backfill, then `ALTER TABLE t ADD CONSTRAINT t_c_nn CHECK (c IS NOT NULL) NOT VALID;` then `ALTER TABLE t VALIDATE CONSTRAINT t_c_nn;` then `SET NOT NULL` (PG12+ skips the scan) and drop the check.
- Foreign keys and CHECKs: `ADD CONSTRAINT ... NOT VALID`, then `VALIDATE CONSTRAINT` in its own step; validation does not block writes.
- Unique: `CREATE UNIQUE INDEX CONCURRENTLY`, then `ADD CONSTRAINT ... UNIQUE USING INDEX`.
- Defaults: a constant default is a metadata change on PG11+. On older versions, or with a volatile default (`now()`, `random()`, `gen_random_uuid()`), the table is rewritten; add nullable, set the default for new rows, backfill.

## 3. Indexes

`CREATE INDEX CONCURRENTLY` and `DROP INDEX CONCURRENTLY`, outside a transaction (Rails `disable_ddl_transaction!`, Django `atomic = False`, Knex `{ transaction: false }`). A failed concurrent build leaves an INVALID index; check `pg_index.indisvalid` and drop it before retrying.

## 4. Batched backfills

- Separate from schema DDL; run as a job, not inside the migration transaction.
- Batch by primary key range, 500 to 5,000 rows, each batch its own short transaction, `sleep` 50 to 200 ms between batches, tune from replica lag and lock waits.
- Idempotent and resumable: `WHERE new_col IS NULL`; log progress and the last id.
- Verify with a count of remaining rows before the NOT NULL step.

## 5. Locks and timeouts

- Start every DDL migration with `SET lock_timeout = '5s'; SET statement_timeout = '15min';` (shorter statement timeout for non-backfill DDL) and retry on timeout; fail fast rather than queue behind a long transaction.
- One lock-taking statement per transaction; no DDL mixed with data changes.
- Check for long-running transactions before running (`pg_stat_activity`).
- MySQL: use online DDL (`ALGORITHM=INPLACE, LOCK=NONE`) or gh-ost / pt-osc for big tables.

## 6. Reversibility

Each migration has a down that was run against a copy, or an explicit `-- irreversible: <why, and the restore path>` note. Dropping a column or table is irreversible: take or verify a backup first, and do it as its own migration. Never edit a migration that already ran anywhere; add a new one.

## 7. Quality gates

- [ ] No drop, rename or type change of a column the deployed code still uses.
- [ ] Code works against both the schema before and after this migration.
- [ ] NOT NULL, FK and CHECK added NOT VALID, then validated.
- [ ] Indexes are CONCURRENTLY and outside a transaction.
- [ ] Backfill is batched, sleeps, is resumable and runs apart from DDL.
- [ ] `lock_timeout` and `statement_timeout` set; no volatile default on a big table.
- [ ] Down tested on a copy, or marked irreversible with the reason.
- [ ] Run on production-sized data or state the size you could not test.
- [ ] Report the commands run and their real output.
