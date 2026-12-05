// End-to-end test of the shipped `job-lease` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-job-lease-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'job-lease');
const BEHAVIORS = ['exclusive-claim', 'expired-lease-reclaimable-with-higher-fence', 'stale-holder-rejected', 'heartbeat-extends'];
const ID = 'job-lease@emails';
const FILE = 'src/emails.job-lease.js';

test('job-lease: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    const r = code.add(e, { root, on: 'emails' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /leaseMs = 30000/);
    assert.match(src, /performance\.now/);
    assert.doesNotMatch(src, /Date\.now/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['lease', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('job-lease: one targeted mutation per behavior turns exactly that behavior red', () => {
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
    code.add(entry(), { root, on: 'emails', params: { lease_ms: 45000 } });
    assert.match(fs.readFileSync(file, 'utf8'), /leaseMs = 45000/);
    assert.deepEqual(failing(), []);

    // The same worker may re-claim a live lease (a second executor with a new fence).
    let undo = mutate('now() < cur.expiresAt))', 'now() < cur.expiresAt && cur.workerId !== workerId))');
    assert.deepEqual(failing(), ['exclusive-claim']);
    undo();

    // Fencing token does not advance on reclaim.
    undo = mutate('(cur ? cur.token : 0) + 1', '(cur ? cur.token : 0) || 1');
    assert.deepEqual(failing(), ['expired-lease-reclaimable-with-higher-fence']);
    undo();

    // An expired lease can still heartbeat/complete if nobody reclaimed it.
    undo = mutate(' && now() < rec.expiresAt;', ';');
    assert.deepEqual(failing(), ['stale-holder-rejected']);
    undo();

    // Heartbeat succeeds but does not move expiry.
    undo = mutate('const next = { ...cur, expiresAt: now() + leaseMs };', 'const next = { ...cur };');
    assert.deepEqual(failing(), ['heartbeat-extends']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
