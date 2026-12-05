// End-to-end test of the shipped `ssrf-guard` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { validateCheck } from '../src/checks.js';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-ssrf-guard-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'ssrf-guard');
const BEHAVIORS = ['blocks-private-destinations', 'pins-resolved-ip', 'rechecks-redirects', 'restricts-scheme-and-port'];
const ID = 'ssrf-guard@webhooks';
const FILE = 'src/webhooks.ssrf-guard.js';

test('ssrf-guard: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'webhooks' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /allowedPorts = \[80, 443\]/);
    assert.match(src, /maxRedirects = 3/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['outbound-through-guard', 'outbound-through-guard', ['src/**/*.js'], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['guard', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('ssrf-guard: breaking private-IP check, pinning, redirect re-validation, or port rule turns verify red; raw fetch is flagged', () => {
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
    code.add(entry(), { root, on: 'webhooks', params: { tls_port: 8443, max_redirects: 5 } });
    assert.match(fs.readFileSync(file, 'utf8'), /allowedPorts = \[80, 8443\]/);
    assert.match(fs.readFileSync(file, 'utf8'), /maxRedirects = 5/);

    // Only the first resolved address is vetted.
    let undo = mutate('for (const { address } of addresses) {', 'for (const { address } of addresses.slice(0, 1)) {');
    assert.deepEqual(failing(), ['blocks-private-destinations']);
    undo();

    // IPv4-mapped IPv6 is no longer unwrapped.
    undo = mutate('return v4(g[6], g[7]); // ::ffff:a.b.c.d', 'return false;');
    assert.deepEqual(failing(), ['blocks-private-destinations']);
    undo();

    // Connect to the hostname's second lookup instead of the vetted address.
    undo = mutate('address: addresses[0].address, family', 'address: (await lookup(host))[0].address, family');
    assert.deepEqual(failing(), ['pins-resolved-ip']);
    undo();

    // Redirect target is not re-vetted.
    undo = mutate('target = next.href;', 'target = next.href; if (true) { const { url: u2 } = { url: next }; return connect({ url: u2, address: PUBLIC_FOR_MUTATION, family: 4, method, headers, body, signal: init.signal, timeoutMs }); }');
    fs.writeFileSync(file, `const PUBLIC_FOR_MUTATION = '93.184.216.34';\n${fs.readFileSync(file, 'utf8')}`);
    assert.deepEqual(failing(), ['rechecks-redirects']);
    undo();

    // Port allow-list ignored.
    undo = mutate('if (!allowedPorts.includes(port))', 'if (false)');
    assert.deepEqual(failing(), ['restricts-scheme-and-port']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);

    // Raw outbound calls in the scoped modules are flagged.
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/preview.js'), 'export const get = (u) => fetch(u);\n');
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [['src/preview.js', 'outbound-through-guard', 'outbound-through-guard']]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('ssrf-guard: the default connector really connects to the pinned IP and preserves the Host header', async () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const server = http.createServer((req, res) => { res.setHeader('x-seen-host', req.headers.host); res.end(`hello ${req.url}`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    code.add(entry(), { root, on: 'webhooks' });
    const { connectPinned } = await import(pathToFileURL(path.join(root, FILE)).href + `?t=${Date.now()}`);
    const { port } = server.address();
    const res = await connectPinned({
      url: new URL(`http://pinned.example.test:${port}/path?q=1`), address: '127.0.0.1', family: 4,
      method: 'GET', headers: { host: `pinned.example.test:${port}` }, body: null, timeoutMs: 2000,
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-seen-host'), `pinned.example.test:${port}`);
    assert.equal(await res.text(), 'hello /path?q=1');
  } finally { server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
