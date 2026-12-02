// Optional ISL behavioral contract parser and trace verifier for ExoSkill.
// Zero mandatory dependencies: ExoSkill works identically without ISL enabled.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function extractBlock(text, headerRegex) {
  const match = headerRegex.exec(text);
  if (!match) return null;
  let depth = 1;
  let i = match.index + match[0].length;
  const start = i;
  while (i < text.length && depth > 0) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth--;
    i++;
  }
  return { name: match[1] || null, body: text.slice(start, i - 1), end: i };
}

function extractNamedBlocks(text, keyword) {
  const re = new RegExp(`\\b${keyword}\\s+([A-Za-z_][A-Za-z0-9_]*)[^{]*\\{`, 'g');
  const results = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < text.length && depth > 0) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    results.push({ name: match[1], body: text.slice(start, i - 1) });
    re.lastIndex = i;
  }
  return results;
}

function cleanLines(blockBody) {
  if (!blockBody) return [];
  return blockBody
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, '').trim())
    .filter(Boolean);
}

/**
 * Parse a practical subset of ISL (domain, enums, entities with lifecycle and
 * invariants, and behaviors with preconditions, postconditions, and invariants).
 */
export function parseIslContract(source) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('Empty ISL contract');
  const domainMatch = /\bdomain\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(source);
  if (!domainMatch) throw new Error('ISL contract missing domain declaration');
  const versionMatch = /\bversion\s*:\s*"([^"]+)"|\bversion\s+"([^"]+)"/.exec(source);
  const domain = domainMatch[1];
  const version = versionMatch ? (versionMatch[1] || versionMatch[2]) : '0.0.0';

  const enums = Object.fromEntries(
    extractNamedBlocks(source, 'enum').map(({ name, body }) => [
      name,
      cleanLines(body).flatMap((line) => line.split(/[\s,]+/).filter(Boolean)),
    ]),
  );

  const entities = extractNamedBlocks(source, 'entity').map(({ name, body }) => {
    const lifecycleBlock = extractBlock(body, /\blifecycle\s*\{/);
    const transitions = cleanLines(lifecycleBlock?.body)
      .map((line) => /^([A-Za-z0-9_]+)\s*->\s*([A-Za-z0-9_]+)$/.exec(line))
      .filter(Boolean)
      .map((m) => ({ from: m[1], to: m[2] }));
    const invBlock = extractBlock(body, /\binvariants\s*\{/);
    return { name, lifecycle: transitions, invariants: cleanLines(invBlock?.body) };
  });

  const behaviors = extractNamedBlocks(source, 'behavior').map(({ name, body }) => {
    const preBlock = extractBlock(body, /\bpreconditions\s*\{/);
    const postBlock = extractBlock(body, /\bpostconditions\s*\{/);
    const invBlock = extractBlock(body, /\binvariants\s*\{/);
    return {
      name,
      preconditions: cleanLines(preBlock?.body),
      postconditions: cleanLines(postBlock?.body),
      invariants: cleanLines(invBlock?.body),
    };
  });

  return { schema: 'exo-skeleton.isl-contract/v1', domain, version, enums, entities, behaviors, raw: source };
}

export function loadProfileIslContract(profile) {
  const file = fileURLToPath(new URL(`../../harnesses/contracts/${profile}.isl`, import.meta.url));
  if (!fs.existsSync(file)) throw new Error(`No ISL contract for profile: ${profile}`);
  return parseIslContract(fs.readFileSync(file, 'utf8'));
}

/**
 * Optional conformance check against the local @isl-lang/parser if installed.
 * Never required for ExoSkill execution.
 */
export async function checkReferenceIslParser(source, parserPath = process.env.EXOSKILL_ISL_PARSER) {
  if (!parserPath || !fs.existsSync(parserPath)) return { available: false, valid: null, errors: [] };
  const { parseIslDomain } = await import(pathToFileURL(path.resolve(parserPath)).href);
  const parsed = parseIslDomain(source);
  return { available: true, valid: Boolean(parsed.success), errors: parsed.errors || [] };
}

/**
 * Evaluate parsed ISL behavioral rules against a recorded stateful execution trace.
 * Checks only rules actually declared in the parsed ISL contract, and reports
 * exact violated requirement IDs for targeted diagnosis/repair.
 */
export function verifyStatefulIslContract(contract, trace) {
  const violations = [];
  const fail = (requirement, detail) => violations.push({ requirement, detail });
  const entity = contract.entities.find((e) => e.name === 'Invoice');
  const behavior = contract.behaviors.find((b) => b.name === 'RecordPayment');
  if (!entity || !behavior) throw new Error('ISL contract missing Invoice entity or RecordPayment behavior');

  const allowedTransitions = new Set(entity.lifecycle.map((t) => `${t.from}->${t.to}`));
  const declaredInvariants = new Set([...entity.invariants, ...behavior.invariants]);
  const declaredPre = new Set(behavior.preconditions);

  // Check entity invariants across every observed invoice snapshot
  for (const snap of trace.snapshots || []) {
    const { label, invoice } = snap;
    if (!invoice) continue;
    if (declaredInvariants.has('paidCents >= 0') && !(typeof invoice.paidCents === 'number' && invoice.paidCents >= 0)) {
      fail('entity:Invoice.invariant:paidCents >= 0', `${label}: paidCents=${invoice.paidCents}`);
    }
    if (declaredInvariants.has('paidCents <= totalCents') && !(invoice.paidCents <= invoice.totalCents)) {
      fail('entity:Invoice.invariant:paidCents <= totalCents', `${label}: paidCents=${invoice.paidCents} > totalCents=${invoice.totalCents}`);
    }
    if (declaredInvariants.has('ledger_sum_matches_paid') && Array.isArray(invoice.payments)) {
      const sum = invoice.payments.reduce((acc, p) => acc + p.amountCents, 0);
      if (sum !== invoice.paidCents || !Number.isInteger(invoice.paidCents)) {
        fail('behavior:RecordPayment.invariant:ledger_sum_matches_paid', `${label}: sum(payments)=${sum} != paidCents=${invoice.paidCents}`);
      }
    }
    if (declaredInvariants.has('status_matches_balance')) {
      if (invoice.status === 'PAID' && invoice.paidCents !== invoice.totalCents) {
        fail('behavior:RecordPayment.invariant:status_matches_balance', `${label}: status PAID with paidCents=${invoice.paidCents}/${invoice.totalCents}`);
      }
      if (invoice.paidCents === invoice.totalCents && invoice.totalCents > 0 && invoice.status !== 'PAID' && invoice.status !== 'VOID') {
        fail('behavior:RecordPayment.invariant:status_matches_balance', `${label}: fully paid (${invoice.paidCents}/${invoice.totalCents}) but status=${invoice.status}`);
      }
      if (invoice.paidCents > 0 && invoice.paidCents < invoice.totalCents && invoice.status !== 'PARTIALLY_PAID') {
        fail('behavior:RecordPayment.invariant:status_matches_balance', `${label}: partial balance (${invoice.paidCents}/${invoice.totalCents}) but status=${invoice.status}`);
      }
    }
  }

  // Check migration / existing records preservation
  if (declaredInvariants.has('existing_records_preserved') && trace.migrationCheck) {
    const { beforeRecords, afterRecords } = trace.migrationCheck;
    for (const before of beforeRecords) {
      const after = afterRecords.find((r) => r.id === before.id);
      if (!after) {
        fail('behavior:RecordPayment.invariant:existing_records_preserved', `existing invoice ${before.id} missing after update`);
        continue;
      }
      if (after.totalCents !== before.totalCents || after.paidCents !== before.paidCents || after.status !== before.status) {
        fail('behavior:RecordPayment.invariant:existing_records_preserved', `invoice ${before.id} drifted: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
      }
    }
  }

  // Check every recorded RecordPayment operation against preconditions, lifecycle, idempotency, atomicity
  const seenPayments = new Map(); // key: `${invoiceId}:${paymentId}` -> { amountCents, paidAfter }
  for (const op of trace.operations || []) {
    const { name, input, before, after, ok, error, injectedCrash } = op;
    if (name !== 'RecordPayment') continue;

    // Lifecycle check on state change (only for non-idempotent transitions)
    const payKey = `${input.invoiceId}:${input.paymentId}`;
    const prior = seenPayments.get(payKey);
    const isExactReplay = Boolean(prior && prior.amountCents === input.amountCents);
    const isConflictingReplay = Boolean(prior && prior.amountCents !== input.amountCents);

    if (ok && before && after) {
      if (declaredPre.has('input.amountCents > 0') && !(Number.isInteger(input.amountCents) && input.amountCents > 0)) {
        fail('behavior:RecordPayment.precondition:input.amountCents > 0', `accepted non-positive payment ${input.amountCents} on ${input.invoiceId}`);
      }
      if (declaredInvariants.has('no_overpayment') && !isExactReplay) {
        const remaining = before.totalCents - before.paidCents;
        if (input.amountCents > remaining) {
          fail('behavior:RecordPayment.invariant:no_overpayment', `accepted payment ${input.amountCents} > remaining ${remaining}`);
        }
      }
      if (!isExactReplay && !allowedTransitions.has(`${before.status}->${after.status}`)) {
        fail('entity:Invoice.lifecycle', `illegal transition ${before.status} -> ${after.status} on ${input.invoiceId}`);
      }
      if (declaredInvariants.has('idempotent_payment') && isExactReplay) {
        if (after.paidCents !== before.paidCents || (after.payments?.length ?? 0) !== (before.payments?.length ?? 0)) {
          fail('behavior:RecordPayment.invariant:idempotent_payment', `duplicate paymentId ${input.paymentId} mutated paidCents ${before.paidCents} -> ${after.paidCents}`);
        }
      }
      if (declaredInvariants.has('idempotent_amount_consistent') && isConflictingReplay) {
        fail('behavior:RecordPayment.invariant:idempotent_amount_consistent', `conflicting duplicate paymentId ${input.paymentId} (${input.amountCents} vs ${prior.amountCents}) was accepted instead of rejected`);
      }
      if (!prior) seenPayments.set(payKey, { amountCents: input.amountCents, paidAfter: after.paidCents });
    }

    if (!ok || injectedCrash) {
      if (injectedCrash && ok) {
        fail('behavior:RecordPayment.invariant:atomic_on_failure', `operation succeeded despite injected persistence failure on ${input.invoiceId}`);
      }
      if (declaredInvariants.has('atomic_on_failure') && before && after) {
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          fail('behavior:RecordPayment.invariant:atomic_on_failure', `failed operation (${error || 'crash'}) mutated invoice ${input.invoiceId}: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
        }
      }
    }
  }

  return {
    engine: 'isl-contract',
    domain: contract.domain,
    passed: violations.length === 0,
    violationCount: violations.length,
    violations,
  };
}
