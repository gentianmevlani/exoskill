// Catalog: what can be added. Two kinds share one list:
//   agent — a tool installed into the agent harness (skill, plugin, MCP, CLI): caveman, headroom, taste…
//   code  — a capability installed into this repo and verified on every change: undo-delete…
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function catalogDirs(cwd = process.cwd(), home = os.homedir()) {
  // Order = precedence. A repo's own catalog comes last so a cloned repo can never shadow
  // a shipped or user entry (and its agent-kind entries are never installed, see cli).
  return [
    { dir: path.join(home, '.abilities', 'catalog'), origin: 'user' },
    { dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' },
    { dir: path.join(cwd, 'abilities-catalog'), origin: 'project' },
  ];
}

/** Earlier dirs win on id clashes. */
export function loadCatalog(dirs = catalogDirs()) {
  const out = new Map();
  for (const { dir, origin } of dirs) {
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names.sort()) {
      const p = path.join(dir, n);
      let file = null;
      if (/\.ya?ml$/.test(n)) file = p;
      else if (fs.existsSync(path.join(p, 'ability.yaml'))) file = path.join(p, 'ability.yaml');
      if (!file) continue;
      const e = loadEntry(file, origin);
      if (e && !out.has(e.id)) out.set(e.id, e);
    }
  }
  return [...out.values()];
}

export function loadEntry(file, origin) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const doc = YAML.parse(text);
    if (!doc?.ability) return null;
    return {
      id: doc.ability,
      origin,
      kind: doc.kind === 'code' ? 'code' : 'agent',
      summary: doc.summary || '',
      tags: doc.tags || [],
      source: doc.source || null,
      dir: file.endsWith('ability.yaml') ? path.dirname(file) : null,
      file,
      text,
      doc,
    };
  } catch { return null; /* skip unreadable entry */ }
}

export const isGitSpec = (s) => /^(github:|git\+|https?:\/\/|ssh:\/\/|file:\/\/)/.test(s || '');

/**
 * A package straight from git, no registry: `github:owner/repo[/sub/dir][#branch-or-tag]`, or a git
 * URL with an optional `#ref` (subdirectory via `sub`). Cloned shallow into ~/.abilities/cache.
 * Fetching runs no package code; the returned entry records the exact commit.
 */
export function fetchPackage(spec, { home = os.homedir(), sub = '' } = {}) {
  let [url, ref] = String(spec).replace(/^git\+/, '').split('#');
  // Only transports that cannot run a command on this machine; git's ext:: and fd:: can.
  if (!/^(github:|https:\/\/|ssh:\/\/|file:\/\/)/.test(url)) throw new Error(`unsupported package source "${spec}" (use github:owner/repo[/dir], https://, ssh:// or file://)`);
  if (ref !== undefined && !/^[A-Za-z0-9][\w./-]*$/.test(ref)) throw new Error(`invalid branch or tag in "${spec}"`);
  const gh = /^github:([\w.-]+\/[\w.-]+)(?:\/(.+))?$/.exec(url);
  if (gh) { url = `https://github.com/${gh[1]}.git`; sub = gh[2] || sub; }
  const dir = path.join(home, '.abilities', 'cache', sha256(spec + '\0' + sub).slice(0, 16));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const c = spawnSync('git', ['clone', '-q', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', url, dir], { encoding: 'utf8', env });
  if (c.status !== 0) throw new Error(`cannot fetch ${spec}: ${(c.stderr || '').trim()}`);
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const pkg = path.resolve(dir, sub);
  if (pkg !== dir && !pkg.startsWith(dir + path.sep)) throw new Error(`package path escapes the repository: ${sub}`);
  if (fs.realpathSync(pkg) !== path.resolve(fs.realpathSync(dir), sub)) throw new Error(`package path ${sub} passes through a symlink`);
  const e = fs.lstatSync(path.join(pkg, 'ability.yaml'), { throwIfNoEntry: false })?.isFile() ? loadEntry(path.join(pkg, 'ability.yaml'), 'git') : null;
  if (!e) throw new Error(`no ability.yaml at ${sub || '.'} in ${url}`);
  return { ...e, spec, sub, commit, ref: `${url}#${commit}${sub ? ':' + sub : ''}` };
}

/**
 * Absolute path of a file inside a package, refusing symlinks anywhere on the way: a package comes
 * from git, and a link to ~/.aws/credentials would otherwise be read and copied into the repo.
 */
export function packagePath(entry, rel) {
  const base = fs.realpathSync(entry.dir);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error(`${entry.id}: package path escapes the package: ${rel}`);
  let real;
  try { real = fs.realpathSync(abs); } catch { throw new Error(`${entry.id}: package file not found: ${rel}`); }
  if (real !== abs) throw new Error(`${entry.id}: package file ${rel} is or passes through a symlink; refusing to follow it`);
  return abs;
}
export const readPackageFile = (entry, rel) => fs.readFileSync(packagePath(entry, rel), 'utf8');

/** Ids and scopes become directory names under .abilities/: no separators, no "..". */
export const validName = (s) => typeof s === 'string' && /^[A-Za-z0-9][\w.-]{0,99}$/.test(s) && !s.includes('..');

/** One hash over every file of a package (path + bytes), so a package can be pinned as a whole. */
export function packageHash(entry) {
  if (!entry.dir) return sha256(entry.text);
  const files = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(entry.dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) throw new Error(`${entry.id}: package file ${r} is a symlink; refusing to follow it`);
      if (e.isDirectory()) walk(r); else if (e.isFile()) files.push(r);
    }
  };
  walk('');
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(f).update('\0').update(fs.readFileSync(path.join(entry.dir, f))).update('\0');
  return h.digest('hex');
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Replace {{name}} with params[name]. Unknown names are left in place.
 * {{lcfirst:name}} lowercases the first letter (Prisma model Record → client delegate record).
 */
export function fill(str, params) {
  return String(str).replace(/\{\{\s*(lcfirst:)?([\w.-]+)\s*\}\}/g, (m, lc, k) => {
    if (!Object.hasOwn(params, k) || params[k] === undefined) return m;
    const v = String(params[k]);
    return lc ? v.charAt(0).toLowerCase() + v.slice(1) : v;
  });
}

/** Resolve package params: defaults (which may reference other params) + given values. */
export function resolveParams(spec = {}, given = {}) {
  const defaults = Object.fromEntries(Object.entries(spec).filter(([, v]) => v?.default !== undefined).map(([k, v]) => [k, v.default]));
  const p = { ...defaults, ...given };
  for (let i = 0; i < 5; i++) for (const k of Object.keys(p)) p[k] = fill(p[k], p);
  const missing = Object.entries(spec).filter(([k, v]) => v?.required && (p[k] === undefined || p[k] === '')).map(([k]) => k);
  return { params: p, missing };
}
