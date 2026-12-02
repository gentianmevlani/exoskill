// Analysis only supplies observations. Execution policy and acceptance live
// outside the analyzer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { docker, dockerPlatform, fileHash, imageInfo, readJson, regularFile, runIsolated, sha256 } from './common.js';
import { isNodeScript, NODE_BASE } from './proposal.js';

const dependency = 'rea-agents';
const entrypoint = `/opt/exo-skeleton/analysis/node_modules/${dependency}/scripts/rea.mjs`;
export const ANALYZER_PIN = { version: '6.7.0', integrity: 'sha512-yhIx2ioJYYT1C/tONfYeitC6LhnKmCh+ZwRUOgYuhSc733lGhkkt73zhug9WmLgxoMdKuqIYGCoBfD4fXkOhFw==' };
const producer = (operation) => ({ name: 'exo-skeleton', version: ANALYZER_PIN.version, operation });

export function validateEvidence(evidence, subjectSha256) {
  if (!['exo-skeleton.analysis-evidence/v1', 'exoskill.analysis-evidence/v1'].includes(evidence?.schema) || (evidence.sourceSha256 || evidence.subjectSha256) !== subjectSha256) throw new Error('Analysis evidence does not match the input artifact');
  if (evidence.sourceSha256 && (!/^[a-f0-9]{64}$/.test(evidence.subjectSha256) || evidence.derivation?.kind !== 'compiled-from' || evidence.derivation.sourceSha256 !== subjectSha256 || !/^sha256:[a-f0-9]{64}$/.test(evidence.derivation.imageId))) throw new Error('Missing derived-artifact provenance');
  const reportedDigest = evidence.raw?.subject?.digest?.sha256;
  if (reportedDigest && reportedDigest !== evidence.subjectSha256) throw new Error('Producer evidence names a different artifact');
  if (!['completed', 'partial', 'unavailable', 'failed'].includes(evidence.status) || !Number.isFinite(evidence.elapsedMs) || evidence.elapsedMs < 0) throw new Error('Invalid analysis status or timing');
  if (!['exo-skeleton', dependency].includes(evidence.producer?.name) || evidence.producer.version !== ANALYZER_PIN.version) throw new Error('Unreviewed analysis producer');
  return { producer: producer(evidence.producer.operation), sourceSha256: subjectSha256, subjectSha256: evidence.subjectSha256, derivation: evidence.derivation || null, status: evidence.status, elapsedMs: evidence.elapsedMs,
    evidenceId: evidence.raw?.evidence_id || null, rawSha256: sha256(JSON.stringify(evidence.raw ?? null)),
    epistemic: 'observed-output', authority: 'observation-only', unknowns: evidence.unknowns || [] };
}

export function collectJavaScriptEvidence({ application, source, files, image = prepareAnalysisImage() }) {
  const started = performance.now();
  const root = fs.realpathSync(application);
  const shebangAliases = Object.create(null);
  let analysisRoot = root;
  let tempView = null;
  try {
    // The JS analyzer inventories .js/.cjs/.mjs files. Present extensionless Node
    // shebang scripts (e.g. bin/cli) under a temporary .js alias so they are parsed
    // statically without altering the packaged application tree.
    const scripts = files
      ? Object.entries(files).filter(([name, file]) => !/\.(?:c|m)?js$/i.test(name) && isNodeScript(file.text)).map(([name]) => name)
      : [];
    if (scripts.length) {
      tempView = fs.mkdtempSync(path.join(path.dirname(root), '.analysis-view-'));
      fs.cpSync(root, tempView, { recursive: true });
      for (const rel of scripts) {
        const alias = `${rel}.__exo_shebang__.js`;
        const srcPath = path.join(tempView, rel);
        const dstPath = path.join(tempView, alias);
        if (fs.existsSync(srcPath) && !fs.existsSync(dstPath)) {
          fs.copyFileSync(srcPath, dstPath, fs.constants.COPYFILE_EXCL);
          shebangAliases[alias] = rel;
        }
      }
      analysisRoot = tempView;
    }
    const mounts = [{ source: analysisRoot, target: '/input', readonly: true }];
    const output = runIsolated({ image, mounts }, '/usr/local/bin/node', [
      entrypoint, 'analyze-javascript-application', '/input', '--json',
    ], 45000);
    if (Buffer.byteLength(output.stdout) > 4 * 1024 * 1024) throw new Error('Source analysis evidence exceeded 4 MiB limit');
    const raw = JSON.parse(output.stdout);
    if (raw.error) throw new Error(`Source analysis failed: ${String(raw.message || 'analysis incomplete').slice(0, 300)}`);
    return { producer: producer('analyze-javascript-application'),
      sourceSha256: source.archiveSha256, imageId: image, elapsedMs: performance.now() - started,
      ...(Object.keys(shebangAliases).length ? { shebangAliases } : {}), raw };
  } finally {
    if (tempView) fs.rmSync(tempView, { recursive: true, force: true });
  }
}

export function prepareAnalysisImage() {
  if (dockerPlatform() !== 'linux/arm64') throw new Error('Source and artifact analysis require local Linux arm64 Docker');
  const context = fileURLToPath(new URL('./analysis-runtime/', import.meta.url));
  const lockPath = path.join(context, 'package-lock.json');
  const pin = readJson(lockPath).packages?.[`node_modules/${dependency}`];
  if (pin?.version !== ANALYZER_PIN.version || pin.integrity !== ANALYZER_PIN.integrity) throw new Error('Analysis runtime lock does not match the reviewed pin');
  const dockerfile = `FROM ${NODE_BASE}
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/exo-skeleton/analysis
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
USER 65534:65534
`;
  const tag = `exo-skeleton-analysis:${sha256(dockerfile + fileHash(lockPath) + fileHash(path.join(context, 'package.json'))).slice(0, 16)}`;
  try { return imageInfo(tag).Id; } catch {
    docker(['build', '--tag', tag, '--file', '-', context], { input: dockerfile, timeout: 180000 });
    return imageInfo(tag).Id;
  }
}

function resolveRelativeModule(from, specifier, files) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`, `${base}/index.js`, `${base}/index.cjs`, `${base}/index.mjs`];
  return candidates.find((candidate) => Object.hasOwn(files, candidate)) || null;
}

export function integrationFindings(evidence, files) {
  const nodes = evidence.raw.normalized_result?.graph?.nodes || [];
  const aliases = evidence.shebangAliases || {};
  const findings = [];
  const seen = new Set();
  for (const node of nodes) {
    if (node.kind !== 'javascript-asset') continue;
    for (const observation of node.observations) {
      const from = Object.hasOwn(aliases, observation.label) ? aliases[observation.label] : observation.label;
      if (!Object.hasOwn(files, from) || files[from].sha256 !== node.identity.sha256) continue;
      const refs = observation.properties.static_analysis?.references || [];
      for (const ref of refs) {
        if (!['static-import', 'require'].includes(ref.kind) || typeof ref.specifier !== 'string' || !ref.specifier.startsWith('.')) continue;
        const to = resolveRelativeModule(from, ref.specifier, files);
        const line = ref.location?.start?.line;
        if (!to || !Number.isInteger(line)) continue;
        const details = { from, to, specifier: ref.specifier, line,
          evidenceId: evidence.raw.evidence_id, sourceSha256: files[from].sha256 };
        const id = sha256(JSON.stringify(details)).slice(0, 20);
        if (seen.has(id)) continue;
        seen.add(id);
        findings.push({ ...details, id });
      }
    }
  }
  return findings.slice(0, 150);
}

export function collectArtifactEvidence({ source, image, binary, binaryFile }) {
  regularFile(source, 64 * 1024 * 1024);
  const started = performance.now();
  if (binaryFile && (!/^[a-z][a-z0-9-]*$/.test(binary) || !/^sha256:[a-f0-9]{64}$/.test(image))) throw new Error('Invalid compiled artifact provenance');
  // The static analyzer dispatches by file bytes, so only fixed mount names
  // are used, regardless of what the repository calls its output.
  const target = '/input/source';
  const evidence = { schema: 'exo-skeleton.analysis-evidence/v1', producer: producer('inspect_artifact'),
    subjectSha256: fileHash(source), status: 'unavailable', elapsedMs: 0, unknowns: [], raw: null };
  try {
    if (binaryFile) {
      regularFile(binaryFile);
      evidence.sourceSha256 = evidence.subjectSha256;
      evidence.subjectSha256 = fileHash(binaryFile);
      evidence.derivation = { kind: 'compiled-from', sourceSha256: evidence.sourceSha256, imageId: image, binary };
    }
    const mounts = [{ source: fs.realpathSync(binaryFile || source), target, readonly: true }];
    const output = runIsolated({ image: prepareAnalysisImage(), mounts }, '/usr/local/bin/node', [entrypoint, 'inspect-artifact', target, '--json'], 45000);
    if (Buffer.byteLength(output.stdout) > 4 * 1024 * 1024) throw new Error('Artifact analysis evidence exceeded 4 MiB limit');
    evidence.raw = JSON.parse(output.stdout);
    evidence.status = evidence.raw.error ? 'partial' : 'completed';
    evidence.unknowns = Array.isArray(evidence.raw.limitations) ? evidence.raw.limitations : [];
  } catch (error) {
    evidence.status = 'unavailable';
    evidence.unknowns = [error.message.slice(0, 4000)];
  }
  evidence.elapsedMs = performance.now() - started;
  return evidence;
}
