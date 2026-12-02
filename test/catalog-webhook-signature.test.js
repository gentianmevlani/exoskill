// End-to-end test of the shipped `webhook-signature` package: install into an empty repo, verify with
// the before-install proof, break the component and watch verify go red, and prove the check fires.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { validateCheck } from '../src/checks.js';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-webhook-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'webhook-signature');
const BEHAVIORS = ['accepts-signed', 'rejects-tampered', 'rejects-malformed', 'rejects-stale'];
const ID = 'webhook-signature@stripe';
const FILE = 'src/stripe.webhook-signature.js';

test('webhook-signature: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined, 'stack-independent');
    const r = code.add(e, { root, on: 'stripe' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /toleranceSeconds = 300/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/, 'no unfilled template params');

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['constant-time-compare', 'constant-time-compare', [FILE], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['verify', true], ['sign', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('webhook-signature: a broken verifier turns verify red on the behavior it broke', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const file = path.join(root, FILE);
  const failing = () => code.verify(root, ID).behaviors.filter((b) => b.result !== 'pass').map((b) => b.id);
  const mutate = (from, to) => {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes(from), `component still contains: ${from}`);
    fs.writeFileSync(file, src.replace(from, to));
    return () => fs.writeFileSync(file, src);
  };
  try {
    code.add(entry(), { root, on: 'stripe', params: { tolerance_seconds: 120 } });
    assert.match(fs.readFileSync(file, 'utf8'), /toleranceSeconds = 120/);
    assert.deepEqual(failing(), []);

    // Skip the timestamp check: replays are accepted.
    let undo = mutate('if (Math.abs(current / 1000 - timestamp) > toleranceSeconds)', 'if (false)');
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.problems, ['behavior rejects-stale test fails']);
    undo();

    // Skip the signature comparison: anything well-formed is accepted.
    undo = mutate('let match = false;', 'let match = true;');
    assert.deepEqual(failing(), ['rejects-tampered']);
    undo();

    // Sign the body without the timestamp: no real sender's signature matches any more, so every
    // behavior goes red (the reject tests each assert that an untouched request is accepted first).
    undo = mutate('.update(`${timestamp}.`)', '');
    assert.deepEqual(failing(), BEHAVIORS);
    undo();

    // Drop the well-formedness filter: a wrong-length signature reaches timingSafeEqual, which throws.
    // The catch-all still turns that into a rejection, so the contract holds…
    undo = mutate('candidates.filter((c) => HEX_SHA256.test(c))', 'candidates');
    assert.deepEqual(failing(), []);
    // …and without the catch-all too, verification throws on a wrong-length signature.
    const undoCatch = mutate("} catch {\n    return { ok: false, reason: 'malformed-signature' };", '} catch (e) {\n    throw e;');
    assert.deepEqual(failing(), ['rejects-malformed', 'rejects-stale']);
    undoCatch(); undo();

    // Reject everything.
    undo = mutate('return { ok: true, timestamp };', "return { ok: false, reason: 'signature-mismatch' };");
    assert.deepEqual(failing(), BEHAVIORS);
    undo();
    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('webhook-signature: the constant-time check fires on a string comparison of the signature', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const file = path.join(root, FILE);
  try {
    code.add(entry(), { root, on: 'stripe' });
    const good = fs.readFileSync(file, 'utf8');
    const loop = "if (timingSafeEqual(Buffer.from(c, 'hex'), want)) match = true;";
    assert.ok(good.includes(loop));

    // Behaviorally identical, so every test still passes; only the check can see it.
    const bad = (line) => { fs.writeFileSync(file, good.replace(loop, line)); return code.verify(root, ID); };
    for (const line of [
      "if (c.toLowerCase() === want.toString('hex')) match = true;",
      "const signature = c.toLowerCase(); const expected = want.toString('hex'); if (signature == expected) match = true;",
      "const given = c.toLowerCase(); if (!(given !== want.toString('hex'))) match = true;",
    ]) {
      const v = bad(line);
      assert.equal(v.ok, false, line);
      assert.deepEqual(v.behaviors.filter((b) => b.result !== 'pass'), [], 'tests cannot see a timing leak');
      assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant, f.severity]), [[FILE, 'constant-time-compare', 'constant-time-compare', 'error']], line);
      assert.equal(code.status(root)[0].state, 'drifted');
    }
    // The check is scoped to the component: the same line elsewhere in the repo is not this ability's business.
    fs.writeFileSync(file, good);
    fs.writeFileSync(path.join(root, 'src/other.js'), 'export const same = (signature, expected) => signature === expected;\n');
    assert.deepEqual(code.verify(root, ID).findings, []);

    // An invariant with no trusted check is a problem, not a silent pass.
    fs.rmSync(path.join(root, '.abilities', ID, 'checks'), { recursive: true });
    assert.ok(code.verify(root, ID).problems.includes('invariant constant-time-compare has no trusted check'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
