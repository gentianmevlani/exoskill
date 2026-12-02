import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
const verifier = 'abilities_verify_result';
const readJson = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));

function run(args, input) {
  const result = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', timeout: 10000 });
  assert.ifError(result.error);
  return result;
}

function mcp(...messages) {
  const input = messages.map((msg, id) => JSON.stringify({ jsonrpc: '2.0', id, ...msg })).join('\n') + '\n';
  const response = run(['mcp'], input);
  assert.equal(response.status, 0, response.stderr);
  return response.stdout.trim().split('\n').map((row) => JSON.parse(row).result);
}

function call(args) {
  return { method: 'tools/call', params: { name: verifier, arguments: args } };
}

test('portable plugin and Codex/Claude config resolve the same MCP server', () => {
  const plugin = readJson('plugin.json');
  const codex = readJson('.codex-plugin/plugin.json');
  const claude = readJson('.claude-plugin/plugin.json');
  assert.equal(plugin.name, codex.name);
  assert.equal(plugin.name, claude.name);
  assert.equal(codex.mcpServers, claude.mcpServers);
  const { type, ...server } = readJson('mcp.json').mcpServers.exoskill;
  assert.equal(type, 'stdio');
  assert.deepEqual(server, readJson(codex.mcpServers).mcpServers.exoskill);
  assert.ok(readJson('package.json').bin[server.command]);
});

test('CLI and MCP discover the same tools and return identical verification results', () => {
  const result = { 'plugin/result': { '~files': [{ name: 'summary.pdf', pages: 2, optional: null }] } };
  const base = '/plugin~1result/~0files/0';
  const checks = [{ path: `${base}/name`, equals: 'summary.pdf' }, { path: `${base}/optional`, equals: null }];
  const pass = { result, checks };
  const fail = { result, checks: [...checks, { path: `${base}/pages`, equals: '2' }, { path: '/plugin~1result/~0files/length' }, { path: '/constructor' }] };
  const [list, mcpPass, mcpFail] = mcp({ method: 'tools/list' }, call(pass), call(fail));
  const cliList = run(['tools']);
  assert.equal(cliList.status, 0, cliList.stderr);
  assert.deepEqual(JSON.parse(cliList.stdout), list);
  const cliPass = run(['invoke', verifier], JSON.stringify(pass));
  const cliFail = run(['invoke', verifier], JSON.stringify(fail));
  assert.equal(cliPass.status, 0, cliPass.stderr);
  assert.equal(cliFail.status, 1);
  assert.deepEqual(JSON.parse(cliPass.stdout), mcpPass.structuredContent);
  assert.deepEqual(JSON.parse(cliFail.stdout), mcpFail.structuredContent);
  assert.deepEqual(mcpPass.structuredContent, { pass: true, checked: 2, violations: [] });
  assert.deepEqual(mcpFail.structuredContent.violations, [
    { index: 2, path: `${base}/pages`, code: 'mismatch' },
    { index: 3, path: '/plugin~1result/~0files/length', code: 'missing' },
    { index: 4, path: '/constructor', code: 'missing' },
  ]);
});

test('verifier accepts a root check and rejects malformed or empty check lists', () => {
  const [root, badPath, noChecks] = mcp(
    call({ result: false, checks: [{ path: '', equals: false }] }),
    call({ result: {}, checks: [{ path: '/bad~2' }] }),
    call({ result: {}, checks: [] }),
  );
  assert.equal(root.structuredContent.pass, true);
  assert.equal(badPath.isError, true);
  assert.equal(noChecks.isError, true);
});
