import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const fileHash = (file) => sha256(fs.readFileSync(file));
export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const writeJson = (file, doc) => fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' });
export const quote = (s) => "'" + s.replace(/'/g, "'\\''") + "'";

export function execute(command, args, { timeout = 60000, ...options } = {}) {
  const started = performance.now();
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout, ...options });
  if (result.error || result.status !== 0) {
    const error = new Error(`${path.basename(command)} failed: ${result.error?.message || (String(result.stderr || '') + String(result.stdout || '')).slice(-3000) || `exit ${result.status}`}`);
    error.exitCode = result.status;
    error.diagnostics = (String(result.stderr || '') + String(result.stdout || '')).slice(-16000);
    throw error;
  }
  return { stdout: result.stdout, stderr: result.stderr, durationMs: performance.now() - started };
}

export function docker(args, options) { return execute('docker', args, options); }

export function dockerPlatform() {
  if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith('unix://')) throw new Error('Remote Docker endpoints are unsupported');
  const endpoint = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).stdout.trim();
  if (!endpoint.startsWith('unix://')) throw new Error('Only a local Unix-socket Docker context is supported');
  const info = JSON.parse(docker(['info', '--format', '{"os":"{{.OSType}}","arch":"{{.Architecture}}"}']).stdout);
  const arch = { aarch64: 'arm64', arm64: 'arm64', x86_64: 'amd64', amd64: 'amd64' }[info.arch];
  return `${info.os}/${arch || info.arch}`;
}

export function imageInfo(image) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image) && !/^[a-z0-9-]+:[a-f0-9]{16}$/.test(image)) throw new Error('Invalid image reference');
  return JSON.parse(docker(['image', 'inspect', image]).stdout)[0];
}

export function isolatedArgs({ image, name, mounts = [], build = false }) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('An immutable image ID is required');
  const args = ['run', '--rm', '--pull=never', '--name', name, '--network=none', '--read-only', '--user=65534:65534',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128', '--cpus=2',
    `--memory=${build ? '2g' : '768m'}`, '--memory-swap', build ? '2g' : '768m',
    '--ulimit', 'nofile=128:128', '--ulimit', 'fsize=134217728:134217728',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m,mode=1777',
    '--tmpfs', `/work:rw,${build ? 'exec' : 'noexec'},nosuid,size=${build ? '2g' : '16m'},mode=1777`,
    '--env', 'HOME=/tmp', '--env', build ? 'TMPDIR=/work' : 'TMPDIR=/tmp', '--workdir=/work'];
  for (const { source, target, readonly } of mounts) {
    if (source.includes(',') || !path.isAbsolute(source) || !/^\/(source|result|input|output)(\/[-a-z0-9.]+)?$/.test(target)) throw new Error('Invalid container mount');
    args.push('--mount', `type=bind,src=${source},dst=${target}${readonly ? ',readonly' : ''}`);
  }
  return [...args, image];
}

export function runIsolated(options, command, args, timeout = 60000) {
  if (!['/usr/local/bin/ffmpeg', '/usr/local/bin/ffprobe', '/usr/local/bin/node', '/bin/sh'].includes(command)) throw new Error('Unsupported container executable');
  const name = `abilities-video-${crypto.randomUUID()}`;
  const flags = isolatedArgs({ ...options, name });
  flags.splice(flags.length - 1, 0, '--entrypoint', command);
  try { return docker([...flags, ...args], { timeout }); }
  finally {
    // A timed-out Docker client can leave its container alive. Remove only the
    // unique container this invocation named; never prune unrelated workloads.
    spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8', timeout: 10000 });
  }
}

export function regularFile(file, maxBytes = 134217728) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes || stat.size === 0) throw new Error(`Expected a bounded, nonempty regular file: ${path.basename(file)}`);
  return stat;
}

export function workspacePath(workspace, relative, { output = false } = {}) {
  workspace = fs.realpathSync(workspace);
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || /[\x00-\x1f]/.test(relative)) throw new Error('Expected a relative workspace path');
  const segments = relative.split(/[\\/]/);
  if (segments.some((part) => !part || part === '.' || part === '..' || ['.git', '.harnesses', 'node_modules'].includes(part))) throw new Error('Path is outside the allowed workspace file area');
  const file = path.resolve(workspace, ...segments);
  let current = workspace;
  for (const segment of segments) {
    current = path.join(current, segment);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlink paths are unsupported'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  const parent = fs.realpathSync(path.dirname(file));
  if (parent !== workspace && !parent.startsWith(workspace + path.sep)) throw new Error('Path escapes workspace');
  if (output) {
    try { fs.lstatSync(file); throw new Error('Output already exists; overwriting is not permitted'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  } else regularFile(file);
  return file;
}
