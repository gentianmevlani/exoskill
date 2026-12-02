import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { invokeArgv, loadArgvPack } from './argv-runtime.js';

const packDir = path.dirname(fileURLToPath(import.meta.url));
const workspace = process.argv[2] && path.resolve(process.argv[2]);
if (!workspace) throw new Error('Workspace argument required');
const pack = loadArgvPack(packDir);
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let reply;
  try {
    if (line.length > 65536) throw new Error('Message too large');
    const { id, method, params = {} } = JSON.parse(line);
    if (id === undefined) return;
    let result;
    if (method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: pack.id, version: '0.1.0' } };
    else if (method === 'tools/list') result = { tools: pack.spec.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
    else if (method === 'ping') result = {};
    else if (method === 'tools/call') {
      try { result = { content: [{ type: 'text', text: JSON.stringify(invokeArgv(packDir, workspace, params.name, params.arguments)) }] }; }
      catch (error) { result = { isError: true, content: [{ type: 'text', text: error.message }] }; }
    } else { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }) + '\n'); return; }
    reply = { jsonrpc: '2.0', id, result };
  } catch { reply = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid request' } }; }
  process.stdout.write(JSON.stringify(reply) + '\n');
});
