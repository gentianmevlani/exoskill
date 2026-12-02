import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { isolatedArgs, sha256, workspacePath } from '../src/capability/common.js';
import { buildScript, inspectArchive, recipe, supportedRepository } from '../src/capability/compiler.js';
import { FILES, loadCapability } from '../src/capability/runtime.js';
import { TOOLS, toolCommand, validateCall } from '../src/capability/tools.js';
import { handleMessage } from '../src/capability/mcp.js';

function directory(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'capability-unit-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('repository selection accepts only the reviewed upstream and pins source/environment', () => {
  for (const url of ['https://github.com/FFmpeg/FFmpeg', 'https://github.com/FFmpeg/FFmpeg.git']) assert.equal(supportedRepository(url).id, 'ffmpeg-video');
  for (const url of ['https://github.com/attacker/FFmpeg', 'file:///repo', 'https://github.com/FFmpeg/FFmpeg?x=1', 'https://example.com/FFmpeg', 'https://github.com/FFmpeg/FFmpeg/../../other']) assert.throws(() => supportedRepository(url), /Unsupported repository/);
  assert.match(recipe().commit, /^[a-f0-9]{40}$/);
  assert.match(recipe().baseImage, /@sha256:[a-f0-9]{64}$/);
  assert.ok(recipe().buildDependencies.includes('zlib1g-dev'), 'PNG encoder dependency is explicit.');
  assert.ok(recipe().configure.includes('--fatal-warnings'));
  assert.ok(recipe().configure.includes('--enable-demuxer=mov,image2,image_png_pipe'));
});

test('typed tool boundary rejects injection, unknown arguments, overflow and irrelevant options', () => {
  const good = { input: 'input.mp4', output: 'small.mp4', operation: 'resize', width: 160, height: 90 };
  assert.equal(validateCall('video_transform', good).name, 'video_transform');
  for (const args of [
    { ...good, width: '160; touch /tmp/pwned' }, { ...good, width: NaN }, { ...good, height: 99999 },
    { ...good, width: 161 }, { ...good, factor: 2 }, { ...good, shell: 'rm -rf /' },
    { ...good, operation: 'scale=evil' }, { ...good, output: 'wrong.png' },
    JSON.parse('{"__proto__":{},"input":"input.mp4","output":"out.mp4","operation":"hflip"}'),
  ]) assert.throws(() => validateCall('video_transform', args));
  assert.throws(() => validateCall('shell', {}), /Unsupported tool/);
  assert.throws(() => validateCall('video_transform', { input: 'input.mp4', output: 'out.mp4', operation: 'trim' }), /Missing/);
});

test('command adapter offers ten bounded operations without shell interpolation', () => {
  const options = {
    resize: { width: 160, height: 90 }, trim: { start: 0.5, duration: 1 }, crop: { width: 160, height: 90, x: 0, y: 0 },
    speed: { factor: 2 }, fps: { fps: 6 }, grayscale: {}, hflip: {}, vflip: {}, rotate90: {}, thumbnail: {},
  };
  for (const [operation, args] of Object.entries(options)) {
    const result = toolCommand('video_transform', { input: 'input.mp4', output: operation === 'thumbnail' ? 'out.png' : 'out.mp4', operation, ...args });
    assert.equal(result.command, '/usr/local/bin/ffmpeg');
    assert.ok(result.args.includes('/input/source'));
    assert.ok(result.args.includes('-n'));
    assert.ok(result.args.includes(operation === 'thumbnail' ? '/output/result.png' : '/output/result.mp4'));
  }
  assert.ok(toolCommand('video_generate', { output: 'red.mp4', pattern: 'red' }).args.includes('color=c=red:s=320x180:r=12:d=2'));
});

test('container policy denies network, root writes, extra privilege and mutable image references', () => {
  const args = isolatedArgs({ image: 'sha256:' + 'a'.repeat(64), name: 'test', mounts: [{ source: '/tmp/one-input', target: '/input/source', readonly: true }] });
  for (const flag of ['--network=none', '--read-only', '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128', '--pull=never']) assert.ok(args.includes(flag));
  assert.ok(args.some((arg) => arg === 'type=bind,src=/tmp/one-input,dst=/input/source,readonly'));
  assert.ok(!args.includes('--privileged'));
  const build = isolatedArgs({ image: 'sha256:' + 'a'.repeat(64), name: 'build', build: true });
  assert.ok(build.includes('TMPDIR=/work'), 'Configure probes execute only in the bounded build tmpfs.');
  assert.ok(build.includes('/work:rw,exec,nosuid,size=2g,mode=1777'));
  assert.throws(() => isolatedArgs({ image: 'node:latest', name: 'test' }), /immutable/);
  assert.throws(() => isolatedArgs({ image: 'sha256:' + 'a'.repeat(64), name: 'test', mounts: [{ source: '/tmp/a,b', target: '/input/source' }] }), /mount/);
  assert.throws(() => isolatedArgs({ image: 'sha256:' + 'a'.repeat(64), name: 'test', mounts: [{ source: '/tmp/input', target: '/var/run/docker.sock' }] }), /mount/);
});

test('workspace paths reject URL inputs, traversal, symlinks and overwritten outputs', (t) => {
  const root = directory(t);
  fs.writeFileSync(path.join(root, 'input.mp4'), 'input');
  fs.mkdirSync(path.join(root, 'out'));
  assert.equal(workspacePath(root, 'input.mp4'), path.join(root, 'input.mp4'));
  assert.equal(workspacePath(root, 'out/result.mp4', { output: true }), path.join(root, 'out/result.mp4'));
  for (const file of ['../input.mp4', '/etc/passwd', 'https://example.com/x', '.harnesses/file', '.git/config', 'a/../../escape', 'bad\0name']) assert.throws(() => workspacePath(root, file));
  assert.throws(() => workspacePath(root, 'input.mp4', { output: true }), /already exists/);
  fs.symlinkSync(path.join(root, 'input.mp4'), path.join(root, 'link.mp4'));
  assert.throws(() => workspacePath(root, 'link.mp4'), /Symlink/);
  fs.symlinkSync(path.join(root, 'missing'), path.join(root, 'dangling.mp4'));
  assert.throws(() => workspacePath(root, 'dangling.mp4', { output: true }), /Symlink/);
});

function archive(t, entries) {
  const root = directory(t);
  const chunks = [];
  for (const [name, body] of entries) {
    const content = Buffer.from(body);
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(content.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write('0', 156);
    chunks.push(header, content, Buffer.alloc((512 - content.length % 512) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  const bytes = gzipSync(Buffer.concat(chunks));
  const file = path.join(root, 'source.tar.gz');
  fs.writeFileSync(file, bytes);
  return { file, hash: sha256(bytes) };
}

test('static archive inspection rejects changed bytes, missing interfaces and traversal before execution', (t) => {
  const entries = recipe().inspect.map((file) => ['source/' + file, file === 'INSTALL.md' ? 'configure then make' : '--disable-autodetect']);
  const source = archive(t, entries);
  const spec = { ...recipe(), archiveSha256: source.hash, archivePrefix: 'source/' };
  assert.equal(inspectArchive(source.file, spec).boundaries.sourceExecutedOnHost, false);
  assert.throws(() => inspectArchive(source.file), /pinned/);
  const missing = archive(t, entries.slice(1));
  assert.throws(() => inspectArchive(missing.file, { ...spec, archiveSha256: missing.hash }), /missing/);
  const unsafe = archive(t, [['../outside', 'bad'], ...entries]);
  assert.throws(() => inspectArchive(unsafe.file, { ...spec, archiveSha256: unsafe.hash }), /Unsafe/);
  const script = buildScript(recipe());
  assert.match(script, /make -j2 ffmpeg ffprobe/);
  assert.match(script, /--disable-network/);
  assert.match(script, /--enable-decoder=mpeg4,h264,png,wrapped_avframe/);
});

test('MCP advertises executable tools to any client and reports unavailable pack as an error', () => {
  const context = { packDir: '/nonexistent-pack', workspace: process.cwd() };
  const listed = handleMessage({ id: 1, method: 'tools/list' }, context);
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), TOOLS.map((tool) => tool.name));
  const bad = handleMessage({ id: 2, method: 'tools/call', params: { name: 'shell', arguments: {} } }, context);
  assert.equal(bad.result.isError, true);
  assert.equal(handleMessage({ method: 'notifications/initialized' }, context), null);
});

test('capability artifact inventory rejects added traversal paths and missing runtime evidence', (t) => {
  const root = directory(t);
  fs.writeFileSync(path.join(root, 'capability.json'), JSON.stringify({ schema: 'abilities.executable-capability/v1', id: 'ffmpeg-video', imageId: 'sha256:' + 'a'.repeat(64), files: { '../escape': 'a'.repeat(64) } }));
  assert.throws(() => loadCapability(root, { checkImage: false }), /inventory/);
  const files = Object.fromEntries(FILES.map((file) => [file, 'a'.repeat(64)]));
  fs.writeFileSync(path.join(root, 'capability.json'), JSON.stringify({ schema: 'abilities.executable-capability/v1', id: 'ffmpeg-video', imageId: 'sha256:' + 'a'.repeat(64), files }));
  assert.throws(() => loadCapability(root, { checkImage: false }));
});
