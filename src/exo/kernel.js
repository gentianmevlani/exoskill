import path from 'node:path';
import YAML from 'yaml';
import { parse as parseToml } from 'smol-toml';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

// Exo v3 deterministic kernel (milestone 1). Parses a file with a real
// format-aware parser and evaluates one declarative query over the parsed data.
// Pure and synchronous; the engine runs it in a worker and checks every result
// against an independent Python oracle (oracle.py). Query language: QUERY.md.
export const FORMATS = ['csv', 'tsv', 'json', 'yaml', 'toml', 'xml', 'requirements', 'lines'];
const OPS = ['exists', 'missing', '==', '!=', 'in', 'matches', 'notMatches', 'contains', '<', '<=', '>', '>='];
const AGGS = ['count', 'list', 'distinct', 'countDistinct', 'sum', 'min', 'max', 'first', 'last', 'one', 'size', 'keys', 'mode', 'argmax', 'argmin'];
const KEYS = ['file', 'format', 'path', 'where', 'value', 'agg', 'by'];
export const MAX_DEPTH = 128;
const MAX_NODES = 150_000;

// JSON.parse validates the grammar. Scan its source tokens before returning the
// value so duplicate keys cannot disappear through last-write-wins semantics.
function json(text) {
  const data = JSON.parse(text);
  const stack = [];
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]]/gs;
  for (const token of text.matchAll(tokens)) {
    const raw = token[0];
    if (raw === '{' || raw === '[') {
      stack.push(raw === '{' ? new Set() : null);
      if (stack.length > MAX_DEPTH + 1) throw new Error('parsed value exceeds depth limit');
    } else if (raw === '}' || raw === ']') stack.pop();
    else if (stack.at(-1)) {
      let end = token.index + raw.length;
      while (' \t\r\n'.includes(text[end]) && end < text.length) end++;
      if (text[end] !== ':') continue;
      const key = JSON.parse(raw);
      if (stack.at(-1).has(key)) throw new Error('duplicate JSON map key');
      stack.at(-1).add(key);
    }
  }
  return data;
}

// ---------- parsers ----------

// RFC 4180 (csv) or plain tab-separated (tsv, no quoting). Blank lines skipped.
function delimited(text, delim, quoting) {
  const rows = [];
  let row = [], field = '', state = 'start'; // start | plain | quoted | closed
  const endField = () => { row.push(field); field = ''; state = 'start'; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (state === 'quoted') {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; } else state = 'closed';
    } else if (c === delim) endField();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (state === 'start' && !row.length) continue;
      endField(); rows.push(row); row = [];
    } else if (state === 'closed') throw new Error(`unexpected character after a closing quote in record ${rows.length + 1}`);
    else if (c === '"' && quoting) {
      if (state !== 'start') throw new Error('quote inside an unquoted field');
      state = 'quoted';
    }
    else { field += c; state = 'plain'; }
  }
  if (state === 'quoted') throw new Error('unterminated quoted field');
  if (state !== 'start' || row.length) { endField(); rows.push(row); }
  if (!rows.length) throw new Error('missing header');
  const [header, ...data] = rows;
  if (header.some((name) => !name.trim()) || new Set(header).size !== header.length) throw new Error('empty or duplicate header name');
  return data.map((r, i) => {
    if (r.length !== header.length) throw new Error(`record ${i + 1} has ${r.length} fields; the header has ${header.length}`);
    return Object.fromEntries(header.map((h, j) => [h, r[j]]));
  });
}

const noTimestamps = (tags) => tags.filter((t) => t.tag !== 'tag:yaml.org,2002:timestamp');
function yaml(text) {
  const docs = YAML.parseAllDocuments(text, { version: '1.1', merge: true, customTags: noTimestamps });
  const values = docs.map((d) => {
    if (d.errors.length || d.warnings.length) throw new Error('invalid or unsupported YAML document');
    if (d.directives.yaml.explicit && d.directives.yaml.version !== '1.1') throw new Error('unsupported YAML version');
    YAML.visit(d, { Pair(_, pair) {
      if (!YAML.isScalar(pair.key) || typeof pair.key.value !== 'string' && typeof pair.key.value !== 'symbol') {
        throw new Error('YAML map keys must be strings');
      }
    } });
    return d.toJS({ mapAsMap: true, maxAliasCount: 100 });
  });
  return values.length === 0 ? null : values.length === 1 ? values[0] : values;
}

const xmlParser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false,
  parseAttributeValue: false, trimValues: false, ignoreDeclaration: true, ignorePiTags: true, processEntities: true,
  maxNestedTags: MAX_DEPTH,
});
const tagOf = (n) => Object.keys(n).find((k) => k !== ':@' && k !== '#text');
const localName = (name) => name.slice(name.lastIndexOf(':') + 1);
function element(n) {
  const tag = tagOf(n);
  const pairs = Object.entries(n[':@'] ?? {}).filter(([k]) => k !== 'xmlns' && !k.startsWith('xmlns:'));
  const attrs = Object.fromEntries(pairs.map(([k, v]) => [localName(k), v]));
  if (Object.keys(attrs).length !== pairs.length) throw new Error('ambiguous XML attribute local name');
  let text = '';
  const children = [];
  for (const k of n[tag]) {
    if ('#text' in k) text += k['#text'];
    else if (tagOf(k)) children.push(element(k));
  }
  return { tag: localName(tag), attrs, text: text.trim(), children };
}
function xml(text) {
  const markup = text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(markup)) throw new Error('unsupported XML declaration or processing instruction');
  const declaration = /^<\?xml\s+[^?]*?encoding\s*=\s*(['"])([^'"]+)\1/i.exec(text);
  if (declaration && declaration[2].toLowerCase() !== 'utf-8') throw new Error('unsupported XML encoding declaration');
  if (XMLValidator.validate(text) !== true) throw new Error('malformed XML');
  const roots = xmlParser.parse(text).filter(tagOf);
  if (roots.length !== 1) throw new Error(`expected one root element, found ${roots.length}`);
  return element(roots[0]);
}

// pip requirements files: continuation lines, comments, per-line options, PEP 508.
const NAME = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*/;
const SPEC = /^(~=|===|==|!=|<=|>=|<|>)\s*([^\s,;()]+)$/;
function requirement(s) {
  const m = NAME.exec(s);
  if (!m) throw new Error(`not a requirement: ${s}`);
  let rest = s.slice(m[0].length), extras = [], url = null, specs = [], marker = null;
  const ex = /^\[([^\]]*)\]\s*/.exec(rest);
  if (ex) {
    extras = ex[1].split(',').map((e) => e.trim()).filter(Boolean).sort();
    if (extras.some((e) => !NAME.test(e) || NAME.exec(e)[0].trim() !== e)) throw new Error(`bad extras: ${s}`);
    rest = rest.slice(ex[0].length);
  }
  const semi = rest.search(rest.startsWith('@') ? /\s+;/ : /;/);
  if (semi >= 0) {
    marker = rest.slice(semi).replace(/^\s*;/, '').match(/"[^"]*"|'[^']*'|[^\s"']+/g)?.join('').replace(/'([^']*)'/g, '"$1"') ?? '';
    rest = rest.slice(0, semi);
  }
  rest = rest.trim();
  if (rest.startsWith('@')) { url = rest.slice(1).trim(); if (!url || /\s/.test(url)) throw new Error(`bad url: ${s}`); }
  else if (rest) {
    const body = rest.startsWith('(') && rest.endsWith(')') ? rest.slice(1, -1) : rest;
    specs = body.split(',').map((p) => {
      const sm = SPEC.exec(p.trim());
      if (!sm) throw new Error(`bad version specifier: ${s}`);
      return sm[1] + sm[2];
    }).sort();
  }
  if (marker === '') throw new Error(`empty marker: ${s}`);
  return { name: m[1], key: m[1].replace(/[-_.]+/g, '-').toLowerCase(), extras, specifier: specs.join(','), url, marker };
}
function requirements(text) {
  const out = [];
  let buf = null, start = 0;
  const emit = (joined) => {
    const quotedOrComment = /"[^"]*"|'[^']*'|(?:^|\s+)#.*$/g;
    const logical = joined.replace(quotedOrComment, (part) => part.trimStart().startsWith('#') ? '' : part).trim();
    if (!logical) return;
    if (/\$\{/.test(logical)) throw new Error('requirements environment substitution is unsupported');
    const argsAndOptions = /"[^"]*"|'[^']*'|(?:^|\s+)-/g;
    const opt = [...logical.matchAll(argsAndOptions)].find((m) => m[0].trimStart().startsWith('-'));
    const args = (opt ? logical.slice(0, opt.index) : logical).trim();
    if (!args) throw new Error('standalone requirements options and includes are unsupported');
    if (opt) {
      const options = logical.slice(opt.index).trim();
      if (!/^(?:--hash(?:=|\s+)(?:sha256:[a-f\d]{64}|sha384:[a-f\d]{96}|sha512:[a-f\d]{128})(?:\s+|$))+$/i.test(options)) {
        throw new Error('unknown or malformed per-requirement option');
      }
    }
    out.push({ kind: 'requirement', line: start, ...requirement(args) });
  };
  splitLines(text).forEach((line, i) => {
    if (buf === null) { buf = ''; start = i + 1; }
    if (line.endsWith('\\') && !/^\s*#/.test(line)) { buf += line.slice(0, -1); return; }
    emit(buf + line);
    buf = null;
  });
  if (buf !== null) throw new Error('unterminated requirements continuation');
  return out;
}

const splitLines = (text) => {
  if (/\r(?!\n)/.test(text)) throw new Error('unsupported bare carriage return');
  const lines = text.split(/\r?\n/);
  if (!text || text.endsWith('\n')) lines.pop();
  return lines;
};

// JSON-only values: dates become their ISO text, safe BigInts become numbers.
function plain(v, depth = 0, budget = { remaining: MAX_NODES }) {
  if (depth > MAX_DEPTH) throw new Error('parsed value exceeds depth limit');
  if (--budget.remaining < 0) throw new Error('parsed value exceeds node limit');
  const descend = (x) => plain(x, depth + 1, budget);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') { if (Number.isSafeInteger(Number(v))) return Number(v); throw new Error('integer too large'); }
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, descend(x)]));
  if (Array.isArray(v)) return v.map(descend);
  if (v && typeof v === 'object') {
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw new Error(`unsupported value type ${v.constructor?.name}`);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, descend(x)]));
  }
  if (typeof v === 'number' && (!Number.isFinite(v) || Number.isInteger(v) && !Number.isSafeInteger(v))) throw new Error('number outside supported range');
  if (typeof v === 'string' && /[\uD800-\uDFFF]/u.test(v)) throw new Error('unpaired Unicode surrogate');
  return v;
}

export function parse(format, text) {
  text = text.replace(/^﻿/, '');
  switch (format) {
    case 'csv': return delimited(text, ',', true);
    case 'tsv': return delimited(text, '\t', false);
    case 'json': return plain(json(text));
    case 'yaml': return plain(yaml(text));
    case 'toml': return plain(parseToml(text, { integersAsBigInt: true }));
    case 'xml': return plain(xml(text));
    case 'requirements': return plain(requirements(text));
    case 'lines': return plain(splitLines(text).map((t, i) => ({ line: i + 1, text: t })));
    default: throw new Error(`unknown format ${format}`);
  }
}

// A structured file may not be queried as lines: its records are not lines.
const EXT = { '.csv': 'csv', '.tsv': 'tsv', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml', '.xml': 'xml' };
export function structuredFormat(file, text) {
  const name = file.toLowerCase().replace(/\\/g, '/');
  if (Object.hasOwn(EXT, path.extname(name))) return EXT[path.extname(name)];
  if (/(^|\/)[^/]*requirements[^/]*\.(txt|in)$|(^|\/)requirements\/[^/]+\.(txt|in)$/.test(name)) return 'requirements';
  const head = text.replace(/^﻿/, '').trimStart();
  if (/^(?:\{\s*["}]|\[\s*(?:["\[\]{}0-9-]|true\b|false\b|null\b))/.test(head)) return 'json';
  if (/^<(?:\?xml|[A-Za-z_]|!DOCTYPE)/i.test(head)) return 'xml';
  if (path.extname(name) === '.lock' || name.endsWith('pipfile')) { try { parseToml(text); return 'toml'; } catch {} }
  return null;
}

// ---------- the near-miss guard for line queries ----------

// Literal text every match of a pattern must contain, in order. Returns null
// when no such text can be derived (top-level alternation).
export function literals(src) {
  const runs = [], groups = [];
  let cur = '', i = 0, topAlt = false, startAnchor = false, endAnchor = false, pure = true, lastLiteral = false;
  const flush = () => { if (cur) runs.push(cur); cur = ''; };
  const quant = () => {
    const m = /^(?:([?*+])|\{(\d*)(?:,(\d*))?\})\??/.exec(src.slice(i));
    if (!m) return { optional: false, repeat: false };
    i += m[0].length;
    if (m[1]) return { optional: m[1] !== '+', repeat: m[1] !== '?' };
    const min = Number(m[2] || 0);
    return { optional: min === 0, repeat: m[3] !== undefined || min > 1 };
  };
  const other = () => { flush(); if (!runs.length) pure = false; lastLiteral = false; };
  while (i < src.length) {
    const c = src[i];
    let atom = null;
    if (c === '\\') {
      const n = src[i + 1];
      i += 2;
      if (n === undefined) break;
      if (n === 'x') i += 2; else if (n === 'u') i += 4;
      else if ((n === 'p' || n === 'P') && src[i] === '{') i = src.indexOf('}', i) + 1;
      else if (n === 'k' && src[i] === '<') i = src.indexOf('>', i) + 1;
      else if (n === 'c') i += 1;
      if (/[^A-Za-z0-9]/.test(n)) atom = n;
    } else if (c === '[') {
      let j = i + 1;
      if (src[j] === '^') j++;
      if (src[j] === ']') j++;
      while (j < src.length && src[j] !== ']') j += src[j] === '\\' ? 2 : 1;
      i = j + 1;
    } else if (c === '(') {
      other();
      i++;
      let look = false;
      if (src[i] === '?') {
        if (src[i + 1] === ':') i += 2;
        else if (src[i + 1] === '<' && src[i + 2] !== '=' && src[i + 2] !== '!') i = src.indexOf('>', i) + 1;
        else { look = true; i += src[i + 1] === '<' ? 3 : 2; }
      }
      groups.push({ at: runs.length, look, alt: false });
      continue;
    } else if (c === ')') {
      flush();
      i++;
      const g = groups.pop();
      if (quant().optional || g.look || g.alt) runs.length = g.at;
      lastLiteral = false;
      continue;
    } else if (c === '|') {
      other();
      i++;
      if (groups.length) groups.at(-1).alt = true; else topAlt = true;
      continue;
    } else if (c === '^') { if (i === 0) startAnchor = true; else other(); i++; continue; }
    else if (c === '$') { if (i === src.length - 1) endAnchor = lastLiteral; flush(); i++; continue; }
    else if (c === '.') i++;
    else { atom = c; i++; }
    const q = quant();
    if (atom === null || q.optional) { other(); continue; }
    cur += atom;
    lastLiteral = !q.repeat;
    if (q.repeat) flush();
  }
  flush();
  if (topAlt) return null;
  return { runs, start: startAnchor && pure && runs.length > 0, end: endAnchor && runs.length > 0 };
}

function nearMiss(text, lit, fold) {
  if (!lit || lit.runs.join('').length < 3) return false;
  const t = fold ? text.toLowerCase() : text;
  const runs = fold ? lit.runs.map((r) => r.toLowerCase()) : lit.runs;
  if (lit.start && !t.startsWith(runs[0])) return false;
  if (lit.end && !t.endsWith(runs.at(-1))) return false;
  let at = 0;
  for (const r of runs) { const k = t.indexOf(r, at); if (k < 0) return false; at = k + r.length; }
  return true;
}

// ---------- query evaluation ----------

const scalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const str = (v) => (v === null ? 'null' : String(v));
const NUM = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/;
function num(v) {
  if (typeof v === 'number' || typeof v === 'string' && NUM.test(v)) return plain(Number(v));
  throw new Error(`not a number: ${JSON.stringify(v)}`);
}
export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const isPath = (p) => typeof p === 'string' || (Array.isArray(p) && p.length > 0 && p.every((k) => typeof k === 'string' || (Number.isInteger(k) && k >= 0)));
const isKeyGroup = (s) => Array.isArray(s) && s.length > 1 && s.length <= 8
  && s.every((k) => typeof k === 'string') && new Set(s).size === s.length;

export function validate(q) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) throw new Error('query must be an object');
  const extra = Object.keys(q).filter((k) => !KEYS.includes(k));
  if (extra.length) throw new Error(`unknown keys: ${extra.join(', ')}`);
  if (typeof q.file !== 'string' || !q.file) throw new Error('file is required');
  if (!FORMATS.includes(q.format)) throw new Error(`format must be one of ${FORMATS.join(', ')}`);
  if (!AGGS.includes(q.agg)) throw new Error(`agg must be one of ${AGGS.join(', ')}`);
  const steps = q.path === undefined ? [] : q.path;
  if (!Array.isArray(steps) || steps.length > 32 || steps.filter((k) => k === '**').length > 1
    || steps.some((step) => !isPath([step]) && !isKeyGroup(step))) throw new Error('invalid or unbounded path');
  if (q.where !== undefined && (!Array.isArray(q.where) || q.where.length > 32)) throw new Error('where must be an array of at most 32 conditions');
  for (const c of q.where ?? []) {
    if (!c || !OPS.includes(c.op)) throw new Error(`where: op must be one of ${OPS.join(', ')}`);
    if (Object.keys(c).some((k) => !['field', 'op', 'value', 'flags'].includes(k))) throw new Error('where: a condition has field, op, value and flags only');
    if (c.field !== undefined && !isPath(c.field)) throw new Error('where: field must be a key or an array of keys');
    if (c.flags !== undefined && c.flags !== 'i') throw new Error('where: flags may only be "i"');
    if (['exists', 'missing'].includes(c.op) ? c.value !== undefined : c.op === 'in' ? !Array.isArray(c.value) || !c.value.every(scalar) : !scalar(c.value)) throw new Error(`where: bad value for ${c.op}`);
    if (['matches', 'notMatches'].includes(c.op)) { if (typeof c.value !== 'string') throw new Error('where: a pattern must be a string'); new RegExp(c.value); }
  }
  const v = q.value;
  if (v !== undefined && !isPath(v)) {
    if (!v || typeof v !== 'object' || typeof v.regex !== 'string' || Object.keys(v).some((k) => !['field', 'regex', 'group', 'flags'].includes(k))) throw new Error('value must be a key, an array of keys or {field, regex, group, flags}');
    if (v.field !== undefined && !isPath(v.field)) throw new Error('value.field must be a key or an array of keys');
    if (v.flags !== undefined && v.flags !== 'i') throw new Error('value.flags may only be "i"');
    if (v.group !== undefined && !(Number.isInteger(v.group) && v.group >= 0)) throw new Error('value.group must be a non-negative integer');
    new RegExp(v.regex);
  }
  if (q.agg === 'count' && v !== undefined) throw new Error('count takes no value; filter with where instead');
  if (['argmax', 'argmin'].includes(q.agg) !== (q.by !== undefined)) throw new Error('by is required for argmax and argmin, and only for them');
  if (q.by !== undefined && !isPath(q.by)) throw new Error('by must be a key or an array of keys');
}

function children(n) {
  const v = n.value;
  if (Array.isArray(v)) return v.map((x, i) => ({ path: [...n.path, i], key: i, value: x }));
  if (v && typeof v === 'object') return Object.keys(v).map((k) => ({ path: [...n.path, k], key: k, value: v[k] }));
  return [];
}
function descendants(n) {
  const out = [];
  const walk = (x) => { for (const c of children(x)) { out.push(c); walk(c); } };
  walk(n);
  return out;
}
function child(v, k) {
  if (Array.isArray(v)) return Number.isInteger(k) && k < v.length ? { found: true, value: v[k] } : { found: false };
  if (v && typeof v === 'object' && typeof k === 'string' && Object.hasOwn(v, k)) return { found: true, value: v[k] };
  return { found: false };
}
function select(root, steps) {
  let nodes = [{ path: [], key: null, value: root }];
  for (const s of steps) {
    if (s === '*') nodes = nodes.flatMap(children);
    else if (s === '**') nodes = nodes.flatMap(descendants);
    else nodes = nodes.flatMap((n) => [].concat(s).map((key) => {
      const c = child(n.value, key);
      if (!c.found) throw new Error(`path step ${JSON.stringify(key)} missing from matching input`);
      return { path: [...n.path, key], key, value: c.value };
    }));
    if (nodes.length > MAX_NODES) throw new Error('query selection exceeds node limit');
  }
  return nodes;
}
function get(n, field) {
  if (field === undefined) return { found: true, value: n.value };
  if (field === '@key') return { found: true, value: n.key };
  let cur = { found: true, value: n.value };
  for (const k of [].concat(field)) { cur = child(cur.value, k); if (!cur.found) break; }
  return cur;
}
const at = (n) => (n.value && typeof n.value === 'object' && 'line' in n.value && 'text' in n.value ? `line ${n.value.line}` : JSON.stringify(n.path));

export function run(q, text) {
  validate(q);
  const ext = EXT[path.extname(q.file.toLowerCase())];
  if (ext && ext !== q.format) throw new Error(`file extension requires ${ext} format`);
  if (q.format === 'lines') {
    const f = structuredFormat(q.file, text);
    if (f) throw new Error(`${q.file} is ${f}; its records are not lines. Query it with format "${f}"`);
  }
  const data = parse(q.format, text);
  const regex = new Map();
  const re = (src, flags) => { const k = `${flags ?? ''}/${src}`; if (!regex.has(k)) regex.set(k, new RegExp(src, flags ?? '')); return regex.get(k); };
  const strOf = (n, value, what) => { if (!scalar(value)) throw new Error(`${what} needs a scalar at ${at(n)}`); return str(value); };
  const test = (n, c) => {
    const { found, value } = get(n, c.field);
    if (c.op === 'exists') return found;
    if (c.op === 'missing') return !found;
    if (!found) return false;
    if (['<', '<=', '>', '>='].includes(c.op)) {
      const a = num(value), b = num(c.value);
      return c.op === '<' ? a < b : c.op === '<=' ? a <= b : c.op === '>' ? a > b : a >= b;
    }
    if (['==', '!=', 'in'].includes(c.op)) {
      if (!scalar(value)) throw new Error(`${c.op} needs a scalar at ${at(n)}`);
      return c.op === 'in' ? c.value.includes(value) : c.op === '==' ? value === c.value : value !== c.value;
    }
    if (c.op === 'contains' && Array.isArray(value)) return value.includes(c.value);
    const s = strOf(n, value, c.op);
    switch (c.op) {
      case 'contains': return s.includes(str(c.value));
      case 'notMatches': return !re(c.value, c.flags).test(s);
      case 'matches': {
        const ok = re(c.value, c.flags).test(s);
        if (!ok && q.format === 'lines' && nearMiss(s, literals(c.value), c.flags === 'i')) {
          throw new Error(`near miss at ${at(n)}: ${JSON.stringify(s.slice(0, 200))} contains the literal text of /${c.value}/ but does not match it. Widen the pattern, or exclude such lines with an earlier condition`);
        }
        return ok;
      }
    }
  };
  const nodes = select(data, q.path ?? []).filter((n) => (q.where ?? []).every((c) => test(n, c)));
  const project = (n) => {
    const v = q.value;
    if (v === undefined || isPath(v)) {
      const r = get(n, v);
      if (!r.found) throw new Error(`value ${JSON.stringify(v)} is missing at ${at(n)}; filter with exists first if that is intended`);
      return r.value;
    }
    const r = get(n, v.field);
    if (!r.found) throw new Error(`value field ${JSON.stringify(v.field)} is missing at ${at(n)}`);
    const m = re(v.regex, v.flags).exec(strOf(n, r.value, 'regex'));
    const g = v.group ?? (m && m.length > 1 ? 1 : 0);
    if (!m || m[g] === undefined) throw new Error(`value regex /${v.regex}/ does not match at ${at(n)}: ${JSON.stringify(String(r.value).slice(0, 200))}`);
    return m[g];
  };
  const one = () => { if (nodes.length !== 1) throw new Error(`${q.agg} needs exactly one node; ${nodes.length} matched`); return project(nodes[0]); };
  const uniq = (vs) => { const seen = new Set(); return vs.filter((x) => { const k = stable(x); return seen.has(k) ? false : seen.add(k); }); };
  const best = (score, max) => {
    if (!nodes.length) throw new Error('no nodes matched');
    const scored = nodes.map((n) => [score(n), n]);
    const top = scored.reduce((b, s) => (max ? s[0] > b : s[0] < b) ? s[0] : b, scored[0][0]);
    const winners = scored.filter((s) => s[0] === top);
    if (winners.length > 1) throw new Error(`${winners.length} nodes tie at ${top}`);
    return winners[0][1];
  };
  let value;
  switch (q.agg) {
    case 'count': value = nodes.length; break;
    case 'list': value = nodes.map(project); break;
    case 'distinct': value = uniq(nodes.map(project)); break;
    case 'countDistinct': value = uniq(nodes.map(project)).length; break;
    case 'sum': value = nodes.reduce((a, n) => {
      const x = num(project(n));
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(a + x)) throw new Error('sum requires exact safe integer arithmetic');
      return a + x;
    }, 0); break;
    case 'min': case 'max': {
      if (!nodes.length) throw new Error('no nodes matched');
      const xs = nodes.map((n) => num(project(n)));
      value = xs.reduce((a, x) => (q.agg === 'min' ? (x < a ? x : a) : (x > a ? x : a)));
      break;
    }
    case 'first': case 'last': if (!nodes.length) throw new Error('no nodes matched'); value = project(nodes.at(q.agg === 'first' ? 0 : -1)); break;
    case 'one': value = one(); break;
    case 'size': { const v = one(); if (Array.isArray(v)) value = v.length; else if (v && typeof v === 'object') value = Object.keys(v).length; else throw new Error('size needs an array or a map'); break; }
    case 'keys': { const v = one(); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('keys needs a map'); value = Object.keys(v); break; }
    case 'mode': {
      const counts = new Map();
      for (const v of nodes.map(project)) { const k = stable(v); counts.set(k, { v, n: (counts.get(k)?.n ?? 0) + 1 }); }
      const top = [...counts.values()].reduce((max, c) => Math.max(max, c.n), 0);
      const winners = [...counts.values()].filter((c) => c.n === top);
      if (winners.length !== 1) throw new Error(winners.length ? `${winners.length} values tie at ${top}` : 'no nodes matched');
      value = winners[0].v;
      break;
    }
    case 'argmax': case 'argmin': value = project(best((n) => { const r = get(n, q.by); if (!r.found) throw new Error(`by is missing at ${at(n)}`); return num(r.value); }, q.agg === 'argmax')); break;
  }
  const sample = nodes.slice(0, 10).map((n) => (q.format === 'lines' && typeof n.value?.text === 'string'
    ? { line: n.value.line, text: n.value.text.slice(0, 300) } : { path: n.path }));
  return { value: plain(value), evidence: { selected: nodes.length, sample } };
}
