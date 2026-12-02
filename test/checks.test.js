import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCheckFiles, validateCheck, checkFile, normalizeCheck } from '../src/checks.js';
import { compile } from '../src/compile.js';
import { run } from '../src/adapters/claude-code.js';
import { generateChecks } from '../src/generate.js';

process.env.REFLEX_HOME = path.join(os.tmpdir(), 'reflex-checks-' + process.pid);
const packs = loadCheckFiles([new URL('../checks', import.meta.url).pathname]);

test('shipped check packs pass their own examples', () => {
  assert.ok(packs.length >= 2);
  for (const c of packs) assert.deepEqual(validateCheck(c), { ok: true }, c.id);
});

test('a check whose rule is wrong is rejected (mutation)', () => {
  const broken = { ...packs[0], rule: { pattern: 'definitelyNotPresent()' } };
  assert.equal(validateCheck(broken).ok, false);
  const tooBroad = { ...packs[0], rule: { kind: 'lexical_declaration' } };
  assert.match(validateCheck(tooBroad).reason, /good example/);
});

test('after-edit hook reports findings with line numbers, once per session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reflex-app-'));
  const file = path.join(dir, 'page.tsx');
  fs.writeFileSync(file, "import _ from 'lodash';\nexport async function P(){\n  const a = await A();\n  const b = await B();\n  return [a, b];\n}\n");
  const index = { ...compile([], []), checks: packs };
  const s = { id: 'c', turn: 1, surfaced: {}, used: {}, candidates: [] };
  const out = run(index, s, { session_id: 'c', hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } });
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.match(ctx, /page\.tsx:1 .*barrel-import-lodash/);
  assert.match(ctx, /page\.tsx:3 .*async-sequential-await/);
  assert.equal(run(index, s, { session_id: 'c', hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } }), null);
  assert.equal(checkFile(packs, path.join(dir, 'x.py')).length, 0); // glob scoping
});

test('generator keeps only checks that validate, repairing once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reflex-skill-'));
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, '---\nname: t\ndescription: d\n---\nNever import all of lodash.');
  const good = { id: 'lodash', language: 'tsx', message: 'm', rule: { pattern: "import $X from 'lodash'" }, examples: { bad: "import _ from 'lodash';", good: "import d from 'lodash/debounce';" } };
  const bad = { ...good, id: 'broken', rule: { pattern: 'nope()' } };
  const replies = [
    '```yaml\n' + JSON.stringify({ skill: 't', checks: [good, bad] }) + '\n```',
    '```yaml\n' + JSON.stringify({ skill: 't', checks: [{ ...bad, rule: { pattern: 'still_nope()' } }] }) + '\n```',
    '```yaml\n{"skill":"t","checks":[]}\n```',
  ];
  let i = 0;
  const { kept, dropped } = generateChecks({ id: 't', file }, { call: () => replies[i++] });
  assert.deepEqual(kept.map((c) => c.id), ['lodash']);
  assert.equal(i, 3);
  assert.equal(normalizeCheck(kept[0], 't').lang, 'Tsx');
  assert.ok(Array.isArray(dropped));
});
