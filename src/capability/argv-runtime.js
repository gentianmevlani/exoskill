// Declarative CLI adapter: templates become argv tokens, never host shell code.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { brotliDecompressSync } from 'node:zlib';
import { docker, dockerPlatform, fileHash, imageInfo, isolatedArgs, readJson, regularFile, workspacePath } from './common.js';

export const ARGV_FILES = ['source.tar.gz', 'recipe.json', 'discovery.json', 'environment.json', 'Builder.Dockerfile', 'build.sh', 'Runtime.Dockerfile', 'runtime-image.tar', 'package.json', 'common.js', 'argv-runtime.js', 'argv-server.js'];
const legacySchema = 'exoskill.argv-capability/v1';

export function loadArgvPack(packDir, checkImage = true) {
  packDir = fs.realpathSync(packDir);
  const manifest = readJson(path.join(packDir, 'capability.json'));
  if (!['exo-skeleton.argv-capability/v1', legacySchema].includes(manifest.schema) || !/^[a-z][a-z0-9-]*$/.test(manifest.id) || !/^sha256:[a-f0-9]{64}$/.test(manifest.imageId)) throw new Error('Invalid argv pack');
  if (Object.keys(manifest.files || {}).sort().join() !== [...ARGV_FILES].sort().join()) throw new Error('Invalid argv pack inventory');
  for (const file of ARGV_FILES) {
    regularFile(path.join(packDir, file), file === 'runtime-image.tar' ? 1024 * 1024 * 1024 : 64 * 1024 * 1024);
    if (fileHash(path.join(packDir, file)) !== manifest.files[file]) throw new Error(`Changed pack artifact: ${file}`);
  }
  if (manifest.analysis) {
    regularFile(path.join(packDir, 'analysis.json'), 4 * 1024 * 1024);
    if (fileHash(path.join(packDir, 'analysis.json')) !== manifest.analysis.artifactSha256) throw new Error('Changed analysis evidence');
  }
  const spec = readJson(path.join(packDir, 'recipe.json'));
  if (spec.id !== manifest.id || spec.adapter !== 'argv/v1') throw new Error('Adapter/recipe mismatch');
  if (checkImage && (dockerPlatform() !== manifest.platform || imageInfo(manifest.imageId).Id !== manifest.imageId)) throw new Error('Runtime platform/image mismatch');
  return { ...manifest, packDir, spec };
}

export function validateArgs(tool, given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error('Expected tool arguments object');
  const args = {};
  for (const name of Object.keys(given)) if (!Object.hasOwn(tool.inputSchema.properties, name)) throw new Error(`Unknown argument: ${name}`);
  for (const [key, rule] of Object.entries(tool.inputSchema.properties)) {
    const value = given[key] ?? rule.default;
    if (value === undefined) {
      if (tool.inputSchema.required.includes(key)) throw new Error(`Missing ${key}`);
      continue;
    }
    if (rule.type === 'integer' && (!Number.isInteger(value) || value < rule.minimum || value > rule.maximum)) throw new Error(`Invalid ${key}`);
    if (rule.type === 'string' && (typeof value !== 'string' || value.length > (rule.maxLength || 1024) || !value.length || /[\x00-\x1f]/.test(value))) throw new Error(`Invalid ${key}`);
    if (!['string', 'integer'].includes(rule.type)) throw new Error('Unsupported schema type');
    args[key] = value;
  }
  return args;
}

export function expandArgv(template, values) {
  return template.map((token) => token.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`Unbound argument: ${key}`);
    return String(values[key]);
  }));
}

export function checkSha256Output(data, input) {
  const matches = data.toString('utf8').match(/(?<![a-zA-Z0-9])[a-fA-F0-9]{64}(?![a-zA-Z0-9])/g) || [];
  const expected = crypto.createHash('sha256').update(input).digest('hex');
  if (matches.length !== 1 || matches[0].toLowerCase() !== expected) throw new Error('Independent SHA-256 check failed');
}

export function invokeArgv(packDir, workspace, name, given) {
  const pack = loadArgvPack(packDir);
  const tool = pack.spec.tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error('Unknown capability tool');
  const entrypoint = pack.spec.entrypoint;
  if (entrypoint) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(entrypoint) || entrypoint.split('/').some((part) => ['.', '..'].includes(part))) throw new Error('Invalid Node entrypoint');
  } else if (!pack.spec.binaries.some((binary) => binary.name === tool.binary)) throw new Error('Undeclared executable');
  const args = validateArgs(tool, given);
  const source = workspacePath(workspace, args.input);
  const destination = workspacePath(workspace, args.output, { output: true });
  regularFile(source, 8 * 1024 * 1024);
  const job = fs.mkdtempSync(path.join(path.dirname(pack.packDir), '.argv-job-'));
  const nameTag = `exo-skeleton-${crypto.randomUUID()}`;
  const started = performance.now();
  try {
    const input = path.join(job, 'input');
    fs.copyFileSync(source, input, fs.constants.COPYFILE_EXCL);
    const output = path.join(job, 'output');
    fs.mkdirSync(output, { mode: 0o777 });
    fs.chmodSync(output, 0o777);
    const command = entrypoint ? '/usr/local/bin/node' : `/usr/local/bin/${tool.binary}`;
    const run = isolatedArgs({ image: pack.imageId, name: nameTag, mounts: [{ source: input, target: '/input/source', readonly: true }, { source: output, target: '/output', readonly: false }] });
    run.splice(run.length - 1, 0, '--entrypoint', command);
    const application = pack.schema === legacySchema ? '/opt/exoskill/application' : '/opt/exo-skeleton/application';
    const prefix = entrypoint ? [`${application}/${entrypoint}`] : [];
    const result = docker([...run, ...prefix, ...expandArgv(tool.argv, { ...args, input: '/input/source', output: '/output/result' })], { timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    const artifact = path.join(output, 'result');
    if (tool.output === 'stdout') fs.writeFileSync(artifact, result.stdout, { flag: 'wx' });
    regularFile(artifact, 8 * 1024 * 1024);
    const data = fs.readFileSync(artifact);
    if (tool.check === 'sha256') checkSha256Output(data, fs.readFileSync(input));
    if (tool.check === 'json') JSON.parse(data.toString('utf8'));
    if (tool.check === 'brotli-roundtrip' && !brotliDecompressSync(data, { maxOutputLength: 8 * 1024 * 1024 }).equals(fs.readFileSync(input))) throw new Error('Lossless compression check failed');
    if (tool.check === 'json-lines') for (const line of data.toString('utf8').trim().split('\n')) JSON.parse(line);
    if (workspacePath(workspace, args.output, { output: true }) !== destination) throw new Error('Output path changed');
    fs.copyFileSync(artifact, destination, fs.constants.COPYFILE_EXCL);
    return { output: args.output, bytes: data.length, sha256: fileHash(destination), imageId: pack.imageId, durationMs: performance.now() - started, check: tool.check || 'bounded regular file', releaseVerdict: 'NOT_EVALUATED' };
  } finally {
    spawnSync('docker', ['rm', '-f', nameTag], { encoding: 'utf8', timeout: 10000 });
    fs.rmSync(job, { recursive: true, force: true });
  }
}

export function validateArgvPack(packDir) {
  const pack = loadArgvPack(packDir);
  const workspace = fs.mkdtempSync(path.join(path.dirname(pack.packDir), '.argv-test-'));
  try {
    if (['json5-to-json', 'hjson-to-json'].includes(pack.spec.candidateValidation)) {
      const tool = pack.spec.tools[0].name;
      const fixtures = pack.spec.candidateValidation === 'hjson-to-json' ? [
        ['# profile\n{\n  title: Ship notes\n  count: 42\n}', { title: 'Ship notes', count: 42 }],
        ['{\n  nested: { enabled: true, items: [1, null, 3] }\n}', { nested: { enabled: true, items: [1, null, 3] } }],
        ['// settings\n{\n  雪: "line\\nend"\n  ratio: -12.5\n}', { 雪: 'line\nend', ratio: -12.5 }],
      ] : [
        ["// document\n{ unquoted: 'ok', count: 0x2a, }", { unquoted: 'ok', count: 42 }],
        ["[+2, .5, /* ignored */ { inner: ['雪', true, null,], },]", [2, 0.5, { inner: ['雪', true, null] }]],
        ["{'escaped key': 'line\\nend', negative: -12.5,}", { 'escaped key': 'line\nend', negative: -12.5 }],
      ];
      const calls = fixtures.map(([input, expected], i) => {
        const args = { input: `input-${i}`, output: `output-${i}` };
        fs.writeFileSync(path.join(workspace, args.input), input);
        const result = invokeArgv(packDir, workspace, tool, args);
        const actual = JSON.parse(fs.readFileSync(path.join(workspace, args.output), 'utf8'));
        if (!isDeepStrictEqual(actual, expected)) throw new Error(`Independent JSON value check failed on fixture ${i + 1}`);
        return result;
      });
      fs.writeFileSync(path.join(workspace, 'invalid'), '{broken: [');
      let rejected = false, overwriteDenied = false;
      try { invokeArgv(packDir, workspace, tool, { input: 'invalid', output: 'invalid-output' }); }
      catch { rejected = !fs.existsSync(path.join(workspace, 'invalid-output')); }
      if (!rejected) throw new Error('Invalid input produced an output artifact');
      try { invokeArgv(packDir, workspace, tool, { input: 'input-0', output: 'output-0' }); }
      catch (e) { overwriteDenied = /already exists/.test(e.message); }
      if (!overwriteDenied) throw new Error('Overwrite was not denied');
      return { result: 'pass', id: pack.id, oracle: 'Host-owned expected JSON values', calls, invalidInputRejected: true, overwriteDenied, releaseVerdict: 'NOT_EVALUATED' };
    }
    if (pack.spec.candidateValidation === 'sha256') {
      const tool = pack.spec.tools[0];
      const fixtures = [Buffer.from('Independent digest acceptance\n'), Buffer.from('UTF-8: λ雪\0end\n'), crypto.randomBytes(131071)];
      const calls = fixtures.map((fixture, i) => {
        fs.writeFileSync(path.join(workspace, `input-${i}`), fixture);
        const call = invokeArgv(packDir, workspace, tool.name, { input: `input-${i}`, output: `digest-${i}` });
        checkSha256Output(fs.readFileSync(path.join(workspace, `digest-${i}`)), fixture);
        return call;
      });
      let denied = false;
      try { invokeArgv(packDir, workspace, tool.name, { input: 'input-0', output: 'digest-0' }); } catch (e) { denied = /already exists/.test(e.message); }
      if (!denied) throw new Error('Overwrite was not denied');
      return { result: 'pass', id: pack.id, oracle: 'node:crypto SHA-256; host-owned fixtures', calls, overwriteDenied: true, releaseVerdict: 'NOT_EVALUATED' };
    }
    fs.writeFileSync(path.join(workspace, 'input'), pack.spec.selftest.input);
    const calls = [];
    for (const call of pack.spec.selftest.calls) calls.push(invokeArgv(packDir, workspace, call.tool, call.args));
    const result = fs.readFileSync(path.join(workspace, pack.spec.selftest.result), 'utf8');
    if (result !== pack.spec.selftest.expected) throw new Error('Independent expected-byte check failed');
    let denied = false;
    const first = pack.spec.selftest.calls[0];
    try { invokeArgv(packDir, workspace, first.tool, first.args); } catch (e) { denied = /already exists/.test(e.message); }
    if (!denied) throw new Error('Overwrite was not denied');
    return { result: 'pass', id: pack.id, calls, expectedBytes: Buffer.byteLength(result), overwriteDenied: true, releaseVerdict: 'NOT_EVALUATED' };
  } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
}
