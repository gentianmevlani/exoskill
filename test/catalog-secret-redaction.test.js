// End-to-end test of the shipped `secret-redaction` package.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-secret-redaction-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'secret-redaction');
const BEHAVIORS = ['redacts-sensitive-keys', 'redacts-secret-patterns-in-strings', 'cycle-safe-and-non-mutating', 'preserves-non-secret-data'];
const ID = 'secret-redaction@api';
const FILE = 'src/api.secret-redaction.js';

test('secret-redaction: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'api' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /maxDepth = 8/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['no-raw-request-logging', 'no-raw-request-logging', ['src/**/*.js'], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['redactor', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('secret-redaction: breaking key, pattern, cycle, or over-redaction logic turns verify red; raw header logging is flagged', () => {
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
    code.add(entry(), { root, on: 'api', params: { max_depth: 5 } });
    assert.match(fs.readFileSync(file, 'utf8'), /maxDepth = 5/);
    assert.deepEqual(failing(), []);

    // Key matching becomes case-sensitive.
    let undo = mutate(".toLowerCase().replace(/[-_\\s]/g, '')", ".replace(/[-_\\s]/g, '')");
    assert.deepEqual(failing(), ['redacts-sensitive-keys']);
    undo();

    // The GitHub token pattern is dropped.
    undo = mutate('/\\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,', '');
    assert.deepEqual(failing(), ['redacts-secret-patterns-in-strings']);
    undo();

    // Circular references recurse until the depth cap instead of being detected.
    undo = mutate('if (ancestors.has(value)) return', 'if (false) return');
    assert.deepEqual(failing(), ['cycle-safe-and-non-mutating']);
    undo();

    // Over-redaction: any key containing "token" is masked.
    undo = mutate('const isSensitive = (key) => typeof key === \'string\' && sensitive.has(normalizeKey(key));', "const isSensitive = (key) => typeof key === 'string' && (sensitive.has(normalizeKey(key)) || /token|password/i.test(key));");
    assert.deepEqual(failing(), ['preserves-non-secret-data']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);

    // Logging raw request headers or the environment is flagged; redacted logging is not.
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/log.js'), 'export function a(req) { console.log("in", req.headers); logger.info(process.env); }\nexport function b(req, redact) { console.log("in", redact(req.headers)); }\n');
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [
      ['src/log.js', 'no-raw-request-logging', 'no-raw-request-logging'],
      ['src/log.js', 'no-raw-request-logging', 'no-raw-request-logging'],
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
