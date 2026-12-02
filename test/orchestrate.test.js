import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cacheKey, createResultCache, extractEvidence, operations, packBatches, runOperation, satisfies, stripJs } from '../src/abilities/orchestrate.js';

test('operations abstain on an unfamiliar format or a degenerate result', () => {
  const npm = { op: 'count', args: [String.raw`^    "node_modules/`], expect: [String.raw`"lockfileVersion": 3`] };
  assert.deepEqual(runOperation(npm, '  "lockfileVersion": 3,\n    "node_modules/a": {\n    "node_modules/b": {'), { value: 2 });
  assert.match(runOperation(npm, 'lockfileVersion: 9.0\npackages:').abstain, /format/);
  assert.match(runOperation({ op: 'count', args: ['^x'] }, 'y').abstain, /degenerate/);
  assert.match(runOperation({ op: 'mode', args: ['(a|b)'] }, 'a\nb').abstain, /unique maximum/);
  assert.equal(runOperation({ op: 'matches', args: [String.raw`(?<=^export\b.*)\b(?:GET|POST)\b`] }, 'export const { GET, POST } = h;\nexport { POST } from "x";').value, 3);
});

test('extraction keeps provenance and the enclosing block header', () => {
  const source = '=== FILE schema.prisma\nmodel Users {\n  id String\n' + '  filler Int\n'.repeat(40) + '  posts Post[] @relation(onDelete: Cascade)\n}';
  const { text, lines } = extractEvidence(source, 'relations with onDelete Cascade', { hints: ['onDelete: Cascade'], window: 1 });
  assert.ok(lines.includes('schema.prisma:1'), 'block header kept');
  assert.match(text, /^schema\.prisma:43\| {3}posts Post\[\]/m);
  assert.doesNotMatch(text, /schema\.prisma:20\|/);
});

test('scheduler packs independent items under budget and defers dependents', () => {
  const { batches, waiting } = packBatches([{ id: 'a', tokens: 60 }, { id: 'b', tokens: 50 }, { id: 'c', tokens: 30 }, { id: 'd', tokens: 10, needs: ['a'] }], 100);
  assert.deepEqual(batches.map((b) => b.items.map((i) => i.id)), [['a', 'c'], ['b']]);
  assert.deepEqual(waiting.map((i) => i.id), ['d']);
  assert.ok(batches.every((b) => b.tokens <= 100));
});

test('cache keys follow the evidence and only verified answers are stored', () => {
  const cache = createResultCache(fs.mkdtempSync(path.join(os.tmpdir(), 'exo-cache-')));
  const key = cacheKey({ question: 'q', evidence: 'line A', model: 'm' });
  assert.notEqual(key, cacheKey({ question: 'q', evidence: 'line B', model: 'm' }));
  assert.notEqual(key, cacheKey({ question: 'q', evidence: 'line A', model: 'n' }));
  cache.set(key, { answer: 1, verified: false });
  assert.equal(cache.get(key), null);
  cache.set(key, { answer: 1, verified: true });
  assert.deepEqual(cache.get(key), { answer: 1, verified: true });
});

test('record operations, scoping, version ranges and the code scanner', () => {
  const lock = ['{', '  "packages": {', '    "": {', '      "version": "0.0.0",', '      "dependencies": {', '        "a": "^1"', '      },', '      "devDependencies": {', '        "b": "^1"', '      }', '    },',
    '    "node_modules/a": {', '      "version": "1.0.0",', '      "dependencies": {', '        "c": "^2"', '      }', '    },',
    '    "node_modules/b": {', '      "version": "1.2.0",', '      "peerDependencies": {', '        "c": "*"', '      }', '    },',
    '    "node_modules/c": {', '      "version": "2.0.0"', '    },', '    "node_modules/a/node_modules/c": {', '      "version": "2.1.0"', '    }', '  }', '}'].join('\n');
  const byName = { start: String.raw`^    "(?:[^"]*node_modules/)?(?<name>[^/"]*)": \{$`, fields: { version: String.raw`^      "version": "(?<value>[^"]+)"` },
    lists: { deps: { pattern: String.raw`^        "(?<value>[^"]+)": "`, start: String.raw`^      "(?:dev|optional)?[dD]ependencies": \{$`, end: String.raw`^      \}` } } };
  const within = { start: String.raw`^  "packages": \{$`, end: String.raw`^  \}` };
  assert.deepEqual(runOperation({ op: 'duplicates', args: [byName], within }, lock), { value: 1 });
  assert.deepEqual(runOperation({ op: 'reach', args: [byName, '', 'c'], within }, lock), { value: 'a' }, 'peer dependencies are not edges');
  assert.deepEqual(runOperation({ op: 'field', args: [byName, 'b', 'version'], within }, lock), { value: '1.2.0' });
  assert.match(runOperation({ op: 'field', args: [byName, 'c', 'version'], within }, lock).abstain, /no single/);
  assert.equal(satisfies('3.22.0', '<=3.22.0'), true);
  assert.equal(satisfies('6.29.1', '>=6.5.0 <6.29.1'), false);
  assert.equal(satisfies('1.5.0', '<1.0.0 || >=1.4.0'), true);
  assert.throws(() => satisfies('1.0.0', '^1.0.0'), /unsupported/);
  const code = 'const a = process.env.REAL;\n// process.env.COMMENT\nconst s = `x ${process.env.SUB} process.env.TEXT`;\nconst r = /process.env.RE/;\nconst q = "process.env.STR";';
  assert.deepEqual(operations.list(stripJs(code).split('\n'), String.raw`process\.env\.(\w+)`), ['REAL', 'SUB']);
  const bundleText = '=== FILE .env.example\nREAL=1\n=== FILE a.ts\n' + code;
  assert.deepEqual(runOperation({ op: 'difference', args: [{ files: String.raw`\.ts$`, transform: 'js-code', pattern: String.raw`process\.env\.(\w+)` }, { files: String.raw`^\.env\.example$`, pattern: '^(\\w+)=' }] }, bundleText), { value: 1 });
});
