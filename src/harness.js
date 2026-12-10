// A small harness-pack runtime. Receipts establish check results for declared inputs,
// not application correctness. Host hooks are opt-in; unsupported controls stay explicit.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { globToRegExp } from './route.js';

const require = createRequire(import.meta.url);
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ID = /^[a-z][a-z0-9-]*$/;
const LANG = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'Tsx', ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', tsx: 'Tsx' };
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

function packDir(root, id) {
  if (!ID.test(id)) throw new Error('Invalid harness id');
  // State paths must not escape through a project-controlled symlink.
  const base = path.join(root, '.harnesses');
  const dir = path.join(base, id);
  for (const p of [base, dir, path.join(dir, 'pack.json'), path.join(dir, 'receipt.json'), path.join(dir, 'claude-hooks.json')]) {
    let stat;
    try { stat = fs.lstatSync(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (stat?.isSymbolicLink()) throw new Error(`Symlink is not supported: ${p}`);
  }
  return dir;
}

export function capabilities(host = 'cli') {
  if (!['cli', 'claude', 'codex'].includes(host)) throw new Error(`Unknown host: ${host}`);
  return {
    host,
    verification: { state: 'enforced', scope: 'An explicit verify command exits nonzero when checks fail.' },
    completion_gate: host === 'claude'
      ? { state: 'available', scope: 'Requires loading the emitted Claude Code hooks. Activation is not detected.' }
      : { state: 'unsupported', scope: 'No completion-hook adapter implemented for this host.' },
    permission_isolation: { state: 'unsupported', scope: 'Permissions are declarations; this runtime does not sandbox the tool.' },
  };
}

export function loadPack(root, id = 'code-reliability') {
  const file = path.join(packDir(root, id), 'pack.json');
  const raw = fs.readFileSync(file, 'utf8');
  const shipped = fs.readFileSync(path.join(packageRoot, 'harnesses', `${id}.json`), 'utf8');
  if (raw !== shipped) throw new Error('Installed pack differs from the shipped pinned contract; reinstall explicitly.');
  const pack = JSON.parse(raw);
  if (pack.schema !== 'abilities.harness/v1' || pack.id !== id) throw new Error('Invalid harness contract');
  return pack;
}

const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";

export function harnessCommand(command, id, root, host) {
  return ['exoskill', 'harness', command, id, '--host', host, '--root', path.resolve(root)]
    .map(arg => /^[a-zA-Z0-9_./-]+$/.test(arg) ? arg : quote(arg))
    .join(' ');
}

export function hooksConfig(root, id = 'code-reliability', host = 'claude') {
  if (capabilities(host).completion_gate.state === 'unsupported') throw new Error(`completion_gate is unsupported for ${host}`);
  const cli = fileURLToPath(new URL('./harness-cli.js', import.meta.url));
  const command = [process.execPath, cli, 'hook', id, '--root', fs.realpathSync(root)].map(quote).join(' ');
  return { hooks: { Stop: [{ hooks: [{ type: 'command', command, timeout: 30 }] }] } };
}

export function addPack(root, id = 'code-reliability', host = 'cli') {
  root = fs.realpathSync(root);
  const report = capabilities(host);
  const dir = packDir(root, id);
  const source = path.join(packageRoot, 'harnesses', `${id}.json`);
  const raw = fs.readFileSync(source, 'utf8');
  if (fs.existsSync(path.join(dir, 'pack.json'))) throw new Error('Harness already exists; remove its directory explicitly before reinstalling.');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.json'), raw, { flag: 'wx' });
  const config = path.join(dir, 'claude-hooks.json');
  if (host === 'claude') writeJson(config, hooksConfig(root, id));
  return { id, state: 'configured', capabilities: report, ...(host === 'claude' ? { hooksFile: config } : {}), next: harnessCommand('verify', id, root, host) };
}

function toolIdentity(pack) {
  // Only this reviewed tool is supported. A manifest cannot choose arbitrary code.
  if (pack.tool.name !== '@ast-grep/napi') throw new Error('Unsupported tool');
  let metaFile;
  try { metaFile = require.resolve('@ast-grep/napi/package.json'); } catch {
    throw new Error(`This harness needs @ast-grep/napi ${pack.tool.version} installed next to exoskill: npm i -g exoskill @ast-grep/napi@${pack.tool.version}`);
  }
  const meta = json(metaFile);
  // npm omits package-lock.json from published packages. Ship the reviewed tool
  // pin separately so the same validation runs from a checkout or an npm tarball.
  const locked = json(path.join(packageRoot, 'harnesses/tools.lock.json'))['@ast-grep/napi'];
  if (meta.version !== pack.tool.version || locked?.version !== pack.tool.version || locked?.integrity !== pack.tool.integrity) {
    throw new Error('Tool version or lockfile integrity does not match the pack');
  }
  const ag = require('@ast-grep/napi'); // Missing native dependency is a failure, never a clean scan.
  const files = Object.keys(require.cache).filter((file) => file.includes(`${path.sep}@ast-grep${path.sep}`)).sort();
  const identity = {
    name: meta.name, version: meta.version, integrity: locked.integrity, node: process.version,
    files: files.map((file) => [path.relative(path.dirname(metaFile), file), hash(fs.readFileSync(file))]),
  };
  return { ag, identity };
}

function snapshot(root, pack) {
  const files = [];
  const patterns = pack.inputs.map(globToRegExp);
  const excluded = new Set(pack.excludeDirectories);
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && excluded.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (entry.isSymbolicLink()) throw new Error(`Symlink is not supported: ${relative}`);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && patterns.some((p) => p.test(relative))) {
        const content = fs.readFileSync(file, 'utf8');
        files.push({ file: relative, hash: hash(content), content });
      }
    }
  }
  visit(root);
  return files;
}

function subject(root, pack) {
  const { ag, identity } = toolIdentity(pack);
  const files = snapshot(root, pack);
  const runtime = ['harness.js', 'harness-cli.js', 'route.js', 'text.js'].map((name) => [name, hash(fs.readFileSync(new URL(name, import.meta.url)))]);
  const digest = hash(JSON.stringify({ root: fs.realpathSync(root), pack, tool: identity, runtime, files: files.map(({ file, hash }) => [file, hash]) }));
  return { ag, identity, files, digest };
}

function scan(ag, files, pack) {
  // Check the detector before trusting its findings.
  for (const check of pack.checks) {
    const hits = (s) => ag.parse(ag.Lang.JavaScript, s).root().findAll({ rule: check.rule });
    if (!hits(check.examples.bad).length || hits(check.examples.good).length) throw new Error(`Detector examples failed: ${check.id}`);
  }
  const findings = [];
  for (const { file, content } of files) {
    const language = LANG[path.extname(file).slice(1)];
    if (!language) throw new Error(`Unsupported source language: ${file}`);
    const tree = ag.parse(ag.Lang[language], content).root();
    if (tree.findAll({ rule: { kind: 'ERROR' } }).length) throw new Error(`Source could not be parsed: ${file}`);
    for (const check of pack.checks) {
      for (const node of tree.findAll({ rule: check.rule })) {
        findings.push({ file, line: node.range().start.line + 1, check: check.id, message: check.message });
      }
    }
  }
  return findings;
}

export function verifyPack(root, id = 'code-reliability') {
  root = fs.realpathSync(root);
  const pack = loadPack(root, id);
  const before = subject(root, pack);
  const findings = scan(before.ag, before.files, pack);
  if (subject(root, loadPack(root, id)).digest !== before.digest) throw new Error('Inputs changed during verification; retry.');
  const receipt = {
    schema: 'abilities.harness-receipt/v1', id, packVersion: pack.version,
    state: findings.length || !before.files.length ? 'fail' : 'pass',
    subject: before.digest, checkedAt: new Date().toISOString(),
    files: before.files.map(({ file, hash }) => ({ file, hash })), tool: before.identity, findings,
    limitations: ['Static no-debugger check only; not application correctness.', 'Excluded directories are not checked.', 'Local receipt is not signed or an authorization boundary.'],
    ...(!before.files.length ? { reason: 'No matching source files; cannot establish verification.' } : {}),
  };
  writeJson(path.join(packDir(root, id), 'receipt.json'), receipt);
  return receipt;
}

export function statusPack(root, id = 'code-reliability') {
  try {
    root = fs.realpathSync(root);
    const pack = loadPack(root, id);
    const current = subject(root, pack);
    const receiptFile = path.join(packDir(root, id), 'receipt.json');
    if (!fs.existsSync(receiptFile)) return { id, state: 'unverified', reason: 'No verification receipt.' };
    const receipt = json(receiptFile);
    if (receipt.schema !== 'abilities.harness-receipt/v1' || receipt.id !== id || !['pass', 'fail'].includes(receipt.state)) throw new Error('Invalid verification receipt');
    if (receipt.subject !== current.digest) return { id, state: 'stale', reason: 'Source, file set, contract, runtime, or tool changed.' };
    return { id, state: receipt.state, subject: current.digest, findings: receipt.findings };
  } catch (e) { return { id, state: 'fail', reason: e.message }; }
}

export function completionHook(root, id, input) {
  if (input.hook_event_name !== 'Stop') throw new Error('Unsupported hook event');
  const status = statusPack(root, id);
  if (status.state === 'pass') return null;
  const reason = `Harness ${id}: ${status.state}. Run ${harnessCommand('verify', id, root, 'claude')} and fix failures before finishing.`;
  // This is a host continuation request, not a security boundary. Claude Code
  // controls continuation limits; a repeated Stop never mints a passing receipt.
  return { decision: 'block', reason };
}
