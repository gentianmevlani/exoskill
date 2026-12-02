import fs from 'node:fs';
import path from 'node:path';

const accepted = new WeakSet();
export const NODE_BASE = 'node@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d';
const fail = (message) => { throw new Error(message); };
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !allowed.includes(key))) fail('Unknown proposal field or invalid object');
}
const text = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
const name = (value) => text(value, 64) && /^[a-z][a-z0-9_-]*$/.test(value);

/** Data-only proposal. Source identity and execution policy come from the caller. */
export function validateProposal(draft, source, files) {
  keys(draft, ['id', 'binaries', 'steps', 'tool', 'evidence', 'unknowns']);
  if (!name(draft.id) || draft.id.includes('_')) fail('Invalid pack id');
  if (!Array.isArray(draft.binaries) || draft.binaries.length < 1 || draft.binaries.length > 3) fail('Declare 1–3 binaries');
  for (const bin of draft.binaries) {
    keys(bin, ['name', 'source']);
    if (!name(bin.name) || !text(bin.source, 200) || !/^[a-zA-Z0-9_./-]+$/.test(bin.source) || bin.source.startsWith('/') || bin.source.split('/').includes('..')) fail('Unsafe binary location');
  }
  if (new Set(draft.binaries.map((b) => b.name)).size !== draft.binaries.length) fail('Duplicate binary');
  if (!Array.isArray(draft.steps) || !draft.steps.length || draft.steps.length > 8) fail('Declare 1–8 build steps');
  for (const step of draft.steps) if (!Array.isArray(step) || !['cmake', 'autoreconf', './configure', 'make'].includes(step[0]) || step.length > 24 || !step.every((arg) => text(arg, 512))) fail('Unsupported build step');
  const tool = draft.tool;
  keys(tool, ['name', 'description', 'binary', 'argv']);
  if (!name(tool.name) || !text(tool.description) || !draft.binaries.some((b) => b.name === tool.binary)) fail('Invalid tool identity');
  if (!Array.isArray(tool.argv) || !tool.argv.length || tool.argv.length > 24 || !tool.argv.every((arg) => text(arg, 512)) || !tool.argv.some((arg) => arg.includes('{input}'))) fail('Invalid tool argv; include {input}');
  for (const arg of tool.argv) if (/[{}]/.test(arg.replaceAll('{input}', ''))) fail('Only {input} template is supported');
  if (!Array.isArray(draft.evidence) || draft.evidence.length > 32) fail('Source citations required');
  const required = [...draft.steps.map((_, i) => `steps.${i}`), 'tool'];
  const inspected = new Set();
  for (const item of draft.evidence) {
    keys(item, ['for', 'path', 'lineStart', 'lineEnd', 'quote']);
    const file = Object.hasOwn(files, item.path) && files[item.path];
    if (!required.includes(item.for) || !file || !Number.isInteger(item.lineStart) || !Number.isInteger(item.lineEnd) || item.lineStart < 1 || item.lineEnd < item.lineStart || item.lineEnd - item.lineStart > 80 || typeof item.quote !== 'string' || item.quote.length < 4 || item.quote.length > 4000) fail('Invalid source citation');
    const lines = file.text.split('\n');
    if (item.lineEnd > lines.length || !lines.slice(item.lineStart - 1, item.lineEnd).join('\n').includes(item.quote)) fail('Citation does not match pinned source');
    inspected.add(item.path);
  }
  if (required.some((target) => !draft.evidence.some((item) => item.for === target))) fail('Cite each build step and tool');
  if (!Array.isArray(draft.unknowns) || draft.unknowns.length > 16 || !draft.unknowns.every((v) => text(v))) fail('Unknowns must be bounded strings');
  // Clone before freezing: caller cannot mutate an approved proposal afterward.
  const spec = JSON.parse(JSON.stringify({ ...source, id: draft.id, adapter: 'argv/v1', platform: 'linux/arm64', baseImage: NODE_BASE,
    buildInterface: 'Agent-proposed native CLI; fixed offline builder', buildDependencies: ['fixed native builder profile'],
    inspect: [...inspected], binaries: draft.binaries, steps: draft.steps,
    tools: [{ ...tool, output: 'stdout', check: 'sha256', inputSchema: { type: 'object', additionalProperties: false, required: ['input', 'output'], properties: { input: { type: 'string' }, output: { type: 'string' } } } }],
    candidateValidation: 'sha256', provenance: { status: 'unreviewed-candidate', evidence: draft.evidence.map((e) => ({ ...e, sourceSha256: files[e.path].sha256 })), unknowns: draft.unknowns } }));
  const freeze = (obj) => { Object.values(obj).forEach((v) => { if (v && typeof v === 'object') freeze(v); }); return Object.freeze(obj); };
  freeze(spec); accepted.add(spec); return spec;
}

export const isValidatedProposal = (spec) => accepted.has(spec);


const sourcePath = (name) => typeof name === 'string' && name.split('/').every((part) =>
  /^[\w.-]+$/.test(part) && !['.', '..', '.git', 'node_modules'].includes(part));

export function stageJavaScriptSource(files, directory) {
  const manifest = JSON.parse(files['package.json']?.text || '{}');
  if (!files['package.json'] || ['dependencies', 'optionalDependencies', 'peerDependencies'].some((key) => Object.keys(manifest[key] || {}).length)) {
    throw new Error('This profile requires a JavaScript package with zero declared runtime dependencies');
  }
  const entries = Object.entries(files).filter(([name]) => sourcePath(name));
  if (entries.length > 1500 || entries.reduce((size, [, file]) => size + Buffer.byteLength(file.text), 0) > 8 * 1024 * 1024) {
    throw new Error('Source exceeds JavaScript staging limits');
  }
  fs.mkdirSync(directory);
  for (const [name, { text }] of entries) {
    const destination = path.join(directory, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, text, { flag: 'wx' });
  }
}

export function validateJavaScriptProposal(draft, source, files, findings, profile = 'json5-to-json') {
  keys(draft, ['id', 'entrypoint', 'argv', 'evidence', 'unknowns', 'sourceFinding']);
  const { entrypoint, argv, sourceFinding, id, evidence, unknowns } = draft;
  if (!sourcePath(entrypoint) || !Object.hasOwn(files, entrypoint) ||
      (!/\.(?:c|m)?js$/.test(entrypoint) && !isNodeScript(files[entrypoint].text))) fail('Invalid Node entrypoint');
  const finding = findings?.find((item) => item.id === sourceFinding && item.from === entrypoint);
  if (findings && !finding) fail('Cite a source import finding from the selected CLI entrypoint');
  if (!findings && sourceFinding !== undefined) fail('Source analysis findings unavailable in this run');
  if (!evidence?.some?.((item) => item.path === entrypoint && item.for === 'tool')) fail('Cite source for CLI arguments from the selected entrypoint');
  // Reuse syntax and citation validation. Node proposals never run these dummy build fields.
  const validated = validateProposal({
    id, binaries: [{ name: 'node', source: 'unused' }], steps: [['make']],
    tool: { name: profile === 'hjson-to-json' ? 'convert_hjson' : 'convert_json5',
      description: profile === 'hjson-to-json' ? 'Convert one local Hjson file to strict JSON.' : 'Convert one local JSON5 file to strict JSON.',
      binary: 'node', argv },
    evidence: [{ ...evidence[0], for: 'steps.0' }, ...evidence], unknowns,
  }, source, files);
  const { binaries, steps, ...spec } = validated;
  const result = Object.freeze({ ...spec, entrypoint, candidateValidation: profile,
    buildInterface: 'Node CLI, source staging only', buildDependencies: [],
    tools: Object.freeze([Object.freeze({ ...spec.tools[0], check: 'json' })]),
    provenance: Object.freeze({ ...spec.provenance, evidence: Object.freeze(spec.provenance.evidence.slice(1)), sourceFinding: finding && Object.freeze({ ...finding }) }) });
  accepted.add(result);
  return result;
}

export function isNodeScript(source) {
  return /^#!\s*(?:\/usr\/bin\/env\s+node|\/(?:\S+\/)*node)(?:\s|$)/.test(source.split('\n', 1)[0]);
}
