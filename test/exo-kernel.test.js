import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runQuery } from '../src/exo/engine.js';

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exo-m1-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function refuses(result, reason) {
  assert.equal(Object.hasOwn(result, 'value'), false);
  assert.match(result.abstain, reason);
}

test('verified query binds the exact input bytes and observes rewrites', async (t) => {
  const root = workspace(t);
  const query = { file: 'rows.json', format: 'json', path: ['*'], agg: 'count' };
  const file = path.join(root, query.file);
  for (const [text, count] of [['\uFEFF[1,2]', 2], ['[1,2,3]', 3]]) {
    fs.writeFileSync(file, text);
    const result = await runQuery({ root, query });
    assert.equal(result.value, count);
    assert.equal(result.receipt.check.status, 'agreed');
    assert.equal(result.receipt.inputs[0].sha256, createHash('sha256').update(text).digest('hex'));
  }

  fs.writeFileSync(file, Buffer.from([0xff]));
  refuses(await runQuery({ root, query }), /UTF-8|encoding/i);

  const outside = path.join(workspace(t), 'external.json');
  fs.writeFileSync(outside, '[9]');
  fs.symlinkSync(outside, path.join(root, 'external.json'));
  refuses(await runQuery({ root, query: { ...query, file: 'external.json' } }), /escapes/);
});

test('query explicitly refuses parser depth, result size and evaluator deadline', async (t) => {
  const root = workspace(t);
  const query = { file: 'input.json', format: 'json', agg: 'one' };
  const file = path.join(root, query.file);

  fs.writeFileSync(file, '['.repeat(130) + '0' + ']'.repeat(130));
  refuses(await runQuery({ root, query }), /depth limit/);

  fs.writeFileSync(file, JSON.stringify('a'.repeat(65536)));
  refuses(await runQuery({ root, query }), /output limit/);

  fs.writeFileSync(file, '42');
  refuses(await runQuery({ root, query, timeoutMs: 1 }), /kernel timeout/);
});

test('an unsupported decimal cannot pass when the kernel rounds it', async (t) => {
  const root = workspace(t);
  const query = { file: 'precision.json', format: 'json', agg: 'one' };
  fs.writeFileSync(path.join(root, query.file), '1.00000000000000000001');
  const result = await runQuery({ root, query });
  refuses(result, /oracle refused: .*precision/);
  assert.equal(result.receipt.check.status, 'refused');
});
