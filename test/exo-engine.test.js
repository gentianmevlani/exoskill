import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { run, confine } from '../src/exo/engine.js';

const workspace = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exo-ws-'));
  fs.writeFileSync(path.join(root, 'app.log'), 'ERROR db\nINFO ok\nERROR disk\n');
  return root;
};

test('runs on named workspace files with a receipt, and refuses paths that escape', async () => {
  const root = workspace();
  const r = await run({ root, files: ['app.log'], spec: { op: 'count', args: ['^ERROR '] }, check: { op: 'matches', args: ['^ERROR\\b'] } });
  assert.equal(r.value, 2);
  assert.equal(r.receipt.check.agreed, true);
  assert.equal(r.receipt.inputs[0].path, 'app.log');
  assert.equal(r.receipt.evidence.count, 2);
  assert.deepEqual(r.receipt.evidence.sample.map((e) => e.line), [1, 3]);
  assert.throws(() => confine(root, '../../etc/passwd'), /escapes|ENOENT/);
  fs.symlinkSync('/etc/hosts', path.join(root, 'link'));
  assert.throws(() => confine(root, 'link'), /escapes/);
  const disagree = await run({ root, files: ['app.log'], spec: { op: 'count', args: ['^ERROR '] }, check: { op: 'count', args: ['^INFO '] } });
  assert.match(disagree.abstain, /disagree/);
});
