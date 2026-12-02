import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  loadProfileIslContract,
  parseIslContract,
  verifyStatefulIslContract,
} from '../src/capability/isl-contract.js';

test('optional ISL profile contracts parse cleanly without external dependencies', () => {
  for (const profile of ['json5-to-json', 'hjson-to-json']) {
    const contract = loadProfileIslContract(profile);
    assert.equal(contract.schema, 'exo-skeleton.isl-contract/v1');
    assert.equal(contract.entities.length, 1);
    assert.equal(contract.behaviors.length, 1);
    assert.ok(contract.behaviors[0].invariants.includes('no_overwrite_existing_file'));
  }
  assert.throws(() => parseIslContract('not an isl contract'), /missing domain/);
});

test('stateful ISL verifier catches declared lifecycle, overpayment, idempotency, and atomicity violations', () => {
  const islPath = fileURLToPath(new URL('../bench/isl-experiment/invoice-ability.isl', import.meta.url));
  const contract = parseIslContract(fs.readFileSync(islPath, 'utf8'));

  // Clean trace passes with zero violations
  const clean = verifyStatefulIslContract(contract, {
    migrationCheck: {
      beforeRecords: [{ id: 'old-1', totalCents: 500, paidCents: 500, status: 'PAID' }],
      afterRecords: [{ id: 'old-1', totalCents: 500, paidCents: 500, status: 'PAID', payments: [{ paymentId: 'legacy', amountCents: 500 }] }],
    },
    snapshots: [
      { label: 'step-1', invoice: { id: 'i1', totalCents: 1000, paidCents: 400, status: 'PARTIALLY_PAID', payments: [{ paymentId: 'p1', amountCents: 400 }] } },
    ],
    operations: [
      {
        name: 'RecordPayment',
        input: { invoiceId: 'i1', paymentId: 'p1', amountCents: 400 },
        before: { id: 'i1', totalCents: 1000, paidCents: 0, status: 'OPEN', payments: [] },
        after: { id: 'i1', totalCents: 1000, paidCents: 400, status: 'PARTIALLY_PAID', payments: [{ paymentId: 'p1', amountCents: 400 }] },
        ok: true,
      },
      {
        name: 'RecordPayment',
        input: { invoiceId: 'i1', paymentId: 'p1', amountCents: 400 },
        before: { id: 'i1', totalCents: 1000, paidCents: 400, status: 'PARTIALLY_PAID', payments: [{ paymentId: 'p1', amountCents: 400 }] },
        after: { id: 'i1', totalCents: 1000, paidCents: 400, status: 'PARTIALLY_PAID', payments: [{ paymentId: 'p1', amountCents: 400 }] },
        ok: true,
      },
    ],
  });
  assert.equal(clean.passed, true);
  assert.equal(clean.violationCount, 0);

  // Defective trace triggers exact named ISL requirements
  const bad = verifyStatefulIslContract(contract, {
    snapshots: [
      { label: 'overpaid', invoice: { id: 'i2', totalCents: 1000, paidCents: 1200, status: 'PAID', payments: [{ paymentId: 'p1', amountCents: 1200 }] } },
    ],
    operations: [
      {
        name: 'RecordPayment',
        input: { invoiceId: 'i3', paymentId: 'p-void', amountCents: 100 },
        before: { id: 'i3', totalCents: 1000, paidCents: 0, status: 'VOID', payments: [] },
        after: { id: 'i3', totalCents: 1000, paidCents: 100, status: 'PARTIALLY_PAID', payments: [{ paymentId: 'p-void', amountCents: 100 }] },
        ok: true,
      },
      {
        name: 'RecordPayment',
        input: { invoiceId: 'i4', paymentId: 'p-crash', amountCents: 100 },
        before: { id: 'i4', totalCents: 1000, paidCents: 0, status: 'OPEN', payments: [] },
        after: { id: 'i4', totalCents: 1000, paidCents: 100, status: 'PARTIALLY_PAID', payments: [{ paymentId: 'p-crash', amountCents: 100 }] },
        ok: false,
        error: 'disk full',
        injectedCrash: true,
      },
    ],
  });
  assert.equal(bad.passed, false);
  const reqs = bad.violations.map((v) => v.requirement);
  assert.ok(reqs.includes('entity:Invoice.invariant:paidCents <= totalCents'));
  assert.ok(reqs.includes('entity:Invoice.lifecycle'));
  assert.ok(reqs.includes('behavior:RecordPayment.invariant:atomic_on_failure'));
});
