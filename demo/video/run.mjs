import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { executeTool, hostConfiguration, installCapability, loadCapability } from '../../src/capability/runtime.js';
import { gradeArtifacts } from '../../bench/video-capability/accept.mjs';
import { fileHash } from '../../src/capability/common.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const packDir = path.join(root, '.harnesses/ffmpeg-video');
const pack = loadCapability(packDir);
const workspace = fs.mkdtempSync(path.join(root, '.harnesses/.video-demo-'));
const tasks = JSON.parse(fs.readFileSync(new URL('../../bench/video-capability/tasks.json', import.meta.url)));
const started = performance.now();
const invocations = [];
const resultFile = path.join(root, '.harnesses/video-demo-result.json');
fs.writeFileSync(resultFile, JSON.stringify({ result: 'running', imageId: pack.imageId, startedAt: new Date().toISOString(), releaseVerdict: 'NOT_EVALUATED' }, null, 2) + '\n');

function mcpSession(command, args, messages) {
  return new Promise((resolve, reject) => {
    const process = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '', errors = '';
    process.stdout.on('data', (chunk) => { text += chunk; });
    process.stderr.on('data', (chunk) => { errors += chunk; });
    process.on('error', reject);
    const timer = setTimeout(() => { process.kill(); reject(new Error('MCP session timeout')); }, 180000);
    process.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(errors));
      else { try { resolve(text.trim().split('\n').filter(Boolean).map(JSON.parse)); } catch (e) { reject(e); } }
    });
    for (const message of messages) process.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    process.stdin.end();
  });
}

try {
  const generated = executeTool(packDir, workspace, 'video_generate', { output: 'input.mp4', width: 320, height: 180, duration: 2, fps: 12 });
  const configs = hostConfiguration(packDir, workspace);
  const adapter = configs.claude.mcpServers['ffmpeg-video'];
  const replies = await mcpSession(adapter.command, adapter.args, [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'independent-demo-client', version: '1' } } },
    { method: 'notifications/initialized' }, { id: 2, method: 'tools/list' },
    ...tasks.map((task, index) => ({ id: index + 3, method: 'tools/call', params: { name: 'video_transform', arguments: { input: 'input.mp4', output: task.output, ...task.args } } })),
    { id: 20, method: 'tools/call', params: { name: 'video_probe', arguments: { input: '../escape.mp4' } } },
  ]);
  assert.equal(replies.length, 13);
  assert.equal(replies.find((r) => r.id === 2).result.tools.length, 3);
  for (const reply of replies.filter((r) => r.id >= 3 && r.id <= 12)) {
    assert.notEqual(reply.result.isError, true, JSON.stringify(reply));
    const data = JSON.parse(reply.result.content[0].text);
    invocations.push({ id: tasks[reply.id - 3].id, output: data.output, sha256: data.sha256, durationMs: data.durationMs });
  }
  assert.equal(replies.find((r) => r.id === 20).result.isError, true);
  const rows = gradeArtifacts(packDir, workspace, tasks);
  assert.equal(rows.filter((r) => r.result === 'fail').length, 0, JSON.stringify(rows));

  // A new project receives the exported environment and standalone adapter, not
  // this checkout's node_modules, an agent skill, or its original absolute paths.
  const second = path.join(workspace, 'second-project');
  fs.mkdirSync(second);
  const installed = installCapability(packDir, second);
  const reused = executeTool(installed.packDir, second, 'video_generate', { output: 'reused.mp4', duration: 1, pattern: 'blue' });
  assert.ok(reused.bytes > 0);
  fs.copyFileSync(path.join(workspace, 'resize.mp4'), path.join(root, '.harnesses/video-demo-output.mp4'));
  const result = {
    schema: 'abilities.video-capability-demo/v1', result: 'pass', repository: pack.repository, commit: pack.commit, imageId: pack.imageId,
    preparation: pack.preparation, tasks: rows, invocations, transport: 'Generated standalone MCP adapter; independent client, not a live Claude/Codex session',
    generatedInputSha256: generated.sha256, tasksSha256: fileHash(new URL('../../bench/video-capability/tasks.json', import.meta.url)),
    reuse: { secondProject: true, imageId: reused.imageId, bytes: reused.bytes }, denied: ['workspace traversal over MCP'],
    durationMs: performance.now() - started, agentBenchmark: 'NOT_RUN', releaseVerdict: 'NOT_EVALUATED',
  };
  fs.writeFileSync(resultFile, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  fs.writeFileSync(resultFile, JSON.stringify({ schema: 'abilities.video-capability-demo/v1', result: 'fail', imageId: pack.imageId,
    invocations, error: error.message, durationMs: performance.now() - started, agentBenchmark: 'NOT_RUN', releaseVerdict: 'NOT_EVALUATED' }, null, 2) + '\n');
  throw error;
} finally { fs.rmSync(workspace, { recursive: true, force: true }); }
