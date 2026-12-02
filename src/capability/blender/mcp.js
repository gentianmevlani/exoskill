#!/usr/bin/env node
// Standalone MCP stdio server for the ExoSkill Blender 3D Studio capability pack.
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BLENDER_TOOLS } from './tools.js';
import { executeBlenderTool } from './runtime.js';

export function handleBlenderMessage(request, { packDir, workspace }) {
  if (!request || typeof request !== 'object') throw new Error('Invalid JSON-RPC request');
  if (request.id === undefined) return null;
  if (request.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: request.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'exoskill-blender-studio', version: '0.1.0' },
      },
    };
  }
  if (request.method === 'ping') return { jsonrpc: '2.0', id: request.id, result: {} };
  if (request.method === 'tools/list') return { jsonrpc: '2.0', id: request.id, result: { tools: BLENDER_TOOLS } };
  if (request.method === 'tools/call') {
    try {
      const output = executeBlenderTool(packDir, workspace, request.params?.name, request.params?.arguments || {});
      return { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: JSON.stringify(output) }] } };
    } catch (error) {
      return { jsonrpc: '2.0', id: request.id, result: { isError: true, content: [{ type: 'text', text: error.message }] } };
    }
  }
  return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } };
}

export function serve({ packDir, workspace }) {
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
    .on('close', () => process.exit(0))
    .on('line', (line) => {
      if (!line.trim()) return;
      let id = null;
      try {
        const req = JSON.parse(line);
        id = req.id;
        const reply = handleBlenderMessage(req, { packDir, workspace });
        if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
      } catch (error) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32600, message: error.message } }) + '\n');
      }
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--workspace') {
    console.error('Usage: node mcp.js --workspace DIR');
    process.exitCode = 1;
  } else {
    serve({ packDir: path.dirname(fileURLToPath(import.meta.url)), workspace: path.resolve(args[1]) });
  }
}
