import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Execution-layer primitives: operations that abstain instead of guessing,
// evidence extraction with provenance, a reasoning scheduler that packs
// independent judgments into few calls, and a content-addressed cache of
// verified results.

export const estimateTokens = (text) => Math.ceil(text.length / 4);
const sha = (value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

// ---------------------------------------------------------------- operations
// Every operation reads the evidence line by line with one regular expression.
// Captures use all matches on a line, not just the first.
const scan = (lines, pattern) => {
  const expression = new RegExp(pattern, 'g');
  return lines.flatMap((line) => [...line.matchAll(expression)]);
};
function single(entries) {
  const top = Math.max(...entries.map(([, value]) => value));
  const winners = entries.filter(([, value]) => value === top);
  if (winners.length !== 1) throw new Error('no unique maximum');
  return winners[0][0];
}
// Records group lines into entries: a header line matched by `start` (its
// `name` and optional `version` named groups) plus the lines that follow, up to
// the next header or an `end` line. `fields` take the first match in the body
// and `lists` take every match, optionally inside a sub-block.
function records(lines, { start, end, fields = {}, lists = {} }) {
  const head = new RegExp(start), stop = end && new RegExp(end), out = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(head);
    if (m) { current = { name: m.groups?.name ?? m[1] ?? '', version: m.groups?.version, lines: [line] }; out.push(current); continue; }
    if (current && stop?.test(line)) { current = null; continue; }
    current?.lines.push(line);
  }
  for (const r of out) {
    const body = r.lines.slice(1);
    for (const [key, pattern] of Object.entries(fields)) {
      const hit = r[key] === undefined && body.map((l) => l.match(new RegExp(pattern))).find(Boolean);
      if (hit) r[key] = hit.groups?.value ?? hit[1];
    }
    // A list reads every sub-block that opens with `start` and closes at `end`.
    for (const [key, { pattern, start: from, end: to }] of Object.entries(lists)) {
      const part = [];
      let open = !from;
      for (const l of body) {
        if (from && new RegExp(from).test(l)) { open = true; continue; }
        if (open && to && new RegExp(to).test(l)) { open = !from; continue; }
        if (open) part.push(l);
      }
      r[key] = part.flatMap((l) => { const m = l.match(new RegExp(pattern)); return m ? [m.groups?.value ?? m[1]] : []; });
    }
  }
  return out;
}
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// Semantic-version comparison for plain x.y.z versions and ranges built from
// <, <=, >, >=, = joined by spaces (and) or || (or). Anything else is refused.
const parseVersion = (v) => {
  const m = String(v).match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?$/);
  if (!m) throw new Error(`unsupported version ${v}`);
  return [...m.slice(1, 4).map(Number), m[4]];
};
const compareVersions = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  if (a[3] === b[3]) return 0;
  return !a[3] ? 1 : !b[3] ? -1 : a[3] < b[3] ? -1 : 1;
};
export function satisfies(version, range) {
  const v = parseVersion(version);
  return range.split('||').some((set) => set.trim().split(/\s+/).every((comparator) => {
    const [, op = '=', target] = comparator.match(/^(<=|>=|<|>|=)?(.+)$/);
    if (/[\^~*xX]/.test(target)) throw new Error(`unsupported range ${comparator}`);
    const d = compareVersions(v, parseVersion(target));
    return { '<': d < 0, '<=': d <= 0, '>': d > 0, '>=': d >= 0, '=': d === 0 }[op];
  }));
}

export const operations = {
  count: (lines, pattern) => lines.filter((line) => new RegExp(pattern).test(line)).length,
  matches: (lines, pattern) => scan(lines, pattern).length,
  distinct: (lines, pattern) => new Set(scan(lines, pattern).map((m) => m[1])).size,
  list: (lines, pattern) => [...new Set(scan(lines, pattern).map((m) => m[1]))].sort(),
  sum: (lines, pattern) => scan(lines, pattern).reduce((total, m) => total + Number(m[1]), 0),
  first: (lines, pattern) => scan(lines, pattern)[0]?.[1] ?? 'none',
  mode: (lines, pattern) => single([...scan(lines, pattern).reduce((map, m) => map.set(m[1], (map.get(m[1]) ?? 0) + 1), new Map())]),
  argmax: (lines, pattern) => single(scan(lines, pattern).map((m) => [m.groups.label, Number(m.groups.value)])),
  records: (lines, spec) => records(lines, spec).length,
  // Names recorded at more than one distinct version.
  duplicates: (lines, spec) => {
    const versions = new Map();
    for (const r of records(lines, spec)) {
      if (r.version === undefined) throw new Error(`record ${r.name} has no version`);
      versions.set(r.name, (versions.get(r.name) ?? new Set()).add(r.version));
    }
    return [...versions.values()].filter((set) => set.size > 1).length;
  },
  // Record with the most body lines matching `measure`.
  largest: (lines, spec, measure) => single(records(lines, spec).map((r) => [r.name, r.lines.slice(1).filter((l) => new RegExp(measure).test(l)).length])),
  field: (lines, spec, name, key) => {
    const values = new Set(records(lines, spec).filter((r) => r.name === name).map((r) => r[key]));
    if (values.size !== 1 || values.has(undefined)) throw new Error(`no single ${key} for ${name}`);
    return [...values][0];
  },
  satisfies: (lines, spec, name, range) => satisfies(operations.field(lines, spec, name, 'version'), range),
  // The one dependency of `root` from which `target` is reachable through the
  // records' `deps` lists (merged by name across versions).
  reach: (lines, spec, root, target) => {
    const all = records(lines, spec), deps = new Map();
    for (const r of all) deps.set(r.name, new Set([...(deps.get(r.name) ?? []), ...(r.deps ?? [])]));
    const roots = all.filter((r) => r.name === root);
    if (roots.length !== 1) throw new Error('no single root record');
    const hits = (roots[0].deps ?? []).filter((first) => {
      const seen = new Set(), queue = [first];
      while (queue.length) {
        const name = queue.shift();
        if (name === target) return true;
        if (!seen.has(name)) { seen.add(name); queue.push(...(deps.get(name) ?? [])); }
      }
      return false;
    });
    if (hits.length !== 1) throw new Error(`${hits.length} root dependencies reach ${target}`);
    return hits[0];
  },
  // Names of records in which every pattern matches a line; {name} is the record name.
  where: (lines, spec, ...patterns) => [...new Set(records(lines, spec)
    .filter((r) => patterns.every((p) => { const re = new RegExp(p.replaceAll('{name}', escapeRegex(r.name))); return r.lines.some((l) => re.test(l)); }))
    .map((r) => r.name))].sort(),
};

// JavaScript and TypeScript scanner: comments, string and template text become
// spaces (newlines kept), code inside template ${...} stays. Regex literals are
// recognised after an operator, punctuation or keyword.
export function stripJs(code) {
  let out = '', i = 0, depth = 0;
  const templates = [];
  const blank = (ch) => (ch === '\n' ? '\n' : ' ');
  const template = () => {
    while (i < code.length && code[i] !== '`' && !(code[i] === '$' && code[i + 1] === '{')) {
      if (code[i] === '\\') { out += ' '; i++; }
      out += blank(code[i] ?? ''); i++;
    }
    if (code[i] === '`') { out += '`'; i++; } else if (i < code.length) { out += '${'; i += 2; templates.push(depth); depth++; }
  };
  const regexAllowed = () => /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|in|of|void|delete|throw|yield|await))\s*$/.test(out);
  while (i < code.length) {
    const c = code[i], n = code[i + 1];
    if (c === '/' && n === '/') { while (i < code.length && code[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && n === '*') { i += 2; out += '  '; while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) out += blank(code[i++]); i += 2; out += '  '; continue; }
    if (c === "'" || c === '"') {
      out += c; i++;
      while (i < code.length && code[i] !== c && code[i] !== '\n') { if (code[i] === '\\') { out += ' '; i++; } out += ' '; i++; }
      if (code[i] === c) { out += c; i++; }
      continue;
    }
    if (c === '`') { out += '`'; i++; template(); continue; }
    if (c === '/' && regexAllowed()) {
      out += '/'; i++;
      let inClass = false;
      while (i < code.length && code[i] !== '\n' && (code[i] !== '/' || inClass)) {
        if (code[i] === '\\') { out += ' '; i++; } else if (code[i] === '[') inClass = true; else if (code[i] === ']') inClass = false;
        out += ' '; i++;
      }
      if (code[i] === '/') { out += '/'; i++; }
      continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (templates.length && depth === templates.at(-1)) { templates.pop(); out += '}'; i++; template(); continue; }
    }
    out += c; i++;
  }
  return out;
}

// Scoping applied before any operation. `files` keeps lines of bundle files
// whose path matches; `transform: 'js-code'` runs stripJs per file; `within`
// keeps lines after the first `start` match up to the next `end` match.
class FormatError extends Error {}
function scopeLines(source, { files, transform, within } = {}) {
  let lines;
  if (files || transform) {
    const groups = new Map();
    let file = 'input';
    for (const text of source.split('\n')) {
      const marker = text.match(fileMarker);
      if (marker) { file = marker[1]; continue; }
      if (files && !new RegExp(files).test(file)) continue;
      if (!groups.has(file)) groups.set(file, []);
      groups.get(file).push(text);
    }
    lines = [...groups.values()].flatMap((group) => (transform === 'js-code' ? stripJs(group.join('\n')).split('\n') : group));
  } else lines = source.split('\n');
  if (within) {
    const start = lines.findIndex((l) => new RegExp(within.start).test(l));
    if (start < 0) throw new FormatError(`no line matches ${within.start}`);
    const rest = lines.slice(start + 1);
    const end = within.end ? rest.findIndex((l) => new RegExp(within.end).test(l)) : -1;
    lines = end < 0 ? rest : rest.slice(0, end);
  }
  return lines;
}

// Abstention: an operation declares the input format it was written for
// (`expect`: patterns that must each match a line, `reject`: patterns that must
// not match) and whether an empty or zero result is plausible. If the input
// does not look like that format, or the operation fails or yields a
// degenerate result, it abstains and the question escalates to reasoning.
// `difference` counts names captured by spec A that spec B does not capture.
export function runOperation(spec, source) {
  const lines = source.split('\n');
  for (const pattern of spec.expect ?? []) {
    if (!lines.some((line) => new RegExp(pattern).test(line))) return { abstain: `format: no line matches ${pattern}` };
  }
  for (const pattern of spec.reject ?? []) {
    if (lines.some((line) => new RegExp(pattern).test(line))) return { abstain: `format: unexpected line matches ${pattern}` };
  }
  let value;
  try {
    if (spec.op === 'difference') {
      const names = (part) => new Set(scan(scopeLines(source, part), part.pattern).map((m) => m[1]));
      const [a, b] = spec.args, right = names(b);
      value = [...names(a)].filter((name) => !right.has(name)).length;
    } else value = operations[spec.op](scopeLines(source, spec), ...spec.args);
  } catch (error) { return { abstain: `${error instanceof FormatError ? 'format' : 'operation'}: ${error.message}` }; }
  if (!spec.allowEmpty && (value === 0 || value === 'none' || (Array.isArray(value) && !value.length))) return { abstain: 'degenerate result' };
  return { value };
}

// ------------------------------------------------------------------ evidence
// Bundles mark files with lines of the form "=== FILE <path>". Lines keep their
// file and line number so a model answer can be traced back to the source.
const fileMarker = /^=== FILE (.+)$/;
export function indexLines(source) {
  let file = 'input', line = 0;
  return source.split('\n').map((text) => {
    const marker = text.match(fileMarker);
    if (marker) { file = marker[1]; line = 0; return { file, line: 0, text, marker: true }; }
    return { file, line: ++line, text };
  });
}
const stop = new Set('a an and are as at be by does each for from has have how in is it its of on or that the this to was what when which who will with without within number name list return exact exactly true false none'.split(' '));
const terms = (text) => [...new Set(text.toLowerCase().match(/[a-z0-9_.@/-]{3,}/g) ?? [])].filter((term) => !stop.has(term));

// Rank windows of lines by query-term hits plus hint-pattern hits, then keep the
// best windows with context until the token budget is spent.
export function extractEvidence(source, query, { hints = [], window = 6, budget = 6000 } = {}) {
  const lines = indexLines(source);
  const words = terms(query), patterns = hints.map((hint) => new RegExp(hint, 'i'));
  const scores = lines.map(({ text, marker }) => {
    if (marker) return 0;
    const lower = text.toLowerCase();
    return words.reduce((score, word) => score + (lower.includes(word) ? 1 : 0), 0) + patterns.reduce((score, p) => score + (p.test(text) ? 5 : 0), 0);
  });
  const order = scores.map((score, index) => [score, index]).filter(([score]) => score > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const keep = new Set();
  let used = 0;
  for (const [, index] of order) {
    if (keep.has(index)) continue;
    const span = [];
    for (let i = Math.max(0, index - window); i <= Math.min(lines.length - 1, index + window); i++) if (!keep.has(i) && !lines[i].marker) span.push(i);
    const cost = span.reduce((total, i) => total + estimateTokens(lines[i].text) + 4, 0);
    if (used + cost > budget) continue;
    span.forEach((i) => keep.add(i));
    used += cost;
  }
  // Keep the enclosing unindented block header ("model Users {", "export function x() {")
  // so a selected line still says which block it belongs to.
  for (const index of [...keep]) {
    for (let i = index - 1; i >= 0 && lines[i].file === lines[index].file && !lines[i].marker; i--) {
      if (/^\S.*\{\s*$/.test(lines[i].text)) { keep.add(i); break; }
    }
  }
  const chosen = [...keep].sort((a, b) => a - b).map((i) => lines[i]);
  const text = chosen.map(({ file, line, text: content }) => `${file}:${line}| ${content}`).join('\n');
  return { text, lines: chosen.map(({ file, line }) => `${file}:${line}`), tokens: estimateTokens(text) };
}

// ----------------------------------------------------------------- scheduler
// Items: { id, tokens, needs?: [ids] }. Items whose prerequisites are still
// unresolved wait for a later round. Within a round, first-fit decreasing packs
// independent items into batches under the token budget; an item larger than
// the budget gets a batch of its own.
export function packBatches(items, budget, resolved = new Set()) {
  const ready = items.filter((item) => (item.needs ?? []).every((id) => resolved.has(id)));
  const waiting = items.filter((item) => !ready.includes(item));
  const batches = [];
  for (const item of ready.toSorted((a, b) => b.tokens - a.tokens)) {
    const batch = batches.find((candidate) => candidate.tokens + item.tokens <= budget);
    if (batch) { batch.items.push(item); batch.tokens += item.tokens; } else batches.push({ items: [item], tokens: item.tokens });
  }
  return { batches, waiting };
}

// --------------------------------------------------------------------- cache
// Content-addressed: the key covers the question, the exact evidence the answer
// was derived from, the model and the operation version. Changed evidence means
// a new key, so a stale entry can only be served if extraction missed the
// changed lines. Only verified answers are stored.
export function cacheKey({ question, evidence, model, version = 1 }) {
  return sha({ question, evidence: sha(evidence), model, version });
}
export function createResultCache(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (key) => path.join(dir, key + '.json');
  return {
    get: (key) => (fs.existsSync(file(key)) ? JSON.parse(fs.readFileSync(file(key), 'utf8')) : null),
    set: (key, entry) => { if (entry.verified) fs.writeFileSync(file(key), JSON.stringify(entry) + '\n'); },
  };
}
