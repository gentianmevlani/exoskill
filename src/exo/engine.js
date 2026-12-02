import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { operations } from '../abilities/orchestrate.js';

// Exo v3 engine (bench/exo-eval/v3/DESIGN.md §1, §4, §6). Runs frozen operations
// on workspace files the caller names, never on pasted text. Read-only, confined
// to the workspace root, each spec in a worker with a time limit. Every result
// carries a receipt: method, input hashes, agreement, evidence lines.
export const ENGINE_VERSION = 'exo-engine-1';
export const QUERY_ENGINE_VERSION = 'exo-kernel-m1.1';
export const QUERY_MAX_BYTES = 1024 * 1024;
const QUERY_MAX_OUTPUT = 64 * 1024;
const QUERY_MAX_TIMEOUT = 3000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// Resolve a requested path inside the workspace; symlinks may not escape it.
export function confine(root, file) {
  const base = fs.realpathSync(root);
  const target = fs.realpathSync(path.resolve(base, file));
  const relative = path.relative(base, target);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`path escapes the workspace: ${file}`);
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error(`not a file: ${file}`);
  if (stat.size > MAX_FILE_BYTES) throw new Error(`file too large: ${file}`);
  return target;
}

// Read the named files once: the exact dependency set of the run, with hashes.
export function readInputs(root, files) {
  if (!Array.isArray(files) || !files.length) throw new Error('name at least one file');
  const inputs = [...new Set(files)].sort().map((file) => {
    const text = fs.readFileSync(confine(root, file), 'utf8');
    return { path: file, sha256: sha256(text), text };
  });
  const source = inputs.map((i) => `=== FILE ${i.path}\n${i.text.replace(/\n$/, '')}`).join('\n');
  return { inputs: inputs.map(({ path: p, sha256: h }) => ({ path: p, sha256: h })), source, texts: inputs };
}

export function validSpec(spec) {
  return spec && typeof spec === 'object' && (spec.op === 'difference' || Object.hasOwn(operations, spec.op)) && Array.isArray(spec.args) && JSON.stringify(spec).length <= 4000;
}

export function runIsolated(spec, source, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      import(workerData.module).then(({ runOperation }) => parentPort.postMessage(runOperation(workerData.spec, workerData.source)))
        .catch((error) => parentPort.postMessage({ abstain: 'operation: ' + error.message }));
    `, { eval: true, workerData: { module: new URL('../abilities/orchestrate.js', import.meta.url).href, spec, source } });
    const timer = setTimeout(() => { worker.terminate(); resolve({ abstain: `timeout after ${timeoutMs} ms` }); }, timeoutMs);
    worker.once('message', (r) => { clearTimeout(timer); worker.terminate(); resolve(r); });
    worker.once('error', (e) => { clearTimeout(timer); resolve({ abstain: `operation: ${e.message}` }); });
  });
}

// Evidence: lines matched by the spec's patterns, with file:line, bounded.
function patternsOf(spec) {
  const out = [];
  const visit = (v) => {
    if (typeof v === 'string') { try { new RegExp(v); if (/[\\^$[\](){}|*+?.]/.test(v)) out.push(v); } catch {} }
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (!['expect', 'reject', 'files'].includes(k)) visit(x); });
  };
  visit(spec.args);
  return out;
}
export function evidenceFor(spec, texts, limit = 20) {
  const patterns = patternsOf(spec).map((p) => new RegExp(p.replace(/\{name\}/g, '[^\\s]+')));
  const fileFilter = spec.files ? new RegExp(spec.files) : null;
  const sample = [];
  let count = 0;
  for (const { path: file, text } of texts) {
    if (fileFilter && !fileFilter.test(file)) continue;
    text.split('\n').forEach((line, i) => {
      if (patterns.some((p) => p.test(line))) { count++; if (sample.length < limit) sample.push({ path: file, line: i + 1, text: line.slice(0, 300) }); }
    });
  }
  return { count, sample };
}

const norm = (v) => (Array.isArray(v) ? [...new Set(v)].sort() : v);
// Run a spec (and an optional check) on named files. Abstains instead of guessing.
export async function run({ root, files, spec, check, timeoutMs }) {
  const started = performance.now();
  if (!validSpec(spec) || (check && !validSpec(check))) return { abstain: 'invalid spec', receipt: { engine: ENGINE_VERSION } };
  const { inputs, source, texts } = readInputs(root, files);
  const [a, b] = await Promise.all([runIsolated(spec, source, timeoutMs), check ? runIsolated(check, source, timeoutMs) : null]);
  const receipt = { engine: ENGINE_VERSION, method: { spec, check: check ?? null }, inputs, evidence: evidenceFor(spec, texts), localMs: performance.now() - started };
  if (a.abstain) return { abstain: a.abstain, receipt };
  if (b?.abstain) return { abstain: `check: ${b.abstain}`, receipt };
  if (b && !isDeepStrictEqual(norm(a.value), norm(b.value))) return { abstain: 'primary and check disagree', receipt: { ...receipt, check: { agreed: false, values: [a.value, b.value] } } };
  return { value: norm(a.value), receipt: { ...receipt, check: b ? { agreed: true } : null } };
}

function queryInput(root, file) {
  const target = confine(root, file);
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(target, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > QUERY_MAX_BYTES) throw new Error('input exceeds file size or type limits');
    const data = Buffer.allocUnsafe(QUERY_MAX_BYTES + 1);
    let size = 0;
    while (size < data.length) {
      const read = fs.readSync(fd, data, size, data.length - size, null);
      if (read === 0) break;
      size += read;
    }
    const after = fs.fstatSync(fd);
    if (size > QUERY_MAX_BYTES) throw new Error('input exceeds file size limit');
    if (after.size !== size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new Error('input changed during read');
    return data.subarray(0, size);
  } finally {
    fs.closeSync(fd);
  }
}

function kernelQuery(query, text, timeout) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./query-worker.js', import.meta.url), {
      workerData: { query, text, maxOutput: QUERY_MAX_OUTPUT },
      execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 4 },
    });
    const finish = (result) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ error: 'kernel timeout' }), timeout);
    worker.once('message', finish);
    worker.once('error', () => finish({ error: 'kernel worker failed or exceeded its resource limit' }));
    worker.once('exit', () => finish({ error: 'kernel worker exited without a result' }));
  });
}

function oracleQuery(query, text, timeout) {
  return new Promise((resolve) => {
    const script = fileURLToPath(new URL('./oracle.py', import.meta.url));
    const worker = execFile('python3', ['-I', '-B', script], {
      timeout, maxBuffer: QUERY_MAX_OUTPUT, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (error) return resolve({ error: 'oracle unavailable or exceeded its resource limit' });
      try { return resolve(JSON.parse(stdout)); }
      catch { return resolve({ error: 'invalid oracle response' }); }
    });
    worker.stdin.on('error', () => {}); // the process callback reports early exit
    worker.stdin.end(JSON.stringify({ query, text }));
  });
}

// Milestone 1 entry point. The caller declares a query over one named file.
// Only matching values from two engines may leave this boundary.
export async function runQuery({ root, query, timeoutMs = QUERY_MAX_TIMEOUT } = {}) {
  const receipt = { engine: QUERY_ENGINE_VERSION, inputs: [], check: { status: 'not-run' }, executionMs: 0, verificationMs: 0 };
  const refuse = (reason) => ({ abstain: reason, receipt });
  const started = performance.now();
  let text;
  try {
    if (!query || typeof query.file !== 'string' || query.file.length === 0 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > QUERY_MAX_TIMEOUT) {
      return refuse('invalid query file or timeout');
    }
    const spec = JSON.stringify(query, (_, value) => {
      if (typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) {
        throw new Error('query number outside supported range');
      }
      return value;
    });
    if (Buffer.byteLength(spec) > 8192) return refuse('query exceeds size limit');
    query = JSON.parse(spec);
    const data = queryInput(root, query.file);
    receipt.inputs.push({ path: query.file, sha256: sha256(data) });
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    if (text.includes('\0')) return refuse('unsupported NUL character or non-UTF-8 encoding');
  } catch (error) {
    return refuse(`input refused: ${error.message}`);
  } finally {
    receipt.executionMs = performance.now() - started;
  }

  const kernelStarted = performance.now();
  let primary;
  try { primary = await kernelQuery(query, text, timeoutMs); }
  catch { return refuse('kernel worker unavailable'); }
  finally { receipt.executionMs += performance.now() - kernelStarted; }
  if (primary.error) return refuse(`kernel: ${primary.error}`);

  const oracleStarted = performance.now();
  let oracle;
  try { oracle = await oracleQuery(query, text, timeoutMs); }
  catch { return refuse('oracle unavailable'); }
  finally { receipt.verificationMs = performance.now() - oracleStarted; }
  if (!oracle || !Object.hasOwn(oracle, 'value')) {
    receipt.check.status = 'refused';
    return refuse(`oracle refused: ${String(oracle?.error ?? 'invalid response').slice(0, 200)}`);
  }
  // JSON does not distinguish signed zero or numeric spelling in its data model.
  const value = JSON.parse(JSON.stringify(primary.value));
  if (!isDeepStrictEqual(value, oracle.value)) {
    receipt.check.status = 'disagreed';
    return refuse('kernel and oracle disagree');
  }
  receipt.check.status = 'agreed';
  return { value, receipt: { ...receipt, evidence: primary.evidence } };
}
