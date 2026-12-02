import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { executeTool, loadCapability } from './runtime.js';
import { runIsolated } from './common.js';

export function isolationProbe(image) {
  const script = `
    const fs = require('fs'), net = require('net'), os = require('os');
    if (process.getuid() !== 65534) throw Error('Not non-root');
    const status = fs.readFileSync('/proc/self/status', 'utf8');
    if (!/^CapEff:\\s*0+$/m.test(status) || !/^NoNewPrivs:\\s*1$/m.test(status)) throw Error('Privilege restrictions missing');
    for (const file of ['/usr/local/bin/harness-write', '/root/harness-write']) {
      let denied = false; try { fs.writeFileSync(file, 'x'); } catch { denied = true; }
      if (!denied) throw Error('Root filesystem was writable');
    }
    if (Object.keys(os.networkInterfaces()).some(k => k !== 'lo')) throw Error('Unexpected network interface');
    const socket = net.connect({ host: '1.1.1.1', port: 443 });
    socket.setTimeout(1500);
    socket.on('connect', () => { console.error('Network access succeeded'); process.exit(1); });
    socket.on('error', () => { console.log(JSON.stringify({nonRoot:true,capabilitiesDropped:true,noNewPrivileges:true,rootWriteDenied:true,networkDenied:true})); });
    socket.on('timeout', () => { socket.destroy(); console.error('Network denial was not established'); process.exit(1); });
  `;
  return JSON.parse(runIsolated({ image }, '/usr/local/bin/node', ['-e', script]).stdout);
}

export function validateCapability(packDir) {
  const started = performance.now();
  const pack = loadCapability(packDir);
  const workspace = fs.mkdtempSync(path.join(path.dirname(pack.packDir), '.video-acceptance-'));
  try {
    const isolation = isolationProbe(pack.imageId);
    const generated = executeTool(packDir, workspace, 'video_generate', { output: 'input.mp4', width: 320, height: 180, duration: 2, fps: 12 });
    const resized = executeTool(packDir, workspace, 'video_transform', { input: 'input.mp4', output: 'small.mp4', operation: 'resize', width: 160, height: 90 });
    assert.equal(resized.metadata.streams[0].width, 160);
    assert.equal(resized.metadata.streams[0].height, 90);
    assert.ok(Number(resized.metadata.format.duration) >= 1.9 && Number(resized.metadata.format.duration) <= 2.1);
    const thumbnail = executeTool(packDir, workspace, 'video_transform', { input: 'input.mp4', output: 'frame.png', operation: 'thumbnail' });
    assert.equal(thumbnail.metadata.streams[0].codec_name, 'png');
    assert.equal(fs.readFileSync(path.join(workspace, 'frame.png')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.throws(() => executeTool(packDir, workspace, 'video_generate', { output: 'input.mp4' }), /already exists/);
    assert.throws(() => executeTool(packDir, workspace, 'video_probe', { input: '../outside.mp4' }), /Path/);
    assert.throws(() => executeTool(packDir, workspace, 'video_transform', { input: 'https://example.com/file.mp4', output: 'url.mp4', operation: 'hflip' }));
    return { schema: 'abilities.capability-validation/v1', result: 'pass', imageId: pack.imageId, isolation,
      media: { generated: { sha256: generated.sha256, bytes: generated.bytes }, resized: { sha256: resized.sha256, width: 160, height: 90, duration: Number(resized.metadata.format.duration) }, thumbnail: { sha256: thumbnail.sha256, codec: 'png' } },
      denied: ['overwrite', 'workspace traversal', 'URL input'], durationMs: performance.now() - started,
      scope: 'Real container execution, generated video, transform, metadata and full decode. Not an agent benchmark.', releaseVerdict: 'NOT_EVALUATED' };
  } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(validateCapability(path.dirname(fileURLToPath(import.meta.url))), null, 2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
