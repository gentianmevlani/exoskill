// Checks: skill rules turned into code checks that run on real files.
//
// A check file (checks/<name>.yaml):
//   skill: ecc:react-performance
//   checks:
//     - id: async-sequential-await
//       language: tsx                 # ast-grep language (tsx, typescript, javascript, python, go, rust, …)
//       files: ["**/*.{ts,tsx}"]      # optional; defaults from language
//       severity: warn                # info | warn | error
//       message: Independent awaits run one after another. Use Promise.all.
//       rule: { kind: …, has: … }     # ast-grep rule object   (or)
//       regex: "…"                    # line-level regex fallback
//       examples: { bad: "…", good: "…" }   # required: proves the check is real
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { resolveOptional, missingMessage } from './optional-deps.js';
import { globToRegExp } from './route.js';

// @ast-grep/napi is an optional peer (a ~40 MB native binary); load it lazily so routing and
// regex checks still work without it. AST checks then fail validation with an install hint.
let napi = null;
function astGrep() {
  if (napi === null) {
    const found = resolveOptional('@ast-grep/napi');
    try { napi = found ? found.require('@ast-grep/napi') : false; } catch { napi = false; }
  }
  return napi || null;
}

const LANG = {
  tsx: 'Tsx', typescript: 'TypeScript', ts: 'TypeScript', javascript: 'JavaScript', js: 'JavaScript', jsx: 'Tsx',
  python: 'Python', py: 'Python', go: 'Go', rust: 'Rust', java: 'Java', kotlin: 'Kotlin', swift: 'Swift',
  ruby: 'Ruby', php: 'Php', c: 'C', cpp: 'Cpp', csharp: 'CSharp', css: 'Css', html: 'Html', bash: 'Bash',
  lua: 'Lua', scala: 'Scala', elixir: 'Elixir', haskell: 'Haskell', sql: 'Sql', yaml: 'Yaml', json: 'Json',
};
const DEFAULT_FILES = {
  Tsx: ['**/*.{tsx,jsx,ts,js}'], TypeScript: ['**/*.{ts,mts,cts}'], JavaScript: ['**/*.{js,mjs,cjs,jsx}'],
  Python: ['**/*.py'], Go: ['**/*.go'], Rust: ['**/*.rs'], Java: ['**/*.java'], Kotlin: ['**/*.{kt,kts}'],
  Swift: ['**/*.swift'], Ruby: ['**/*.rb'], Php: ['**/*.php'], C: ['**/*.{c,h}'], Cpp: ['**/*.{cc,cpp,hpp,h}'],
  CSharp: ['**/*.cs'], Css: ['**/*.css'], Html: ['**/*.html'], Bash: ['**/*.sh'], Sql: ['**/*.sql'],
};

export function normalizeCheck(c, skill, source) {
  const lang = LANG[String(c.language || '').toLowerCase()] || null;
  return {
    id: String(c.id || 'unnamed'),
    skill,
    source,
    lang,
    files: [].concat(c.files || (lang && DEFAULT_FILES[lang]) || []),
    severity: ['info', 'warn', 'error'].includes(c.severity) ? c.severity : 'warn',
    message: String(c.message || c.id || ''),
    rule: c.rule && typeof c.rule === 'object' ? c.rule : null,
    regex: typeof c.regex === 'string' ? c.regex : null,
    examples: c.examples || {},
  };
}

export function loadCheckFiles(dirs) {
  const out = [];
  for (const dir of dirs) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!/\.ya?ml$/.test(f)) continue;
      const source = path.join(dir, f);
      try {
        const doc = YAML.parse(fs.readFileSync(source, 'utf8'));
        if (!doc?.skill || !Array.isArray(doc.checks)) continue;
        for (const c of doc.checks) out.push(normalizeCheck(c, doc.skill, source));
      } catch { /* skip bad file */ }
    }
  }
  return out;
}

/** Run one check over source text. Returns [{ line, col, text }] (1-based lines). */
export function runCheck(check, src) {
  if (check.rule) {
    const ag = astGrep();
    if (!ag || !check.lang) return [];
    const root = ag.parse(ag.Lang[check.lang], src).root();
    return root.findAll({ rule: check.rule }).map((n) => {
      const s = n.range().start;
      return { line: s.line + 1, col: s.column + 1, text: n.text().split('\n')[0].slice(0, 120) };
    });
  }
  if (check.regex) {
    const re = new RegExp(check.regex);
    const hits = [];
    src.split('\n').forEach((l, i) => { const m = re.exec(l); if (m) hits.push({ line: i + 1, col: m.index + 1, text: l.trim().slice(0, 120) }); });
    return hits;
  }
  return [];
}

/**
 * A check is only trusted if it fires on its bad example and stays silent on its
 * good example. Returns { ok, reason }.
 */
export function validateCheck(check) {
  const { bad, good } = check.examples || {};
  if (!check.rule && !check.regex) return { ok: false, reason: 'no rule or regex' };
  if (!bad || !good) return { ok: false, reason: 'needs examples.bad and examples.good' };
  if (check.rule && !astGrep()) return { ok: false, reason: missingMessage('@ast-grep/napi', 'this AST check') };
  try {
    if (check.regex) new RegExp(check.regex);
    if (runCheck(check, String(bad)).length === 0) return { ok: false, reason: 'does not fire on its bad example' };
    if (runCheck(check, String(good)).length > 0) return { ok: false, reason: 'fires on its good example' };
  } catch (e) {
    return { ok: false, reason: 'invalid: ' + String(e.message).split('\n')[0] };
  }
  return { ok: true };
}

export function checksForFile(checks, filePath) {
  return checks.filter((c) => c.files.some((g) => globToRegExp(g).test(filePath)));
}

/** Run all applicable checks on a file on disk. */
export function checkFile(checks, filePath) {
  let src;
  try { src = fs.readFileSync(filePath, 'utf8'); } catch { return []; }
  if (src.length > 500_000) return [];
  const findings = [];
  for (const c of checksForFile(checks, filePath)) {
    let hits = [];
    try { hits = runCheck(c, src); } catch { continue; }
    for (const h of hits) findings.push({ file: filePath, check: c.id, skill: c.skill, severity: c.severity, message: c.message, ...h });
  }
  return findings.sort((a, b) => a.line - b.line);
}

export function formatFindings(findings, { max = 6, cwd = process.cwd() } = {}) {
  if (!findings.length) return null;
  const rel = (f) => path.relative(cwd, f) || f;
  const shown = findings.slice(0, max);
  const lines = shown.map((f) => `- ${rel(f.file)}:${f.line} [${f.severity}] ${f.check} (skill \`${f.skill}\`): ${f.message}\n    > ${f.text}`);
  const more = findings.length > max ? `\n(+${findings.length - max} more)` : '';
  return `[reflex check] Skill rules flagged code you just edited. Fix these, or say why they do not apply:\n${lines.join('\n')}${more}`;
}
