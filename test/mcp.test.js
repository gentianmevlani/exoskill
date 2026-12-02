import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

function session(messages) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [cli, 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const replies = [];
    let buf = '';
    const want = messages.filter((m) => m.id !== undefined).length;
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        replies.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
        if (replies.length === want) { p.kill(); resolve(replies); }
      }
    });
    p.on('error', reject);
    setTimeout(() => { p.kill(); reject(new Error('timeout: ' + JSON.stringify(replies))); }, 15000);
    for (const m of messages) p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  });
}

test('MCP server: initialize, list tools, call abilities_list and agent add plan over stdio', async () => {
  const [init, list, call, add, bad] = await session([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'abilities_list', arguments: {} } },
    { id: 4, method: 'tools/call', params: { name: 'abilities_add', arguments: { id: 'headroom', harness: 'claude' } } },
    { id: 5, method: 'tools/call', params: { name: 'abilities_add', arguments: { id: 'nope' } } },
  ]);
  assert.equal(init.result.serverInfo.name, 'agent-abilities');
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), [
    'abilities_add', 'abilities_bind', 'abilities_compact_check', 'abilities_compress_output', 'abilities_expand_output',
    'abilities_frontend_audit', 'abilities_list', 'abilities_pdf_form_fill',
    'abilities_pdf_form_inspect', 'abilities_pdf_ocr', 'abilities_pdf_text', 'abilities_status', 'abilities_verify', 'abilities_verify_result',
  ]);
  const rows = JSON.parse(call.result.content[0].text);
  assert.ok(rows.some((r) => r.id === 'caveman' && r.kind === 'agent'));
  assert.ok(rows.some((r) => r.id === 'undo-delete' && r.kind === 'code'));
  const planned = JSON.parse(add.result.content[0].text);
  assert.equal(planned.kind, 'agent');
  assert.match(planned.next, /only if they agree|Already installed/);
  assert.equal(bad.result.isError, true);
});
