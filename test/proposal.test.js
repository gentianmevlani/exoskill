import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateProposal, validateJavaScriptProposal, isValidatedProposal } from '../src/capability/proposal.js';
import { integrationFindings } from '../src/capability/source-analysis.js';
import { checkSha256Output } from '../src/capability/argv-runtime.js';
import { importCapability } from '../src/capability/compiler.js';
import { DEFAULT_BUDGET, HOSTS, PROFILES, discoverCapability } from '../src/capability/discover.js';

const files = { README: { text: 'make cli\ncli --sha256 file', sha256: 'a'.repeat(64) } };
const draft = () => ({ id: 'test-cli', binaries: [{ name: 'cli', source: 'cli' }], steps: [['make', 'cli']], tool: { name: 'digest', description: 'Compute digest', binary: 'cli', argv: ['--sha256', '{input}'] }, evidence: [{ for: 'steps.0', path: 'README', lineStart: 1, lineEnd: 1, quote: 'make cli' }, { for: 'tool', path: 'README', lineStart: 2, lineEnd: 2, quote: 'cli --sha256 file' }], unknowns: [] });
test('proposal is immutable, process-bound and source-cited', () => {
  const input = draft(); const spec = validateProposal(input, { repository: 'https://github.com/example/cli' }, files);
  input.steps[0][0] = 'sh';
  assert.equal(spec.steps[0][0], 'make'); assert.ok(Object.isFrozen(spec.tools[0]));
  assert.ok(isValidatedProposal(spec)); assert.ok(!isValidatedProposal(structuredClone(spec)));
  assert.equal(spec.provenance.evidence[0].sourceSha256, files.README.sha256);
});
test('proposal rejects policy overrides, path escape, schema and oracle control', () => {
  for (const field of ['baseImage', 'repository', 'platform', 'selftest', 'candidateValidation', 'inputSchema', 'network']) {
    assert.throws(() => validateProposal({ ...draft(), [field]: 'override' }, {}, files), /Unknown proposal/);
  }
  for (const value of ['../cli', '/cli', 'out/../../cli']) { const d = draft(); d.binaries[0].source = value; assert.throws(() => validateProposal(d, {}, files), /Unsafe/); }
  assert.throws(() => importCapability({ candidate: { adapter: 'argv/v1' } }), /must pass proposal/);
});
test('proposal requires matching citations for every step and rejects extra templates', () => {
  const d = draft(); d.evidence[0].quote = 'invented'; assert.throws(() => validateProposal(d, {}, files), /does not match/);
  const missing = draft(); missing.steps.push(['make']); assert.throws(() => validateProposal(missing, {}, files), /Cite each/);
  const template = draft(); template.tool.argv.push('{command}'); assert.throws(() => validateProposal(template, {}, files), /Only/);
  const shell = draft(); shell.steps[0] = ['sh', '-c', 'make']; assert.throws(() => validateProposal(shell, {}, files), /Unsupported/);
});
test('independent digest oracle rejects wrong, duplicate, missing and embedded hashes', () => {
  const input = Buffer.from('independent\0bytes'); const digest = crypto.createHash('sha256').update(input).digest('hex');
  checkSha256Output(Buffer.from(`${digest}  /input/source\n`), input);
  for (const output of ['0'.repeat(64), `${digest} ${digest}`, 'no digest', `a${digest}z`]) assert.throws(() => checkSha256Output(Buffer.from(output), input), /SHA-256 check failed/);
});

test('source-bound import finding constrains a Node recipe entrypoint', () => {
  const cli = "import './parser.js'\nprocess.stdout.write('result')\n";
  const files = { 'cli.js': { text: cli, sha256: crypto.createHash('sha256').update(cli).digest('hex') },
    'parser.js': { text: '', sha256: 'b'.repeat(64) } };
  const observation = { label: 'cli.js', properties: { static_analysis: { references: [
    { kind: 'static-import', specifier: './parser.js', location: { start: { line: 1 } } },
  ] } } };
  const valid = { kind: 'javascript-asset', identity: { sha256: files['cli.js'].sha256 }, observations: [observation] };
  const evidence = { raw: { evidence_id: 'source-observation', normalized_result: { graph: { nodes: [
    { ...valid, identity: { sha256: '0'.repeat(64) } }, valid,
  ] } } } };
  const findings = integrationFindings(evidence, files);
  assert.equal(findings.length, 1);
  const draft = { id: 'json5', entrypoint: 'cli.js', argv: ['{input}'], unknowns: [],
    evidence: [{ for: 'tool', path: 'cli.js', lineStart: 2, lineEnd: 2, quote: 'process.stdout.write' }],
    sourceFinding: findings[0].id };
  const spec = validateJavaScriptProposal(draft, {}, files, findings);
  assert.equal(spec.provenance.sourceFinding.to, 'parser.js');
  assert.throws(() => validateJavaScriptProposal({ ...draft, entrypoint: 'parser.js' }, {}, files, findings), /source import finding/);
  assert.throws(() => validateJavaScriptProposal(draft, {}, files), /unavailable/);
});

test('CommonJS require, extensionless Node shebang scripts, and hjson-to-json profile validate cleanly', () => {
  const cli = "#!/usr/bin/env node\nconst h = require('../lib/hjson');\nif (args.j) process.stdout.write(JSON.stringify(h.parse(text)));\n";
  const cliHash = crypto.createHash('sha256').update(cli).digest('hex');
  const files = {
    'bin/hjson': { text: cli, sha256: cliHash },
    'lib/hjson.js': { text: 'module.exports = {};\n', sha256: 'c'.repeat(64) },
    'README': { text: 'not a node script\n', sha256: 'd'.repeat(64) },
  };
  const observation = { label: 'bin/hjson.__exo_shebang__.js', properties: { static_analysis: { references: [
    { kind: 'require', specifier: '../lib/hjson', location: { start: { line: 2 } } },
    { kind: 'require', specifier: 'fs', location: { start: { line: 1 } } },
  ] } } };
  const evidence = {
    shebangAliases: { 'bin/hjson.__exo_shebang__.js': 'bin/hjson' },
    raw: { evidence_id: 'ev-cjs', normalized_result: { graph: { nodes: [
      { kind: 'javascript-asset', identity: { sha256: cliHash }, observations: [observation, observation] },
      { kind: 'javascript-asset', identity: { sha256: '0'.repeat(64) }, observations: [observation] },
    ] } } },
  };
  const findings = integrationFindings(evidence, files);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].from, 'bin/hjson');
  assert.equal(findings[0].to, 'lib/hjson.js');
  const draft = {
    id: 'hjson-cli', entrypoint: 'bin/hjson', argv: ['-j', '{input}'], unknowns: [],
    evidence: [{ for: 'tool', path: 'bin/hjson', lineStart: 3, lineEnd: 3, quote: 'if (args.j)' }],
    sourceFinding: findings[0].id,
  };
  const spec = validateJavaScriptProposal(draft, {}, files, findings, 'hjson-to-json');
  assert.equal(spec.candidateValidation, 'hjson-to-json');
  assert.equal(spec.tools[0].name, 'convert_hjson');
  assert.equal(spec.provenance.sourceFinding.from, 'bin/hjson');
  assert.throws(() => validateJavaScriptProposal({ ...draft, entrypoint: 'README', sourceFinding: undefined }, {}, files, undefined, 'hjson-to-json'), /Invalid Node entrypoint/);
});

test('author-server MCP returns JSON object records for every tool and validates profiles', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'author-mcp-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = '#!/usr/bin/env node\nrequire("./p");\nconsole.log(process.argv[2]);\n';
  const sha = crypto.createHash('sha256').update(cli).digest('hex');
  const dossier = {
    source: { repository: 'https://github.com/example/h', commit: 'a'.repeat(40), archiveSha256: 'b'.repeat(64), archivePrefix: 'h/' },
    files: { 'bin/h': { text: cli, sha256: sha }, 'bin/p.js': { text: 'module.exports={};\n', sha256: 'c'.repeat(64) } },
    profile: 'hjson-to-json',
    findings: [{ id: 'f1', from: 'bin/h', to: 'bin/p.js', specifier: './p', line: 2, evidenceId: 'ev1', sourceSha256: sha }],
  };
  fs.writeFileSync(path.join(dir, 'dossier.json'), JSON.stringify(dossier));
  const server = fileURLToPath(new URL('../src/capability/author-server.js', import.meta.url));
  const msgs = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } },
    { id: 2, method: 'tools/call', params: { name: 'list_source', arguments: {} } },
    { id: 3, method: 'tools/call', params: { name: 'get_source_findings', arguments: {} } },
    { id: 4, method: 'tools/call', params: { name: 'read_source', arguments: { path: 'bin/h', start: 1, count: 10 } } },
  ];
  const run = spawnSync(process.execPath, [server, dir], { encoding: 'utf8', input: msgs.map((m) => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n', timeout: 10000 });
  assert.equal(run.status, 0, run.stderr);
  const replies = run.stdout.trim().split('\n').map(JSON.parse);
  for (const reply of replies.slice(1)) {
    const parsed = JSON.parse(reply.result.content[0].text);
    assert.equal(typeof parsed, 'object');
    assert.ok(!Array.isArray(parsed), 'MCP tool payload must be a JSON object record');
  }
  assert.equal(JSON.parse(replies[1].result.content[0].text).files.length, 2);
  assert.equal(JSON.parse(replies[2].result.content[0].text).findings[0].id, 'f1');
  assert.match(JSON.parse(replies[3].result.content[0].text).content, /^1: #!\/usr\/bin\/env node/);
  assert.ok(Object.hasOwn(PROFILES, 'hjson-to-json'));
  assert.ok(HOSTS.includes('codex') && HOSTS.includes('gemini'));
  assert.ok(DEFAULT_BUDGET.tokens > 0 && DEFAULT_BUDGET.wallMs > 0);
  assert.throws(() => discoverCapability({ repository: 'https://github.com/a/b', workspace: dir, profile: 'unknown' }), /Unsupported profile/);
  assert.throws(() => discoverCapability({ repository: 'https://github.com/a/b', workspace: dir, host: 'unknown' }), /Unsupported host/);
});
