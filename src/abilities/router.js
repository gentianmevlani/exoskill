import { Worker } from 'node:worker_threads';
import { isDeepStrictEqual } from 'node:util';
import { extractEvidence, operations } from './orchestrate.js';

// Router: plans deterministic answers for questions it has never seen, using
// only the frozen operation library. It sees a structural sample of each input,
// never the whole input. For each question it returns "model" or two different
// operation specs (primary and check). Exo answers only when both specs run
// cleanly, return the declared type and agree; anything else escalates.

const LIBRARY = `Operations. Every spec is {"op", "args", optional "files", "within", "transform", "expect", "reject", "allowEmpty"}.
Patterns are JavaScript regular expressions (no flags), applied to each line separately. Group 1 is the captured value unless stated.
- count [pattern]: number of lines matching
- matches [pattern]: number of matches on all lines
- distinct [pattern]: number of distinct group-1 values
- list [pattern]: sorted distinct group-1 values
- sum [pattern]: sum of numeric group 1
- first [pattern]: group 1 of the first match
- mode [pattern]: most frequent group-1 value (must be unique)
- argmax [pattern with named groups label and value]: label of the line with the largest value (must be unique)
Record operations take a record spec {"start": regex with named group name (and optional version), "end"?: regex ending a record, "fields"?: {key: regex with group value}, "lists"?: {key: {"pattern", "start"?, "end"?}}}. A record is a start line plus following lines up to the next start or end.
- records [rec]: number of records
- duplicates [rec]: number of names recorded with more than one distinct version
- largest [rec, measure]: name of the record with the most body lines matching measure (unique)
- field [rec, name, key]: the field value of the record with that name (unique)
- satisfies [rec, name, range]: whether the record's version field is within a range of <, <=, >, >=, = comparators (space = and, || = or)
- reach [rec, root, target]: the single entry of root's list "deps" from which target is reachable through deps lists
- where [rec, pattern, ...]: sorted names of records where every pattern matches a record line; {name} stands for the record name
- difference: args [A, B], each {"pattern", "files"?, "within"?, "transform"?}: number of group-1 values captured by A and not by B
Scoping: "files" keeps lines of files whose path matches; "within" {"start","end"} keeps lines after the first start match up to the next end match; "transform":"js-code" blanks JavaScript/TypeScript comments and string or template text first.
Abstention: "expect" lists patterns that must each match some line (input-format fingerprint); "reject" lists patterns that must not match; a 0, empty or "none" result abstains unless "allowEmpty" is true.
Bundled inputs start each file with a line "=== FILE <path>".`;

export function routerSample(source, questions, { head = 30, perQuestion = 20 } = {}) {
  const files = [], heads = [];
  let current = null;
  for (const line of source.split('\n')) {
    const marker = line.match(/^=== FILE (.+)$/);
    if (marker) { current = { path: marker[1], lines: 0, head: [] }; files.push(current); continue; }
    if (!current) { current = { path: 'input', lines: 0, head: [] }; files.push(current); }
    current.lines++;
    if (current.head.length < head) current.head.push(line);
  }
  for (const f of files) heads.push(`--- ${f.path} (first ${f.head.length} of ${f.lines} lines)\n${f.head.join('\n')}`);
  const keyed = questions.map((q) => {
    const x = extractEvidence(source, q.ask, { window: 0, budget: perQuestion * 30 });
    return `--- lines matching question ${q.key} (file:line| text)\n${x.text.split('\n').slice(0, perQuestion).join('\n')}`;
  });
  return `Files: ${files.map((f) => `${f.path} (${f.lines} lines)`).join(', ')}\n${heads.join('\n')}\n${keyed.join('\n')}`;
}

const typeLabel = (type) => (type?.enum ? `one of ${type.enum.join(' | ')}` : type);
export function routerPrompt(items) {
  return `You route questions to Exo, a deterministic executor. For each question, either answer "model" or give two operation specs that each compute the exact answer from the full input.
Answer "model" when the question needs judgment or interpretation, when the answer may not be determined by the input, when it may be ambiguous, or when you are not sure a pattern captures exactly what is asked. Wrong deterministic answers are far worse than "model".
When you plan, "primary" and "check" must differ in method (different operation or different pattern), and both must return the question's type. Exo answers only if both agree. Only the sample below is visible to you; the operations run on the whole input.

${LIBRARY}

Return only a raw JSON object: {"<task id>": {"<question key>": "model" | {"primary": spec, "check": spec}}}.

${items.map((item) => `## Task ${item.id}: ${item.about}\nQuestions:\n${item.questions.map((q) => `- ${q.key} (${typeLabel(q.type)}): ${q.ask}`).join('\n')}\n<sample task="${item.id}">\n${item.sample}\n</sample>`).join('\n\n')}`;
}

export function parseRouterReply(text) {
  const raw = String(text ?? '');
  for (const candidate of [raw.replace(/^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/, '$1'), raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)]) {
    try { const value = JSON.parse(candidate); if (value && typeof value === 'object') return value; } catch {}
  }
  return {};
}

// Run one spec in a worker so a pathological pattern cannot hang the host.
function runIsolated(spec, source, timeoutMs) {
  return new Promise((resolve) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      import(workerData.module).then(({ runOperation }) => parentPort.postMessage(runOperation(workerData.spec, workerData.source)))
        .catch((error) => parentPort.postMessage({ abstain: 'operation: ' + error.message }));
    `, { eval: true, workerData: { module: new URL('./orchestrate.js', import.meta.url).href, spec, source } });
    const timer = setTimeout(() => { worker.terminate(); resolve({ abstain: `timeout after ${timeoutMs} ms` }); }, timeoutMs);
    worker.once('message', (result) => { clearTimeout(timer); worker.terminate(); resolve(result); });
    worker.once('error', (error) => { clearTimeout(timer); resolve({ abstain: `operation: ${error.message}` }); });
  });
}

function typed(value, type) {
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'string') return typeof value === 'string' && value.length > 0;
  if (type === 'list') return Array.isArray(value) && value.every((v) => typeof v === 'string');
  if (type?.enum) return type.enum.includes(value);
  return false;
}
const valid = (spec) => spec && typeof spec === 'object' && (spec.op === 'difference' || Object.hasOwn(operations, spec.op)) && Array.isArray(spec.args)
  && JSON.stringify(spec).length <= 4000;

// Returns { value, op } when both specs agree, otherwise { abstain }.
export async function executePlan(entry, source, type, { timeoutMs = 5000 } = {}) {
  if (!entry || entry === 'model' || typeof entry !== 'object') return { abstain: 'router: model' };
  const { primary, check } = entry;
  if (!valid(primary) || !valid(check)) return { abstain: 'router: invalid spec' };
  if (isDeepStrictEqual(primary, check)) return { abstain: 'router: primary and check are identical' };
  const [a, b] = await Promise.all([runIsolated(primary, source, timeoutMs), runIsolated(check, source, timeoutMs)]);
  if (a.abstain || b.abstain) return { abstain: `spec: ${a.abstain ?? b.abstain}` };
  if (!typed(a.value, type) || !typed(b.value, type)) return { abstain: 'type mismatch' };
  const norm = (v) => (Array.isArray(v) ? [...new Set(v)].sort() : v);
  if (!isDeepStrictEqual(norm(a.value), norm(b.value))) return { abstain: 'primary and check disagree' };
  return { value: norm(a.value), op: primary.op };
}
