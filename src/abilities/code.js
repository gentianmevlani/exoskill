// Code abilities: install a capability into a repo, bind it to anchors, and verify it.
// `verify` never calls a model. An install is "installed" only while verify passes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import YAML from 'yaml';
import { fill, resolveParams, sha256, packageHash, readPackageFile, validName } from './catalog.js';
import { normalizeCheck, validateCheck, runCheck } from '../checks.js';
import { globToRegExp } from '../route.js';

// ---------- repo + lock ----------

export function repoRoot(cwd = process.cwd()) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : cwd;
}
const git = (root, args) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};
const lockPath = (root) => path.join(root, 'abilities.lock');
function lockIOError(operation, error) {
  return new Error(`Cannot ${operation} abilities.lock (${error.code || 'I/O error'}). Check permissions on the file and project directory, then retry.`, { cause: error });
}

function validateLock(lock) {
  const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isRecord(lock) || !isRecord(lock.installs) || !Object.values(lock.installs).every(isRecord)) {
    throw new Error('Invalid abilities.lock format. Expected an installs object containing install records. Repair it or restore a known-good copy.');
  }
  if (lock.version !== undefined && lock.version !== 1) {
    throw new Error('Unsupported abilities.lock version. Use a compatible ExoSkill version to open this project.');
  }
}

function loadLock(root, writable = false) {
  const file = lockPath(root);
  let stat;
  let text;
  try {
    if (writable) fs.accessSync(root, fs.constants.W_OK);
    stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return { lock: { version: 1, installs: {} } };
    if (stat.isFile()) {
      const access = writable ? fs.constants.O_RDWR : fs.constants.O_RDONLY;
      text = fs.readFileSync(file, { encoding: 'utf8', flag: access | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK });
    }
  } catch (error) { throw lockIOError(writable ? 'update' : 'read', error); }
  if (!stat.isFile()) throw new Error('abilities.lock must be a regular file. Restore the registry from a known-good copy.');

  let lock;
  try { lock = JSON.parse(text); }
  catch { throw new Error('abilities.lock contains invalid JSON. Repair it or restore a known-good copy, then retry.'); }
  validateLock(lock);
  return { lock, mode: stat.mode & 0o777 };
}

export function readLock(root) {
  return loadLock(root).lock;
}
export function writeLock(root, lock) {
  validateLock(lock);
  const { mode } = loadLock(root, true);
  const target = lockPath(root);
  const temporary = target + '.' + randomUUID() + '.tmp';
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', mode ?? 0o666);
    try {
      fs.writeFileSync(fd, JSON.stringify(lock, null, 2) + '\n');
      if (mode !== undefined) fs.fchmodSync(fd, mode);
    } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, target);
  } catch (error) {
    if (fd !== undefined) fs.rmSync(temporary, { force: true });
    throw lockIOError('save', error);
  }
}
export function installDir(root, id) {
  const [ability, scope, ...rest] = String(id).split('@');
  if (rest.length || !validName(ability) || !validName(scope)) throw new Error(`invalid install id "${id}" (expected <ability>@<scope>, letters, digits, . _ -)`);
  return path.join(root, '.abilities', id);
}

/**
 * Where a component may be written: inside the repo, never into git's or abilities' own state or
 * node_modules, and never through a symlink that leads somewhere else.
 */
export function safeTarget(root, to, who = 'package', { allowBlockedParent = false } = {}) {
  const rel = path.normalize(to);
  const parts = rel.split(path.sep);
  const folded = parts.map((part) => part.toLowerCase());
  if (path.isAbsolute(rel) || parts[0] === '..' || rel === '.' || to.includes('\\')) throw new Error(`${who}: provides target escapes the repo: ${to}`);
  if (folded.includes('.git') || folded[0] === '.abilities' || folded.includes('node_modules') || folded.join('/') === 'abilities.lock') throw new Error(`${who}: writing ${to} is not allowed (git state, abilities state and node_modules are off limits)`);
  const realRoot = fs.realpathSync(root);
  const target = path.join(realRoot, rel);
  let dir = realRoot;
  for (const part of parts) {
    dir = path.join(dir, part);
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`${who}: ${to} is or passes through a symlink; refusing to write through it`);
    if (stat && dir !== target && !stat.isDirectory()) {
      if (allowBlockedParent) break;
      throw new Error(`${who}: ${path.relative(realRoot, dir)} blocks ${to}. Move the blocking file before continuing.`);
    }
  }
  return parts.join('/');
}

function detectStacks(root) {
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch {}
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const stacks = [];
  if (deps['drizzle-orm']) stacks.push('drizzle');
  if (deps['@prisma/client'] || deps.prisma) stacks.push('prisma');
  return stacks;
}

function assertCompatible(root, id, doc, params, lock) {
  for (const [otherId, other] of Object.entries(lock.installs)) {
    if (otherId === id) continue;
    const otherDoc = loadInstall(root, otherId).contract;
    for (const [contract, target] of [[doc, otherDoc.ability], [otherDoc, doc.ability]]) {
      for (const conflict of contract.conflicts || []) {
        if (conflict.ability !== target) continue;
        const matches = (conflict.match || []).every((key) => {
          const current = params[key];
          const installed = other.params?.[key];
          if (current === undefined || installed === undefined) return false;
          return key === 'schema' ? path.normalize(current) === path.normalize(installed) : current === installed;
        });
        if (matches) {
          const recovery = conflict.match?.length ? `Choose a different binding for ${conflict.match.join(' or ')}.` : 'Choose one of these abilities for this project.';
          throw new Error(`${id} conflicts with ${otherId}: ${conflict.reason || 'incompatible bindings'}\n${recovery}`);
        }
      }
    }
  }
}

// ---------- add ----------

function planAdd(entry, { root, on, params: given = {}, tests: testMode = 'auto', files: copyFiles = testMode !== 'agent' }, lock = readLock(root)) {
  const doc = entry.doc;
  const stacks = detectStacks(root);
  const need = doc.requires?.stack?.any || [];
  if (need.length && !need.some((s) => stacks.includes(s))) {
    throw new Error(`${entry.id} needs one of [${need.join(', ')}]; this repo has [${stacks.join(', ') || 'none detected'}]`);
  }
  const firstRequired = Object.entries(doc.params || {}).find(([, v]) => v?.required)?.[0];
  const { params, missing } = resolveParams(doc.params, { ...(firstRequired && on ? { [firstRequired]: on } : {}), ...given });
  if (missing.length) throw new Error(`missing params: ${missing.join(', ')} (use --on or --param k=v)`);
  const scope = on || params[firstRequired] || 'default';
  if (!validName(entry.id)) throw new Error(`invalid ability id "${entry.id}"`);
  if (!validName(String(scope))) throw new Error(`invalid scope "${scope}" (letters, digits, . _ - only)`);
  const id = `${entry.id}@${scope}`;
  const stack = testMode === 'agent' ? null : [...stacks, 'any'].find((s) => fs.existsSync(path.join(entry.dir, 'verify', s)));
  const requires = (doc.requires?.abilities || []).map((r) => fill(r, params));
  if (lock.installs[id]) throw new Error(`${id} is already installed. Run exoskill verify ${id}.`);
  assertCompatible(root, id, doc, params, lock);
  const provided = copyFiles ? providedFiles(entry, params, stacks) : [];
  const files = checkComponentTargets(root, id, provided);
  const templates = generatedFiles(entry, params, stack, stacks);
  const hash = packageHash(entry);
  const missingRequires = requires.filter((required) => !lock.installs[required]);
  return { id, params, stack, requires, files, templates, hash, missingRequires };
}

function checkComponentTargets(root, id, provided) {
  const clashes = [];
  const files = provided.map((file) => {
    const to = path.join(root, safeTarget(root, file.to, id));
    const stat = fs.lstatSync(to, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || fs.readFileSync(to, 'utf8') !== file.text)) clashes.push(file.to);
    return { ...file, exists: Boolean(stat) };
  });
  if (clashes.length) throw new Error(`${id} would overwrite ${clashes.join(', ')}. Move the existing paths or add with --no-files.`);
  return files;
}

/**
 * Install the pinned contract, checks, tests, and selected component files.
 * Verification determines whether the implementation satisfies the contract.
 */
export function add(entry, options) {
  const { root, params: given = {}, resolve } = options;
  const doc = entry.doc;
  const plan = planAdd(entry, options, loadLock(root, true).lock);
  const { id, params, stack, requires, templates, hash, missingRequires } = plan;
  let provided = plan.files;
  const dir = installDir(root, id);
  // With a resolver (the CLI passes the catalog), required abilities are added first, on the same scope.
  const added = [];
  for (const r of resolve ? missingRequires : []) {
    const [rid, rscope] = r.split('@');
    const dep = resolve(rid);
    if (!dep) throw new Error(`${id} requires ${r}, which is not in the catalog`);
    const shared = Object.fromEntries(Object.entries(given).filter(([k]) => dep.doc.params?.[k]));
    const sub = add(dep, { ...options, on: rscope, params: shared });
    added.push(...sub.added, sub);
  }
  const still = requires.filter((r) => !readLock(root).installs[r]);
  if (still.length) throw new Error(`${id} requires ${still.join(', ')} — install that first (or add with --with-requires)`);
  if (added.length) {
    // Dependencies may have introduced an incompatible binding or written a component.
    assertCompatible(root, id, doc, params, readLock(root));
    provided = checkComponentTargets(root, id, provided);
  }

  const stateDir = path.dirname(dir);
  try { fs.mkdirSync(stateDir); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!fs.lstatSync(stateDir).isDirectory()) throw new Error('.abilities must be a directory inside the project.');
  }
  try { fs.mkdirSync(dir); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Install directory .abilities/${id} already exists. Inspect it or choose another scope.`);
  }
  fs.mkdirSync(path.join(dir, 'checks'));
  fs.mkdirSync(path.join(dir, 'verify'));
  fs.writeFileSync(path.join(dir, 'ability.yaml'), entry.text); // pinned, byte-for-byte
  const anchors = Object.fromEntries(Object.entries(doc.anchors || {}).map(([k, a]) =>
    [k, Object.fromEntries(Object.entries(a).map(([f, v]) => [f, fill(v, params)]))]));
  for (const f of provided) {
    if (!f.exists) writeFile(path.join(root, f.to), f.text);
    writeFile(path.join(dir, 'base', f.to), f.text); // pristine copy: the merge base for `upgrade`
    anchors[`file:${f.to}`] = { kind: 'file', file: f.to };
  }
  fs.writeFileSync(path.join(dir, 'bindings.yaml'), YAML.stringify({ params, anchors }));

  const tests = {};
  // A package template only fits apps shaped like it; `tests: 'agent'` skips it so the agent writes tests.
  const generated = writeGenerated(dir, templates);
  for (const b of activeBehaviors(doc.behaviors, params)) tests[b.id] = stack ? 'template' : 'agent (pending)';

  const lock = readLock(root); // required abilities may have been added meanwhile
  lock.installs[id] = {
    ability: entry.id,
    version: doc.version,
    source: entry.ref || `${entry.origin}:${entry.id}`,
    ...(entry.spec ? { from: entry.spec, sub: entry.sub } : {}),
    contractHash: sha256(entry.text),
    packageHash: hash,
    baseline: git(root, ['rev-parse', 'HEAD']),
    params,
    requires,
    tests,
    files: Object.fromEntries(provided.map((f) => [f.to, sha256(f.text)])),
    generated,
    proof: null,
    lastVerify: null,
  };
  writeLock(root, lock);
  return { id, dir, params, anchors, stack, requires, added, files: provided.map((f) => f.to), contract: { ...doc, behaviors: activeBehaviors(doc.behaviors, params) } };
}

/** Behaviors with `when: <param>` apply only if that param is set (e.g. relationships only if `related`). */
export function activeBehaviors(behaviors = [], params = {}) {
  return behaviors.filter((b) => !b.when || (params[b.when] !== undefined && params[b.when] !== ''));
}

function safeList(dir) { try { return fs.readdirSync(dir).sort(); } catch { return []; } }
function writeFile(p, text) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }

// Source templates accept only plain names, numbers and paths. Free-form metadata may still
// appear in bindings and prose. Never splice it into JavaScript or check definitions.
function renderTemplate(raw, params, to) {
  return raw.replace(/\{\{\s*(lcfirst:|rel:)?([\w.-]+)\s*\}\}/g, (token, format, key) => {
    if (!Object.hasOwn(params, key)) return token;
    const value = String(params[key]);
    const plain = /^(?:[A-Za-z0-9_$-]+(?:[./][A-Za-z0-9_$-]+)*|\.\/[A-Za-z0-9_$-]+(?:[./][A-Za-z0-9_$-]+)*)$/;
    if (!plain.test(value)) throw new Error(`invalid template parameter ${key}: expected a plain name, number or repository path`);
    if (format === 'rel:') {
      if (!to) throw new Error(`relative template parameter ${key} requires a component path`);
      const rel = path.relative(path.dirname(to), value).split(path.sep).join('/');
      return rel.startsWith('../') ? rel : `./${rel}`;
    }
    return format === 'lcfirst:' ? value.charAt(0).toLowerCase() + value.slice(1) : value;
  });
}

/**
 * `provides: { <stack>: [{ from, to }] }` → [{ to, text }] for the first stack this repo has.
 * `{{rel:param}}` in a file becomes the import path from that file to params[param].
 */
export function providedFiles(entry, params, stacks) {
  const stack = Object.keys(entry.doc.provides || {}).find((s) => s === 'any' || stacks.includes(s));
  if (!stack) return [];
  return entry.doc.provides[stack].map((f) => {
    const to = path.normalize(renderTemplate(f.to, params));
    if (path.isAbsolute(to) || to.startsWith('..')) throw new Error(`${entry.id}: provides target escapes the repo: ${f.to}`);
    return { to: to.split(path.sep).join('/'), text: renderTemplate(readPackageFile(entry, f.from), params, to) };
  });
}

/** Write a package's checks and (for `stack`) test templates into an install dir. */
function generatedFiles(entry, params, stack, stacks = []) {
  // checks/<stack>/ when the package has one for this repo's stack (an ORM changes what a bad read looks like), else checks/.
  const own = stacks.length && fs.existsSync(path.join(entry.dir, 'checks', stacks[0])) ? `checks/${stacks[0]}` : 'checks';
  const generated = [];
  const put = (fromDir, toDir) => {
    for (const f of safeList(path.join(entry.dir, fromDir))) {
      if (!f.endsWith('.tmpl')) continue;
      const text = renderTemplate(readPackageFile(entry, `${fromDir}/${f}`), params);
      const rel = `${toDir}/${f.replace(/\.tmpl$/, '')}`;
      generated.push({ rel, text });
    }
  };
  put(own, 'checks');
  if (stack) put(`verify/${stack}`, 'verify');
  return generated;
}

function writeGenerated(dir, files) {
  return Object.fromEntries(files.map(({ rel, text }) => {
    writeFile(path.join(dir, rel), text);
    return [rel, sha256(text)];
  }));
}

/** Report edits to the pinned contract and the generated tests and checks. */
function editedInstallFiles(inst, lockEntry) {
  const problems = Object.entries(lockEntry.generated || {}).flatMap(([rel, hash]) => {
    let text = null;
    try { text = fs.readFileSync(path.join(inst.dir, rel), 'utf8'); } catch {}
    return text !== null && sha256(text) === hash ? [] : [`${rel} was ${text === null ? 'deleted' : 'edited'}: it came from the package and is pinned; add your own check or test file next to it instead`];
  });
  if (sha256(inst.text) !== lockEntry.contractHash) problems.unshift('ability.yaml was edited; put local changes in overrides.yaml');
  return problems;
}

// ---------- install loading ----------

export function loadInstall(root, id) {
  const dir = installDir(root, id);
  function readDocument(name, optional = false) {
    const file = path.join(dir, name);
    const relative = path.relative(root, file);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (optional && error.code === 'ENOENT') return { value: {} };
      const action = error.code === 'ENOENT' ? 'Restore the missing file from version control or a backup.' : 'Check its read permissions.';
      throw new Error(`Cannot read ${relative} (${error.code}). ${action}`, { cause: error });
    }
    try {
      const value = YAML.parse(text);
      if (value === null && optional) return { value: {} };
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a YAML mapping.');
      return { text, value };
    } catch (error) {
      const line = error.linePos?.[0]?.line;
      throw new Error(`Invalid ${relative}${line ? ' at line ' + line : ''}. Check its YAML or restore a known-good copy.`, { cause: error });
    }
  }
  const { text, value: contract } = readDocument('ability.yaml');
  const { value: bindings } = readDocument('bindings.yaml');
  const { value: overrides } = readDocument('overrides.yaml', true);
  return { id, dir, text, contract, bindings, overrides };
}

// ---------- anchors ----------

function readRel(root, rel) { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } }
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Resolve one anchor against the tree. → { ok, where?, reason? } */
export function resolveAnchor(root, a) {
  switch (a.kind) {
    case 'file':
      return readRel(root, a.file) !== null ? { ok: true, where: a.file } : { ok: false, reason: `file ${a.file} not found` };
    case 'symbol': {
      const src = readRel(root, a.file);
      if (src === null) return { ok: false, reason: `file ${a.file} not found` };
      if (a.name.includes('.')) {
        const [cls, method] = a.name.split('.');
        const c = new RegExp(`class\\s+${esc(cls)}\\b`).exec(src);
        if (!c) return { ok: false, reason: `${a.file} has no class ${cls}` };
        const m = new RegExp(`^\\s*(async\\s+)?${esc(method)}\\s*\\(`, 'm').exec(src.slice(c.index));
        return m ? { ok: true, where: `${a.file}:${lineOf(src, c.index + m.index + m[0].search(/\S/))}` } : { ok: false, reason: `${cls} has no method ${method}` };
      }
      const re = new RegExp(`export\\s+(async\\s+)?(function\\*?|const|let|class)\\s+${esc(a.name)}\\b|export\\s*\\{[^}]*\\b${esc(a.name)}\\b`);
      const m = re.exec(src);
      return m ? { ok: true, where: `${a.file}:${lineOf(src, m.index)}` } : { ok: false, reason: `${a.file} no longer exports ${a.name}` };
    }
    case 'component': {
      // A UI component: a named export, or `export default function Name`.
      const named = resolveAnchor(root, { kind: 'symbol', name: a.name, file: a.file });
      if (named.ok || readRel(root, a.file) === null) return named;
      const src = readRel(root, a.file);
      const m = new RegExp(`export\\s+default\\s+(async\\s+)?(function|class)\\s+${esc(a.name)}\\b|export\\s+default\\s+${esc(a.name)}\\b`).exec(src);
      return m ? { ok: true, where: `${a.file}:${lineOf(src, m.index)}` } : { ok: false, reason: `${a.file} no longer exports component ${a.name}` };
    }
    case 'route': {
      // `route: "DELETE /api/records/:id"`. Next.js app router (app/**/route.*) or a router call (.delete('/path')).
      const [method, url] = String(a.route || '').trim().split(/\s+/);
      if (!method || !url) return { ok: false, reason: `route must be "METHOD /path", got "${a.route}"` };
      const next = url.replace(/^\//, '').replace(/:(\w+)/g, '[$1]');
      const call = new RegExp(`\\.${method.toLowerCase()}\\(\\s*['"\x60]${esc(url)}['"\x60]`);
      const handler = new RegExp(`export\\s+(async\\s+)?(function|const)\\s+${method.toUpperCase()}\\b`);
      for (const f of a.file ? [a.file] : walk(root).filter((x) => /\.(m?js|tsx?|jsx)$/.test(x))) {
        const src = readRel(root, f);
        if (src === null) return { ok: false, reason: `file ${f} not found` };
        const isNext = new RegExp(`(^|/)app/${esc(next)}/route\\.(m?js|ts)$`).test(f);
        const m = (isNext && handler.exec(src)) || call.exec(src);
        if (m) return { ok: true, where: `${f}:${lineOf(src, m.index)}` };
      }
      return { ok: false, reason: `no handler for ${method.toUpperCase()} ${url}${a.file ? ' in ' + a.file : ''}` };
    }
    case 'table': {
      const src = readRel(root, a.file);
      if (src === null) return { ok: false, reason: `file ${a.file} not found` };
      if (isPrisma(a.file)) {
        const pm = prismaModel(src, a.name);
        return pm ? { ok: true, where: `${a.file}:${lineOf(src, pm.index)}` } : { ok: false, reason: `no model ${a.name} in ${a.file}` };
      }
      const m = new RegExp(`export\\s+const\\s+${esc(a.name)}\\s*=\\s*pgTable\\(`).exec(src);
      return m ? { ok: true, where: `${a.file}:${lineOf(src, m.index)}` } : { ok: false, reason: `no pgTable export ${a.name} in ${a.file}` };
    }
    case 'column': {
      const src = readRel(root, a.file);
      if (src === null) return { ok: false, reason: `file ${a.file} not found` };
      if (isPrisma(a.file)) {
        const pm = prismaModel(src, a.table);
        if (!pm) return { ok: false, reason: `model ${a.table} not found` };
        const fm = new RegExp(`^\\s*${esc(a.name)}\\s+\\w`, 'm').exec(pm.body);
        return fm ? { ok: true, where: `${a.file}:${lineOf(src, pm.bodyStart + fm.index + fm[0].search(/\S/))}` } : { ok: false, reason: `${a.table} has no field ${a.name}` };
      }
      const t = new RegExp(`export\\s+const\\s+${esc(a.table)}\\s*=\\s*pgTable\\(`).exec(src);
      if (!t) return { ok: false, reason: `table ${a.table} not found` };
      const start = t.index + t[0].length;
      const end = src.indexOf('pgTable(', start);
      const block = src.slice(start, end > 0 ? end : undefined);
      const m = new RegExp(`\\b${esc(a.name)}\\s*:`).exec(block);
      return m ? { ok: true, where: `${a.file}:${lineOf(src, start + m.index)}` } : { ok: false, reason: `${a.table} has no column ${a.name}` };
    }
    case 'query_on': {
      // ORM reads are checkable; raw SQL that names the table is not — report it as unknown.
      const sqlName = (() => {
        const m = a.file && new RegExp(`export\\s+const\\s+${esc(a.table)}\\s*=\\s*pgTable\\(\\s*['"\x60]([\\w.]+)`).exec(readRel(root, a.file) || '');
        return m ? m[1] : a.table;
      })();
      let n = 0;
      // Prisma: client calls are prisma.<modelInCamelCase>.<op>(); the SQL table is the model name unless @@map says otherwise.
      const prisma = isPrisma(a.file);
      const delegate = a.table[0].toLowerCase() + a.table.slice(1);
      const orm = prisma
        ? new RegExp(`\\.${esc(delegate)}\\.(find\\w+|count|aggregate|groupBy|update\\w*|delete\\w*|upsert)\\(`, 'g')
        : new RegExp(`\\.from\\(\\s*${esc(a.table)}\\s*\\)|\\.query\\.${esc(a.table)}\\.`, 'g');
      const table = prisma ? (/@@map\(\s*"([^"]+)"/.exec(prismaModel(readRel(root, a.file) || '', a.table)?.body || '')?.[1] || a.table) : sqlName;
      for (const f of walk(root).filter((x) => /\.(m?js|tsx?|jsx)$/.test(x))) {
        n += (readRel(root, f) || '').match(orm)?.length || 0;
      }
      const unknown = rawSql(root, table).map((w) => `${w} raw SQL on ${table} — not statically checkable; only behavior tests cover it`);
      return { ok: true, where: `${n} ORM queries on ${a.table}${unknown.length ? `, ${unknown.length} raw SQL` : ''}`, unknown };
    }
    case 'policy': {
      // Meaning of "authorized" comes from the app, not the package. Unbound → unknown, never a pass.
      if (!a.rule || /\{\{/.test(a.rule)) return { ok: true, where: 'not bound', unknown: [`authorization model not bound — set restore_policy (policy doc or 'inline: <rule>'); restore-authorized is checked only against the tests' assumptions`] };
      const enforced = resolveAnchor(root, { kind: 'symbol', name: a.enforced_by, file: a.file });
      if (/^inline:/.test(a.rule)) return enforced.ok ? { ok: true, where: `${a.rule.slice(0, 60)} · enforced by ${enforced.where}` } : { ok: false, reason: `policy enforcer ${a.enforced_by}: ${enforced.reason}` };
      const [doc, section] = a.rule.split('#');
      const text = readRel(root, doc);
      if (text === null) return { ok: false, reason: `policy doc ${doc} not found` };
      if (section && !text.includes(section)) return { ok: false, reason: `policy doc ${doc} has no section "${section}"` };
      return enforced.ok ? { ok: true, where: `${a.rule} · enforced by ${enforced.where}` } : { ok: false, reason: `policy enforcer ${a.enforced_by}: ${enforced.reason}` };
    }
    default:
      return { ok: false, reason: `unknown anchor kind ${a.kind}` };
  }
}
const lineOf = (src, i) => src.slice(0, i).split('\n').length;
const isPrisma = (file) => /\.prisma$/.test(file || '');
function prismaModel(src, name) {
  const m = new RegExp(`^model\\s+${esc(name)}\\s*\\{`, 'm').exec(src);
  if (!m) return null;
  const bodyStart = m.index + m[0].length;
  const end = src.indexOf('\n}', bodyStart);
  return { index: m.index, bodyStart, body: src.slice(bodyStart, end > 0 ? end : undefined) };
}

/** Where raw SQL names a table: Drizzle sql`…`, Prisma $queryRaw`…` / $executeRaw`…`. → ["file:line"] */
export function rawSql(root, table) {
  const out = [];
  const re = new RegExp(`(sql|\\$queryRaw|\\$executeRaw)\x60[^\x60]*\\b(from|join|update|into)\\s+"?${esc(table)}\\b`, 'gi');
  for (const f of walk(root).filter((x) => /\.(m?js|tsx?|jsx)$/.test(x))) {
    const src = readRel(root, f) || '';
    for (let m; (m = re.exec(src));) out.push(`${f}:${lineOf(src, m.index)}`);
  }
  return out;
}

export function bind(root, inst) {
  return Object.entries(inst.bindings.anchors || {}).map(([name, a]) => ({ name, kind: a.kind, ...resolveAnchor(root, a) }));
}

// ---------- files ----------

const SKIP = new Set(['node_modules', '.git', '.abilities', 'dist', 'build', '.next', 'coverage']);
export function walk(root, rel = '') {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (SKIP.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

// ---------- checks ----------

export function loadInstallChecks(inst) {
  const out = [];
  for (const f of safeList(path.join(inst.dir, 'checks'))) {
    if (!/\.ya?ml$/.test(f)) continue;
    const doc = YAML.parse(fs.readFileSync(path.join(inst.dir, 'checks', f), 'utf8'));
    for (const c of doc?.checks || []) out.push({ ...normalizeCheck(c, doc.skill || `ability:${inst.id}`, path.join(inst.dir, 'checks', f)), invariant: c.invariant || null });
  }
  return out;
}

/** Run trusted checks over the repo. `// abilities-ignore <check-id>` on the line or the line above opts out. */
export function runChecks(root, checks) {
  const findings = [];
  for (const rel of walk(root)) {
    const cs = checks.filter((c) => c.files.some((g) => globToRegExp(g).test(rel)));
    if (!cs.length) continue;
    const src = readRel(root, rel);
    if (!src || src.length > 500_000) continue;
    const lines = src.split('\n');
    for (const c of cs) {
      let hits = [];
      try { hits = runCheck(c, src); } catch { continue; }
      for (const h of hits) {
        const near = `${lines[h.line - 2] || ''}\n${lines[h.line - 1] || ''}`;
        if (near.includes(`abilities-ignore ${c.id}`)) continue;
        findings.push({ file: rel, line: h.line, check: c.id, invariant: c.invariant, severity: c.severity, message: c.message, text: h.text });
      }
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

// ---------- behavior tests ----------

// The test runner reports through this reporter instead of TAP text. Test code runs in child
// processes whose stdout/stderr reach the runner only as events, so nothing a test prints, throws
// or names itself can be mistaken for a result line. Captured output is forwarded, capped.
const REPORTER = 'data:text/javascript,' + encodeURIComponent(`
export default async function* (source) {
  let budget = 65536;
  for await (const e of source) {
    const d = e.data || {};
    if (e.type === 'test:pass' || e.type === 'test:fail') {
      const x = d.details && d.details.error, c = x && x.cause;
      yield JSON.stringify({ t: e.type.slice(5), name: d.name, file: d.file, skip: d.skip !== undefined, todo: d.todo !== undefined,
        type: x && x.failureType, code: (c && c.code) || (x && x.code), cname: c && c.name,
        exit: x && x.exitCode !== undefined, msg: String((c && c.message) || (x && x.message) || '').slice(0, 600) }) + '\\n';
    } else if ((e.type === 'test:stdout' || e.type === 'test:stderr') && budget > 0) {
      const m = String(d.message).slice(0, budget); budget -= m.length;
      yield JSON.stringify({ t: 'out', msg: m }) + '\\n';
    }
  }
}`);
const SEVERITY = { fail: 3, error: 2, 'not-run': 1, pass: 0 };

/**
 * Runner output → per-behavior results. A behavior's tests are those named "<id>: …".
 *   pass     every test for it executed and passed
 *   fail     an assertion failed: the code gave a wrong answer
 *   error    a test threw something else, or timed out: it never reached a verdict
 *   not-run  skipped, todo, or its file could not be loaded
 * → { results: Map id → { result, detail }, fileErrors: [basename], output }
 */
function parseRun(raw) {
  const results = new Map();
  const fileErrors = [];
  const lines = [];
  for (const line of raw.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e !== 'object') continue;
    if (e.t === 'out') { lines.push(String(e.msg).trimEnd()); continue; }
    if (e.t !== 'pass' && e.t !== 'fail') continue;
    const name = String(e.name);
    if (e.t === 'fail' && (e.exit || name === e.file)) { fileErrors.push(path.basename(name)); lines.push(`NOT RUN ${path.basename(name)}: file failed to load or exited early`); continue; }
    const id = /^([\w-]+):/.exec(name)?.[1];
    let result, detail = '';
    if (e.skip || e.todo) { result = 'not-run'; detail = e.skip ? 'skipped' : 'todo'; }
    else if (e.t === 'pass') result = 'pass';
    else if (e.code === 'ERR_ASSERTION') { result = 'fail'; detail = String(e.msg).trim().split('\n')[0]; }
    else { result = 'error'; detail = e.type === 'testTimeoutFailure' ? String(e.msg) : `${e.cname || e.code || 'Error'}: ${String(e.msg).trim().split('\n')[0]}`; }
    lines.push(`${result.toUpperCase().padEnd(7)} ${name.split('\n')[0]}${detail ? ` — ${detail}` : ''}`);
    if (!id) continue;
    const prev = results.get(id);
    if (!prev || SEVERITY[result] > SEVERITY[prev.result]) results.set(id, { result, detail });
  }
  return { results, fileErrors, output: lines.join('\n') };
}

const testTimeout = (fallback) => Number(process.env.ABILITIES_TEST_TIMEOUT_MS) || fallback;

/**
 * Run the install's tests with node --test in `cwd` (in a container when `image` is given).
 * → { results, fileErrors, output, error }  — `error` means the run itself did not complete.
 */
export function runTests(cwd, testFiles, { image = null } = {}) {
  if (!testFiles.length) return { results: new Map(), fileErrors: [], output: '' };
  let r;
  if (image) r = runInContainer(image, cwd, testFiles);
  else {
    // ABILITIES_TEST=1 is the test-db convention: the app's db factory (the `db` param) must not open a real database when it is set.
    // A parent `node --test` sets NODE_TEST_CONTEXT, which switches the child to an internal reporter.
    const env = { ...process.env, ABILITIES_TEST: '1' };
    delete env.NODE_TEST_CONTEXT;
    const x = spawnSync(process.execPath, ['--test', `--test-reporter=${REPORTER}`, ...testFiles], { cwd, env, encoding: 'utf8', timeout: testTimeout(180_000), maxBuffer: 32 * 1024 * 1024 });
    r = { raw: (x.stdout || ''), error: x.error ? (x.error.code === 'ETIMEDOUT' ? `timed out after ${testTimeout(180_000) / 1000}s` : x.error.message) : null };
  }
  return { ...parseRun(r.raw), error: r.error };
}

// ---------- sandbox ----------

/** The local image to run tests in (ABILITIES_SANDBOX_IMAGE overrides), by immutable id. Never pulls. → { id, image } | { reason } */
export function sandboxImage(image = process.env.ABILITIES_SANDBOX_IMAGE || 'node:22-bookworm-slim') {
  const r = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], { encoding: 'utf8', timeout: 20_000 });
  if (r.error) return { reason: `docker is not available (${r.error.code || r.error.message})` };
  if (r.status !== 0) return { reason: /No such image/i.test(r.stderr) ? `image ${image} is not present locally (docker pull ${image})` : `docker cannot be used: ${(r.stderr || '').trim().split('\n')[0]}` };
  return { id: r.stdout.trim(), image };
}

// Files whose whole purpose is to hold credentials. They are hidden from sandboxed tests; anything
// else in the tree (source, fixtures, other config) is readable by them.
const SECRET_FILE = /^(\.env(\..*)?|\.npmrc|\.netrc|\.pypirc)$/;
function secretFiles(cwd, rel = '', out = []) {
  let ents = [];
  try { ents = fs.readdirSync(path.join(cwd, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (out.length >= 500) break;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') secretFiles(cwd, r, out); }
    else if (e.isFile() && SECRET_FILE.test(e.name) && !r.includes(',')) out.push(r);
  }
  return out;
}

/**
 * Run the tests in a container that cannot reach the network, cannot write to the repo, runs as
 * nobody with no capabilities, and sees this tree read-only minus .git and credential files.
 * Only /tmp is writable, and it is discarded. Memory, processes, CPU and time are capped.
 */
function runInContainer(imageId, cwd, testFiles) {
  const name = `abilities-verify-${sha256(cwd + process.pid + Date.now()).slice(0, 16)}`;
  const mount = (src, dst) => {
    if (src.includes(',') || dst.includes(',')) throw new Error(`cannot mount a path containing a comma: ${src}`);
    return ['--mount', `type=bind,src=${src},dst=${dst},readonly`];
  };
  const real = fs.realpathSync(cwd);
  const args = ['run', '--rm', '--pull=never', '--name', name, '--label', `abilities.tree=${real}`, '--network=none', '--read-only', '--user=65534:65534',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256', '--cpus=2', '--memory=1g', '--memory-swap', '1g',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=256m,mode=1777', '--env', 'HOME=/tmp', '--env', 'TMPDIR=/tmp', '--env', 'ABILITIES_TEST=1',
    '--workdir=/app', ...mount(real, '/app')];
  // .git holds remotes (sometimes with tokens) and the whole history: tests do not need it.
  const dotGit = fs.lstatSync(path.join(real, '.git'), { throwIfNoEntry: false });
  if (dotGit?.isDirectory()) args.push('--tmpfs', '/app/.git:ro,size=1k');
  else if (dotGit) args.push(...mount('/dev/null', '/app/.git'));
  for (const f of secretFiles(real)) args.push(...mount('/dev/null', `/app/${f}`));
  // A symlinked node_modules points outside the mounted tree; mount what it points to in its place —
  // but only a directory that is itself a node_modules, so a link cannot open an arbitrary host folder.
  const nm = path.join(real, 'node_modules');
  if (fs.lstatSync(nm, { throwIfNoEntry: false })?.isSymbolicLink()) {
    let target = null;
    try { target = fs.realpathSync(nm); } catch {}
    args.push(...(target && path.basename(target) === 'node_modules' ? mount(target, '/app/node_modules') : mount('/dev/null', '/app/node_modules')));
  }
  const rel = testFiles.map((f) => path.relative(cwd, f).split(path.sep).join('/'));
  const ms = testTimeout(240_000);
  try {
    const r = spawnSync('docker', [...args, '--entrypoint', 'node', imageId, '--test', `--test-reporter=${REPORTER}`, ...rel], { encoding: 'utf8', timeout: ms, maxBuffer: 32 * 1024 * 1024 });
    // 125 = docker itself failed (e.g. the daemon cannot see this path): the tests never started.
    const error = r.error ? (r.error.code === 'ETIMEDOUT' ? `timed out after ${ms / 1000}s` : r.error.message)
      : r.status === 125 ? `container could not start: ${(r.stderr || '').trim().split('\n').pop()}` : null;
    return { raw: r.stdout || '', error };
  } finally {
    // A timed-out client can leave its container running: remove only the one this call named.
    spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8', timeout: 20_000 });
  }
}

const DEP_MANIFESTS = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];
const depManifests = (dir) => sha256(DEP_MANIFESTS.map((f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } }).join('\0'));

const testFilesOf = (inst) => safeList(path.join(inst.dir, 'verify')).filter((f) => /\.test\.m?js$/.test(f)).map((f) => path.join(inst.dir, 'verify', f));

/**
 * Trust rule for tests: run them on the baseline tree (before install).
 * `adds` behaviors must FAIL there; `preserves` behaviors must PASS there.
 */
export function prove(root, inst, baseline, { image = null } = {}) {
  if (!baseline) return { ok: false, reason: 'no baseline commit recorded (repo had no commits at add time)', rows: [] };
  if (!/^[0-9a-f]{7,64}$/.test(baseline)) return { ok: false, reason: 'the baseline in abilities.lock is not a commit id; refusing to pass it to git', rows: [] };
  // In a container the tree must be somewhere the Docker daemon can see; the repo is, the OS temp dir may not be.
  const tmpBase = image ? path.join(root, '.abilities', '.tmp') : os.tmpdir();
  fs.mkdirSync(tmpBase, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(tmpBase, 'abilities-baseline-'));
  const tmp = path.join(scratch, 'tree');
  try {
    // Check Git separately: some tar implementations accept an empty stream as a valid archive.
    const archive = path.join(scratch, 'baseline.tar');
    const commit = baseline + '^{commit}';
    const packed = spawnSync('git', ['archive', '--format=tar', '--output', archive, commit], { cwd: root, encoding: 'utf8' });
    if (packed.status !== 0) {
      if (!packed.error && git(root, ['cat-file', '-e', commit]) === null) {
        return { ok: false, reason: `Baseline commit ${baseline} is unavailable in this checkout. Fetch the history containing it (in a shallow clone, run git fetch --unshallow), then rerun verification.`, rows: [] };
      }
      return { ok: false, reason: `Cannot archive baseline ${baseline}: ${packed.error?.message || packed.stderr.trim()}`, rows: [] };
    }
    fs.mkdirSync(tmp);
    const extracted = spawnSync('tar', ['-xf', archive, '-C', tmp], { cwd: root, encoding: 'utf8' });
    if (extracted.status !== 0) return { ok: false, reason: `Cannot extract baseline ${baseline}: ${extracted.error?.message || extracted.stderr.trim()}`, rows: [] };
    fs.unlinkSync(archive);
    // Baseline dependencies are never resolved independently: HEAD's node_modules is reused.
    // That is only sound when the dependency manifests are unchanged since the baseline; otherwise say so.
    let deps = 'none';
    if (fs.existsSync(path.join(root, 'node_modules'))) {
      fs.symlinkSync(fs.realpathSync(path.join(root, 'node_modules')), path.join(tmp, 'node_modules'));
      deps = depManifests(root) === depManifests(tmp) ? 'head-same-manifests' : 'head-unverified';
    }
    const rel = path.relative(root, inst.dir);
    // Copy the whole verify/ folder: tests may import helpers or fixtures next to them.
    fs.cpSync(path.join(inst.dir, 'verify'), path.join(tmp, rel, 'verify'), { recursive: true });
    const files = testFilesOf(inst).map((f) => path.join(tmp, rel, 'verify', path.basename(f)));
    const { results, error } = runTests(tmp, files, { image });
    if (error) return { ok: false, reason: `test proof did not complete: ${error}`, rows: [] };
    const rows = enabledBehaviors(inst).map((b) => {
      // A test that did not execute on the baseline (load crash, timeout, no such test) proves nothing.
      // `error` (e.g. the module the install adds does not exist yet) still shows the test executed and did not pass.
      const before = results.get(b.id)?.result || 'not-run';
      const ok = b.kind === 'preserves' ? before === 'pass' : before === 'fail' || before === 'error';
      return { behavior: b.id, kind: b.kind || 'adds', before, ok };
    });
    return { ok: rows.every((r) => r.ok), rows, deps, baseline };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    if (image) try { fs.rmdirSync(tmpBase); } catch { /* another verify is using it */ }
  }
}

// ---------- overrides ----------

function disabled(inst) {
  const d = new Set(inst.overrides.disable || []);
  const reasons = inst.overrides.reasons || {};
  const errors = [...d].filter((id) => !reasons[id]).map((id) => `override disables ${id} without a reason`);
  return { set: d, errors };
}
const enabledBehaviors = (inst) => activeBehaviors(inst.contract.behaviors, inst.bindings.params).filter((b) => !disabled(inst).set.has(b.id));
const enabledInvariants = (inst) => (inst.contract.invariants || []).filter((i) => !disabled(inst).set.has(i.id));

// ---------- verify ----------

/**
 * Full verification of one install. Never calls a model.
 * → { id, ok, problems[], anchors[], findings[], behaviors[], proof }
 */
export function verify(root, id, { doProve = false, sandbox = 'auto', includeTestOutput = false, _seen = new Map() } = {}) {
  if (_seen.has(id)) return _seen.get(id);
  const lock = readLock(root);
  const entry = lock.installs[id];
  if (!entry) throw new Error(`not installed: ${id}`);
  const inst = loadInstall(root, id);
  const problems = [];

  problems.push(...disabled(inst).errors, ...editedInstallFiles(inst, entry));

  const anchors = bind(root, inst);
  for (const a of anchors) if (!a.ok) problems.push(`drift: anchor ${a.name} — ${a.reason}`);
  const unknowns = anchors.flatMap((a) => a.unknown || []);

  // Composition: obligations of required abilities must still hold.
  const requires = (entry.requires || []).map((rid) => {
    if (!lock.installs[rid]) { problems.push(`requires ${rid}, which is not installed`); return { id: rid, ok: false }; }
    const r = verify(root, rid, { doProve, sandbox, _seen });
    if (!r.ok) problems.push(`requires ${rid}, which fails: ${r.problems[0]}`);
    // What a required ability cannot check is not checked for this one either.
    for (const u of r.unknowns) unknowns.push(`via ${rid}: ${u}`);
    return { id: rid, ok: r.ok, state: r.state };
  });

  const all = loadInstallChecks(inst);
  const trusted = all.filter((c) => validateCheck(c).ok);
  for (const c of all) if (!trusted.includes(c)) problems.push(`check ${c.id} rejected: ${validateCheck(c).reason}`);
  const active = trusted.filter((c) => !disabled(inst).set.has(c.invariant));
  for (const inv of enabledInvariants(inst)) {
    if (!active.some((c) => c.invariant === inv.id)) problems.push(`invariant ${inv.id} has no trusted check`);
  }
  const findings = runChecks(root, active);
  for (const f of findings) problems.push(`${f.file}:${f.line} ${f.check}: ${f.message}`);

  // Tests are code from the package. One fetched from git runs in a container unless the user says
  // otherwise (sandbox: false); `sandbox: true` does the same for any install.
  const wantBox = sandbox === true || (sandbox === 'auto' && !!entry.from);
  const box = wantBox ? sandboxImage() : null;
  let ran = !wantBox ? 'host' : box.id ? 'container' : 'not-run';
  if (ran === 'not-run') problems.push(`tests not run: ${id} ${entry.from ? 'comes from git, so its tests run in a container, and ' : 'was asked to run in a container, and '}${box.reason}. To run them on this machine instead, review them and pass --no-sandbox`);
  const { results, fileErrors = [], output, error: runError } = ran === 'not-run' ? { results: new Map(), output: '' } : runTests(root, testFilesOf(inst), { image: box?.id });
  if (runError) { ran = 'not-run'; problems.push(`tests did not complete: ${runError}`); }
  const behaviors = enabledBehaviors(inst).map((b) => ({ id: b.id, kind: b.kind || 'adds', result: ran === 'not-run' ? 'not-run' : results.get(b.id)?.result || (fileErrors.length ? 'not-run' : 'missing') }));
  for (const b of behaviors) {
    const detail = results.get(b.id)?.detail;
    // Four different things: wrong answer, no verdict, never executed, no test at all.
    if (b.result === 'not-run') { if (ran !== 'not-run') problems.push(`behavior ${b.id}: test did not run (${detail || `its file ${fileErrors.join(', ')} failed to load or exited early; see the test output`})`); continue; }
    if (b.result === 'error') { problems.push(`behavior ${b.id}: test errored before reaching a verdict (${detail})`); continue; }
    if (b.result === 'missing') problems.push(`behavior ${b.id} has no test (name a test "${b.id}: …" in ${path.relative(root, inst.dir)}/verify/)`);
    else if (b.result === 'fail') problems.push(`behavior ${b.id} test fails`);
  }

  // Older proofs did not establish that Git successfully archived the recorded commit.
  let proof = entry.baseline && entry.proof?.baseline === entry.baseline ? entry.proof : null;
  // A stored proof without `deps` predates the not-run rule and may be falsely proven: redo it.
  if (ran !== 'not-run' && (doProve || !proof || !proof.deps || proof.testsHash !== testsHash(inst))) {
    proof = { ...prove(root, inst, entry.baseline, { image: box?.id }), testsHash: testsHash(inst), at: new Date().toISOString() };
  }
  if (ran === 'not-run') proof = proof || { ok: false, rows: [], reason: 'test proof not run (no container)' };
  if (!proof.ok && ran !== 'not-run') {
    problems.push(proof.reason || 'test proof failed: ' + proof.rows.filter((r) => !r.ok)
      .map((r) => `${r.behavior} (${r.kind}) ${r.before === 'pass' ? 'already passes' : r.before === 'not-run' ? 'did not run' : r.before === 'error' ? 'errors' : 'fails'} before install`).join('; '));
  }
  if (proof.deps === 'head-unverified') unknowns.push('baseline dependencies not resolved independently — package manifests changed since the baseline, the proof ran against HEAD node_modules');

  const ok = problems.length === 0;
  // Unknowns never count as passing: the overall state says so, and --strict turns them into failure.
  const state = !ok ? 'fail' : unknowns.length ? 'pass-with-unknowns' : 'pass';
  const fresh = readLock(root); // a required verify may have written the lock meanwhile
  fresh.installs[id] = { ...fresh.installs[id], proof, lastVerify: { at: new Date().toISOString(), ok, state, tests: ran, ...(ran === 'container' ? { image: box.id } : {}), unknowns: unknowns.length, head: git(root, ['rev-parse', 'HEAD']) } };
  writeLock(root, fresh);
  const result = { id, ok, state, tests: ran === 'container' ? `container (${box.image}, no network, read-only tree)` : ran, ...(ran === 'container' ? { sandbox: { image: box.id, tag: box.image } } : {}), problems, unknowns, requires, anchors, findings, behaviors, proof, testOutput: !ok || includeTestOutput ? output : '' };
  _seen.set(id, result);
  return result;
}

const testsHash = (inst) => sha256(testFilesOf(inst).map((f) => fs.readFileSync(f, 'utf8')).join('\0'));

// ---------- status / remove ----------

/** Cheap state per install (no tests): installed | drifted | broken | unverified. */
export function status(root, selected) {
  const { installs } = readLock(root);
  const ids = selected === undefined ? Object.keys(installs) : [selected];
  return ids.map((id) => {
    const entry = installs[id];
    if (!entry) throw new Error(`No install matches "${id}". Run exoskill status to see installed IDs.`);
    try {
      return installStatus(root, id, entry);
    } catch (error) {
      const problem = error.path ? `${path.relative(root, error.path)} (${error.code})` : error.message;
      return { id, state: 'broken', detail: [`Cannot inspect install: ${problem}`], lastVerify: entry.lastVerify };
    }
  });
}

function installStatus(root, id, entry) {
  const inst = loadInstall(root, id);
  const anchors = bind(root, inst).filter(a => !a.ok);
  const overrides = disabled(inst);
  const checks = loadInstallChecks(inst).filter(c => validateCheck(c).ok && !overrides.set.has(c.invariant));
  const findings = runChecks(root, checks);
  const detail = [
    ...editedInstallFiles(inst, entry),
    ...overrides.errors,
    ...anchors.map(a => `anchor ${a.name}: ${a.reason}`),
    ...findings.map(f => `${f.file}:${f.line} ${f.check}`),
  ];
  const last = entry.lastVerify;
  const currentProof = Boolean(entry.baseline && entry.proof?.baseline === entry.baseline);
  let state = 'unverified';
  if (detail.length) state = 'drifted';
  else if (last && !last.ok) state = 'broken';
  else if (last && currentProof) state = last.unknowns ? 'installed (with unknowns)' : 'installed';
  return { id, state, detail, lastVerify: last };
}

// ---------- upgrade ----------

/** Installs whose package has a different contract than the one pinned. `find(lockEntry)` → catalog entry or null. */
export function outdated(root, find) {
  return Object.entries(readLock(root).installs).flatMap(([id, e]) => {
    const entry = find(e);
    return entry && sha256(entry.text) !== e.contractHash ? [{ id, from: e.version, to: entry.doc.version }] : [];
  });
}

/** What `add` would write for this package, without writing it. */
export function preview(entry, options) {
  const { root } = options;
  const { params, files, templates, hash, missingRequires } = planAdd(entry, options);
  const paths = templates.map((file) => file.rel);
  return {
    id: entry.id, version: entry.doc.version, packageHash: hash, params, files,
    tests: paths.filter((name) => name.startsWith('verify/')),
    checks: paths.filter((name) => name.startsWith('checks/')),
    missingRequires,
    hasBaseline: Boolean(git(root, ['rev-parse', '--verify', 'HEAD'])),
  };
}

/**
 * Move an install to a newer package version. The contract, checks and template tests are replaced;
 * component files are merged three ways (package-then / yours / package-now), so local edits survive.
 */
export function upgrade(root, id, entry) {
  const { lock } = loadLock(root, true);
  const e = lock.installs[id];
  if (!e) throw new Error(`not installed: ${id}`);
  if (entry.id !== e.ability) throw new Error(`${id} is ${e.ability}, not ${entry.id}`);
  if (sha256(entry.text) === e.contractHash) return { id, upToDate: true, version: e.version };
  const inst = loadInstall(root, id);
  const doc = entry.doc;
  const { params, missing } = resolveParams(doc.params, e.params);
  if (missing.length) throw new Error(`version ${doc.version} needs new params: ${missing.join(', ')} (pass --param k=v)`);
  assertCompatible(root, id, doc, params, lock);
  const stacks = detectStacks(root);

  // Only installs that took the component get component updates; a freehand install stays freehand.
  const had = Object.keys(e.files || {});
  const provided = had.length ? providedFiles(entry, params, stacks) : [];
  const components = provided.map((file) => {
    // A file below a replaced directory can be an intentional local deletion.
    safeTarget(root, file.to, entry.id, { allowBlockedParent: true });
    const base = readRel(path.join(inst.dir, 'base'), file.to);
    const cur = readRel(root, file.to);
    if (cur === null && base === null) safeTarget(root, file.to, entry.id);
    return { ...file, base, cur };
  });
  const fromTemplate = Object.values(e.tests || {}).includes('template');
  const stack = fromTemplate ? [...stacks, 'any'].find((s) => fs.existsSync(path.join(entry.dir, 'verify', s))) : null;
  const templates = generatedFiles(entry, params, stack, stacks);
  const hash = packageHash(entry);
  const files = components.map((f) => {
    const abs = path.join(root, f.to);
    const basePath = path.join(inst.dir, 'base', f.to);
    const { cur, base } = f;
    let state = 'unchanged';
    if (cur === null) state = base === null ? 'added' : 'deleted locally — not restored';
    else if (cur === f.text) state = 'unchanged';
    else if (base === null) state = 'conflict: file exists and is not from this package';
    else if (cur === base) state = 'updated';
    else if (f.text !== base) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-merge-'));
      try {
        fs.writeFileSync(path.join(tmp, 'new'), f.text);
        const r = spawnSync('git', ['merge-file', '-p', '-L', 'yours', '-L', `${entry.id}@${e.version}`, '-L', `${entry.id}@${doc.version}`, abs, basePath, path.join(tmp, 'new')], { encoding: 'utf8' });
        if (r.status < 0 || r.status > 127 || r.status === null) throw new Error(`git merge-file failed on ${f.to}: ${r.stderr}`);
        fs.writeFileSync(abs, r.stdout);
        state = r.status === 0 ? 'merged' : `conflict: ${r.status} region(s) marked in the file`;
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    if (state === 'added' || state === 'updated') writeFile(abs, f.text);
    writeFile(basePath, f.text);
    return { to: f.to, state };
  });
  for (const to of had.filter((t) => !provided.some((f) => f.to === t))) files.push({ to, state: 'no longer provided — left in place' });

  fs.writeFileSync(path.join(inst.dir, 'ability.yaml'), entry.text);
  const anchors = Object.fromEntries(Object.entries(doc.anchors || {}).map(([k, a]) =>
    [k, Object.fromEntries(Object.entries(a).map(([f, v]) => [f, fill(v, params)]))]));
  for (const f of provided) anchors[`file:${f.to}`] = { kind: 'file', file: f.to };
  fs.writeFileSync(path.join(inst.dir, 'bindings.yaml'), YAML.stringify({ params, anchors }));
  const generated = writeGenerated(inst.dir, templates);

  const now = activeBehaviors(doc.behaviors, params).map((b) => b.id);
  const before = Object.keys(e.tests || {});
  const tests = Object.fromEntries(now.map((b) => [b, stack ? 'template' : e.tests?.[b] || 'agent (pending)']));
  // Overrides are re-applied; one that points at an id the new version removed is reported, never dropped silently.
  const ids = new Set([...(doc.behaviors || []), ...(doc.invariants || [])].map((x) => x.id));
  const staleOverrides = [...new Set([...(inst.overrides.disable || []), ...Object.keys(inst.overrides.reasons || {})])].filter((x) => !ids.has(x));

  lock.installs[id] = {
    ...e, version: doc.version, contractHash: sha256(entry.text), packageHash: hash, source: entry.ref || e.source, params,
    requires: (doc.requires?.abilities || []).map((r) => fill(r, params)), tests,
    files: Object.fromEntries(provided.map((f) => [f.to, sha256(f.text)])), generated, proof: null, lastVerify: null,
  };
  writeLock(root, lock);
  return {
    id, upToDate: false, from: e.version, to: doc.version, files, staleOverrides,
    addedBehaviors: now.filter((b) => !before.includes(b)), removedBehaviors: before.filter((b) => !now.includes(b)),
    conflicts: files.filter((f) => f.state.startsWith('conflict')).length,
  };
}

// ---------- capture ----------

/**
 * Draft a package from what changed since `base`: new files become the component, new tests become
 * the test template, exports added to existing files become anchors. A draft: a person or agent
 * still writes the summary and each behavior's `says`.
 */
export function capture(root, name, { base = 'HEAD', params = {}, outDir = path.join(root, 'abilities-catalog') } = {}) {
  if (!/^[a-z][a-z0-9-]*$/.test(name || '')) throw new Error('capture needs a package name like audit-log');
  if (!/^[A-Za-z0-9][\w./~^@{}-]*$/.test(base)) throw new Error(`invalid base ref "${base}"`);
  const dir = path.join(outDir, name);
  if (fs.existsSync(dir)) throw new Error(`${path.relative(root, dir)} already exists`);
  const skip = (f) => /^(\.abilities|abilities-catalog)\/|^abilities\.lock$/.test(f);
  const status = git(root, ['diff', '--name-status', '--no-renames', base]);
  if (status === null) throw new Error(`cannot diff against ${base}`);
  const rows = status.split('\n').filter(Boolean).map((l) => l.split('\t'));
  const added = [...rows.filter(([st]) => st === 'A').map(([, f]) => f), ...(git(root, ['ls-files', '--others', '--exclude-standard']) || '').split('\n').filter(Boolean)].filter((f) => !skip(f));
  const modified = rows.filter(([st]) => st === 'M').map(([, f]) => f).filter((f) => !skip(f));
  if (!added.length && !modified.length) throw new Error(`nothing changed since ${base}`);

  // Turn this repo's concrete names back into params: --param table=records makes "records" → {{table}}.
  const generalize = (text) => Object.entries(params).reduce((t, [k, v]) => t.replace(new RegExp(`\\b${esc(v)}\\b`, 'g'), `{{${k}}}`), text);
  const stack = detectStacks(root)[0] || 'any';
  const isTest = (f) => /\.test\.m?js$/.test(f);
  const behaviors = [];
  const warnings = [];
  const provides = [];
  for (const f of added) {
    const text = readRel(root, f);
    if (text === null) continue;
    if (isTest(f)) {
      for (const m of text.matchAll(/\btest\(\s*['"\x60]([\w-]+):\s*([^'"\x60]*)/g)) behaviors.push({ id: m[1], kind: 'adds', says: m[2].trim() || 'TODO' });
      if (/from\s+['"]\.\.?\//.test(text)) warnings.push(`${f} imports by relative path; tests run from .abilities/<install>/verify/, so load app modules from the repo root (see catalog/undo-delete/verify)`);
      writeFile(path.join(dir, 'verify', stack, path.basename(f) + '.tmpl'), generalize(text));
    } else {
      writeFile(path.join(dir, 'files', f + '.tmpl'), generalize(text));
      provides.push({ from: `files/${f}.tmpl`, to: generalize(f) });
    }
  }
  const anchors = {};
  for (const f of modified) {
    const diff = git(root, ['diff', '-U0', base, '--', f]) || '';
    for (const m of diff.matchAll(/^\+\s*export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/gm)) anchors[m[1]] = { kind: 'symbol', name: generalize(m[1]), file: generalize(f) };
  }
  if (!behaviors.length) warnings.push('no tests named "<behavior-id>: …" were added; write behaviors and tests before publishing');
  const keys = Object.keys(params);
  const doc = {
    ability: name,
    version: '0.1.0',
    kind: 'code',
    summary: 'TODO: one sentence saying what this gives the app',
    ...(stack !== 'any' ? { requires: { stack: { any: [stack] } } } : {}),
    ...(keys.length ? { params: Object.fromEntries(keys.map((k, i) => [k, i === 0 ? { required: true } : { default: params[k] }])) } : {}),
    behaviors,
    anchors,
    ...(provides.length ? { provides: { [stack]: provides } } : {}),
  };
  writeFile(path.join(dir, 'ability.yaml'), YAML.stringify(doc));
  return { dir, name, stack, files: provides.map((p) => p.to), tests: added.filter(isTest), behaviors: behaviors.map((b) => b.id), anchors: Object.keys(anchors), modified, warnings };
}

export function remove(root, id) {
  const { lock } = loadLock(root, true);
  const record = lock.installs[id];
  if (!record) throw new Error(`not installed: ${id}`);
  const dir = installDir(root, id);
  const detached = path.join(path.dirname(dir), '.removing-' + randomUUID());
  let moved = false;
  try {
    fs.renameSync(dir, detached);
    moved = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const keptFiles = (cause) => new Error(
    `Could not finish removing ${id}. Inspect the previous install files at ${path.relative(root, detached)}.`,
    { cause },
  );
  function restoreDirectory(error) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })) throw keptFiles(error);
    try { fs.renameSync(detached, dir); }
    catch (restoreError) { throw keptFiles(restoreError); }
  }

  delete lock.installs[id];
  try { writeLock(root, lock); }
  catch (error) {
    if (moved) restoreDirectory(error);
    throw error;
  }
  if (!moved) return;

  // A new install can now own the original path. Only clean up the directory we detached.
  try { fs.rmSync(detached, { recursive: true, force: true }); }
  catch (error) {
    const fresh = readLock(root);
    if (Object.hasOwn(fresh.installs, id)) throw keptFiles(error);
    restoreDirectory(error);
    fresh.installs[id] = record;
    writeLock(root, fresh);
    throw error;
  }
}
