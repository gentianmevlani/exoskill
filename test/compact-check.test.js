import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCompactReply, shortenCompactReply } from '../src/abilities/compact-check.js';

const fence = String.fromCharCode(96).repeat(3);
const block = fence + 'sh\nprintf "%s" "true"\n' + fence;
const contract = {
  source: 'Preview only. Follow this procedure.\n' + block,
  required: ['Preview only.'], forbidden: ['Run on production'], maxWords: 2,
};

test('compact checker accepts exact literals and unchanged code at the word limit', () => {
  assert.deepEqual(checkCompactReply({ ...contract, draft: 'Preview only.\n' + block }),
    { pass: true, words: 2, maxWords: 2, violations: [] });
});

test('compact checker detects changed code and missing or unsafe wording independently', () => {
  const result = checkCompactReply({ ...contract, draft: 'Run on production.\n' + block.replace('true', 'false') });
  assert.deepEqual(result.violations.map(({ code }) => code),
    ['word-budget', 'missing-literals', 'forbidden-literals', 'changed-code']);
});

test('local shortening uses approved wording and preserves fenced code bytes and required facts', () => {
  const crlfBlock = block.replaceAll('\n', '\r\n').replace('true', 'In order to start');
  const draft = `Preview only. In order to start, run the command.\r\n${crlfBlock}`;
  const input = { source: draft, draft, maxWords: 8, required: ['Preview only.', 'start', 'run the command.'],
    rewrites: [{ from: 'In order to', to: 'To' }] };
  const result = shortenCompactReply(input);
  assert.equal(result, `Preview only. To start, run the command.\r\n${crlfBlock}`);
  assert.equal(checkCompactReply({ ...input, draft: result }).pass, true);
});

test('local shortening falls back if an edit drops a fact, misses budget, or crosses ambiguous code', () => {
  const draft = 'Do not deploy. In order to start, run the command.';
  const contract = { source: draft, draft, required: ['not', 'run the command'], maxWords: 3 };
  const rewrites = [{ from: 'not deploy', to: 'deploy' }, { from: 'In order to', to: 'To' }];
  assert.equal(shortenCompactReply({ ...contract, rewrites }), draft);
  assert.equal(shortenCompactReply({ ...contract, draft: draft.replace('not ', ''), rewrites }), draft.replace('not ', ''));
  const quoted = `${draft}\n> ${fence}sh\n> In order to start\n> ${fence}`;
  assert.equal(shortenCompactReply({ ...contract, draft: quoted, source: quoted, maxWords: 11, rewrites }), quoted);
});

test('reusable shortening preserves dates, negation and exact code without custom rules', () => {
  const draft = `Please note that cache is read-only until 18:20 UTC. Do not flush Redis.\r\n${block}`;
  const input = { source: draft, draft, maxWords: 11, required: ['cache is read-only until 18:20 UTC.', 'Do not flush Redis.'] };
  const result = shortenCompactReply(input);
  assert.equal(result, `cache is read-only until 18:20 UTC. Do not flush Redis.\r\n${block}`);
  assert.equal(checkCompactReply({ ...input, draft: result }).pass, true);
});

test('reusable shortening leaves protected openers and interior wording intact', () => {
  const protectedDraft = 'Please note that evidence is preliminary.';
  const interiorDraft = 'Put the rows in order to prepare the table.';
  for (const [draft, required] of [[protectedDraft, ['Please note that']], [interiorDraft, ['rows in order']]]) {
    assert.equal(shortenCompactReply({ source: draft, draft, required, maxWords: 4 }), draft);
  }
});
