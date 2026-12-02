import fs from 'node:fs';
import path from 'node:path';
import { docker, dockerPlatform, fileHash, imageInfo, readJson, regularFile, runIsolated, workspacePath } from './common.js';
import { toolCommand, validateCall } from './tools.js';

const FILES = ['source.tar.gz', 'recipe.json', 'discovery.json', 'environment.json', 'Builder.Dockerfile', 'build.sh', 'Runtime.Dockerfile', 'runtime-image.tar', 'package.json', 'common.js', 'tools.js', 'runtime.js', 'mcp.js', 'selftest.js', 'SKILL.md'];
export function loadCapability(packDir, { checkImage = true } = {}) {
  packDir = fs.realpathSync(packDir);
  const manifest = readJson(path.join(packDir, 'capability.json'));
  if (manifest.schema !== 'abilities.executable-capability/v1' || manifest.id !== 'ffmpeg-video' || !/^sha256:[a-f0-9]{64}$/.test(manifest.imageId)) throw new Error('Invalid capability manifest');
  if (!manifest.files || Object.keys(manifest.files).sort().join() !== [...FILES].sort().join()) throw new Error('Incomplete capability file inventory');
  for (const [file, expected] of Object.entries(manifest.files)) {
    const full = path.join(packDir, file);
    regularFile(full, file === 'runtime-image.tar' ? 1024 * 1024 * 1024 : 256 * 1024 * 1024);
    if (!/^[a-f0-9]{64}$/.test(expected) || fileHash(full) !== expected) throw new Error(`Capability artifact changed: ${file}`);
  }
  if (checkImage) {
    if (dockerPlatform() !== manifest.platform) throw new Error(`Unsupported Docker platform; pack requires ${manifest.platform}`);
    const info = imageInfo(manifest.imageId);
    if (`${info.Os}/${info.Architecture}` !== manifest.platform || info.Id !== manifest.imageId) throw new Error('Runtime image identity mismatch');
  }
  return { ...manifest, packDir };
}

export function restoreEnvironment(packDir) {
  const manifest = loadCapability(packDir, { checkImage: false });
  if (dockerPlatform() !== manifest.platform) throw new Error(`Pack requires Docker platform ${manifest.platform}`);
  try { imageInfo(manifest.imageId); }
  catch { docker(['load', '--input', path.join(packDir, 'runtime-image.tar')], { timeout: 120000 }); }
  loadCapability(packDir);
  return manifest;
}

export function probeInJob(image, source) {
  return JSON.parse(runIsolated({ image, mounts: [{ source, target: '/input/source', readonly: true }] }, '/usr/local/bin/ffprobe',
    ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames,duration:format=duration,size', '-of', 'json', '/input/source']).stdout);
}

function validateMedia(metadata, { input = false } = {}) {
  const video = metadata.streams?.find((s) => s.codec_type === 'video');
  const duration = Number(metadata.format?.duration || video?.duration);
  if (!video || !Number.isInteger(video.width) || !Number.isInteger(video.height) || video.width < 1 || video.height < 1 || video.width > 1920 || video.height > 1920) throw new Error('Unsupported video dimensions');
  if (input && (!Number.isFinite(duration) || duration > 60 || duration <= 0 || !['mpeg4', 'h264', 'png'].includes(video.codec_name))) throw new Error('Input exceeds supported duration or codec');
  return video;
}

export function executeTool(packDir, workspace, name, args) {
  const started = performance.now();
  validateCall(name, args);
  workspace = fs.realpathSync(workspace);
  const input = args.input ? workspacePath(workspace, args.input) : null;
  const output = args.output ? workspacePath(workspace, args.output, { output: true }) : null;
  const pack = loadCapability(packDir);
  const job = fs.mkdtempSync(path.join(path.dirname(pack.packDir), '.video-job-'));
  try {
    const mounts = [];
    if (input) {
      const staged = path.join(job, 'input');
      // Copy one authorized input, never mount the workspace or credentials.
      fs.copyFileSync(input, staged, fs.constants.COPYFILE_EXCL);
      regularFile(staged);
      const metadata = probeInJob(pack.imageId, staged);
      const video = validateMedia(metadata, { input: name !== 'video_probe' });
      if (name === 'video_probe') return { tool: name, metadata, imageId: pack.imageId, durationMs: performance.now() - started };
      if (args.operation === 'crop' && (args.x + args.width > video.width || args.y + args.height > video.height)) throw new Error('Crop exceeds input bounds');
      if (args.operation === 'trim' && args.start + args.duration > Number(metadata.format.duration) + 0.01) throw new Error('Trim exceeds input duration');
      mounts.push({ source: staged, target: '/input/source', readonly: true });
    }
    const outDir = path.join(job, 'output');
    fs.mkdirSync(outDir, { mode: 0o777 });
    fs.chmodSync(outDir, 0o777); // non-root container may write only this scratch directory
    mounts.push({ source: outDir, target: '/output', readonly: false });
    const command = toolCommand(name, args);
    const run = runIsolated({ image: pack.imageId, mounts }, command.command, command.args);
    const artifact = path.join(outDir, args.operation === 'thumbnail' ? 'result.png' : 'result.mp4');
    const stat = regularFile(artifact);
    const metadata = probeInJob(pack.imageId, artifact);
    const video = validateMedia(metadata);
    const expected = name === 'video_generate' ? [args.width || 320, args.height || 180] : ['resize', 'crop'].includes(args.operation) ? [args.width, args.height] : null;
    if (expected && (video.width !== expected[0] || video.height !== expected[1])) throw new Error('Generated media dimensions do not match request');
    // Decode the full artifact before publishing; metadata alone is insufficient.
    runIsolated({ image: pack.imageId, mounts: [{ source: artifact, target: '/input/source', readonly: true }] }, '/usr/local/bin/ffmpeg',
      ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-threads', '1', '-i', '/input/source', '-an', '-c:v', 'rawvideo', '-threads', '1', '-f', 'null', '-']);
    // Revalidate the output path after the external job. Never overwrite an existing file.
    if (workspacePath(workspace, args.output, { output: true }) !== output) throw new Error('Output path changed');
    fs.copyFileSync(artifact, output, fs.constants.COPYFILE_EXCL);
    return { tool: name, output: args.output, sha256: fileHash(output), bytes: stat.size, metadata,
      imageId: pack.imageId, toolDurationMs: run.durationMs, durationMs: performance.now() - started,
      verified: ['bounded regular output', 'metadata', 'full media decode'],
      releaseVerdict: 'NOT_EVALUATED' };
  } finally { fs.rmSync(job, { recursive: true, force: true }); }
}

export function hostConfiguration(packDir, workspace) {
  packDir = fs.realpathSync(packDir);
  workspace = fs.realpathSync(workspace);
  const args = [path.join(packDir, 'mcp.js'), '--workspace', workspace];
  return {
    claude: { mcpServers: { 'ffmpeg-video': { command: process.execPath, args } } },
    codex: `[mcp_servers.ffmpeg-video]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\n`,
    compatibility: { executableTools: { claude: 'MCP configuration generated; activation not established', codex: 'MCP configuration generated; activation not established' }, completionHooks: 'Not provided by this video capability', isolation: 'Docker local Linux runtime; required, no host-execution fallback' },
  };
}

export function installCapability(source, workspace) {
  workspace = fs.realpathSync(workspace);
  loadCapability(source, { checkImage: false });
  const dir = path.join(workspace, '.harnesses');
  try { if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Harness directory cannot be a symlink'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'ffmpeg-video');
  if (fs.existsSync(target)) throw new Error('Capability already exists; refusing to overwrite');
  // The compiler-generated host adapter is trusted code, not a payload an
  // imported manifest can replace by changing its own hashes.
  for (const file of ['common.js', 'tools.js', 'runtime.js', 'mcp.js', 'selftest.js']) {
    if (fileHash(path.join(source, file)) !== fileHash(new URL(file, import.meta.url))) throw new Error(`Unrecognized host adapter: ${file}`);
  }
  fs.mkdirSync(target); // exclusive creation; an existing directory is never merged
  for (const file of [...FILES, 'capability.json']) fs.copyFileSync(path.join(source, file), path.join(target, file), fs.constants.COPYFILE_EXCL);
  if (fs.existsSync(path.join(source, 'validation.json'))) {
    regularFile(path.join(source, 'validation.json'), 1024 * 1024);
    fs.copyFileSync(path.join(source, 'validation.json'), path.join(target, 'validation.json'), fs.constants.COPYFILE_EXCL);
  }
  restoreEnvironment(target);
  const config = hostConfiguration(target, workspace);
  // Host configuration is emitted, never merged into owner settings.
  fs.writeFileSync(path.join(target, 'claude.mcp.json'), JSON.stringify(config.claude, null, 2) + '\n');
  fs.writeFileSync(path.join(target, 'codex.mcp.toml'), config.codex);
  return { packDir: target, configuration: config };
}

export { FILES };
