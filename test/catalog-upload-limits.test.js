// End-to-end test of the shipped `upload-limits` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-upload-limits-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'upload-limits');
const BEHAVIORS = ['valid-upload-accepted', 'oversize-and-empty-refused', 'spoofed-mime-refused', 'unsafe-filename-refused'];
const ID = 'upload-limits@avatars';
const FILE = 'src/avatars.upload-limits.js';

test('upload-limits: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'avatars' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /maxBytes = 5242880/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['policy', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('upload-limits: breaking size cap, magic-byte check, or filename validation turns verify red', () => {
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
    code.add(entry(), { root, on: 'avatars', params: { max_bytes: 1048576 } });
    assert.match(fs.readFileSync(file, 'utf8'), /maxBytes = 1048576/);
    assert.deepEqual(failing(), []);

    // Skip maxBytes check.
    let undo = mutate('if (bytes.byteLength > maxBytes)', 'if (false)');
    assert.deepEqual(failing(), ['oversize-and-empty-refused']);
    undo();

    // Trust declared MIME or extension instead of magic bytes.
    undo = mutate('const detected = detectMimeType(bytes);', "const detected = upload.declaredType ? upload.declaredType.split(';')[0].trim().toLowerCase() : (parsedName.ext === '.pdf' ? 'application/pdf' : parsedName.ext.startsWith('.jp') ? 'image/jpeg' : 'image/png');");
    assert.deepEqual(failing(), ['spoofed-mime-refused']);
    undo();

    // Accept any filename string without traversal checks.
    undo = mutate("if (/[/\\\\\\u0000-\\u001f\\u007f]/.test(filename) || filename.includes('..') || filename.startsWith('.')) return null;", '');
    let undoSafe = mutate('if (!SAFE_FILENAME_RE.test(filename)) return null;', '');
    assert.deepEqual(failing(), ['unsafe-filename-refused']);
    undoSafe(); undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
