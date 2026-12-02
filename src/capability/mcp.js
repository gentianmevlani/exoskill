#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import readline from 'node:readline';
import { TOOLS } from './tools.js';
import { executeTool } from './runtime.js';

export function handleMessage(message, { packDir, workspace }) {
  const { id, method, params = {} } = message;
  if (id === undefined) return null;
  const result = (value) => ({ jsonrpc: '2.0', id, result: value });
  switch (method) {
    case 'initialize': return result({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ffmpeg-video', version: '0.1.0' }, instructions: 'Local video tools run only inside the pinned Docker environment. Tool availability is independent of skill recall. Outputs never overwrite existing files.' });
    case 'ping': return result({});
    case 'tools/list': return result({ tools: TOOLS });
    case 'tools/call':
      try { return result({ content: [{ type: 'text', text: JSON.stringify(executeTool(packDir, workspace, params.name, params.arguments || {})) }] }); }
      catch (e) { return result({ isError: true, content: [{ type: 'text', text: e.message }] }); }
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
}

export function serve({ packDir, workspace }) {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', (line) => {
    let reply;
    try {
      if (Buffer.byteLength(line) > 65536) throw new Error('Message too large');
      const message = JSON.parse(line);
      if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') throw new Error('Invalid JSON-RPC message');
      reply = handleMessage(message, { packDir, workspace });
    } catch { reply = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid or oversized JSON-RPC message' } }; }
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--workspace') { console.error('Usage: node mcp.js --workspace DIR'); process.exitCode = 1; }
  else serve({ packDir: path.dirname(fileURLToPath(import.meta.url)), workspace: path.resolve(args[1]) });
}
