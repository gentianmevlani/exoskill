// Discover installed skills and standalone reflex rule files.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import YAML from 'yaml';

/** Parse YAML frontmatter from a SKILL.md. Returns { data, body } or null. */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  try {
    const data = YAML.parse(m[1]);
    if (!data || typeof data !== 'object') return null;
    return { data, body: m[2] };
  } catch {
    return null;
  }
}

function listSkillDirs(root) {
  // root/<skill>/SKILL.md, one level deep
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const file = path.join(root, e.name, 'SKILL.md');
    if (fs.existsSync(file)) out.push(file);
  }
  return out;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * Sources of skills, in Claude Code layout:
 *  - user:    ~/.claude/skills/<name>/SKILL.md
 *  - project: <cwd>/.claude/skills/<name>/SKILL.md
 *  - plugin:  <installPath>/skills/<name>/SKILL.md for each installed + enabled plugin
 */
export function skillSources({ home = os.homedir(), cwd = process.cwd() } = {}) {
  const claude = path.join(home, '.claude');
  const sources = [
    { scope: 'user', dir: path.join(claude, 'skills'), plugin: null },
    { scope: 'project', dir: path.join(cwd, '.claude', 'skills'), plugin: null },
  ];
  const installed = readJson(path.join(claude, 'plugins', 'installed_plugins.json'));
  const settings = readJson(path.join(claude, 'settings.json')) || {};
  const enabled = settings.enabledPlugins || null;
  const plugins = installed?.plugins || {};
  for (const [key, installs] of Object.entries(plugins)) {
    if (enabled && enabled[key] === false) continue;
    const pluginName = key.split('@')[0];
    for (const inst of [].concat(installs)) {
      if (!inst?.installPath) continue;
      sources.push({ scope: 'plugin', dir: path.join(inst.installPath, 'skills'), plugin: pluginName, pluginRoot: inst.installPath });
    }
  }
  return sources;
}

/** Return [{ id, name, plugin, scope, description, file, reflex, bodyChars }] deduped by id. */
export function scanSkills(opts = {}) {
  const seen = new Map();
  for (const src of skillSources(opts)) {
    for (const file of listSkillDirs(src.dir)) {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const fm = parseFrontmatter(text);
      const dirName = path.basename(path.dirname(file));
      const name = String(fm?.data?.name || dirName);
      const id = src.plugin ? `${src.plugin}:${name}` : name;
      if (seen.has(id)) continue; // first source wins (user before project before plugin)
      const description = String(fm?.data?.description || '').replace(/\s+/g, ' ').trim();
      seen.set(id, {
        id, name, plugin: src.plugin, scope: src.scope, file, description,
        reflex: fm?.data?.reflex && typeof fm.data.reflex === 'object' ? fm.data.reflex : null,
        bodyChars: fm ? fm.body.length : text.length,
      });
    }
  }
  return [...seen.values()];
}

/** Standalone rule files: reflexes/*.yaml under each plugin root, project, and ~/.reflex. */
export function scanRuleFiles({ home = os.homedir(), cwd = process.cwd(), reflexHome } = {}) {
  const dirs = [
    path.join(reflexHome || path.join(home, '.reflex'), 'reflexes'),
    path.join(cwd, 'reflexes'),
    path.join(cwd, '.claude', 'reflexes'),
  ];
  for (const s of skillSources({ home, cwd })) if (s.pluginRoot) dirs.push(path.join(s.pluginRoot, 'reflexes'));
  const rules = [];
  for (const dir of dirs) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!/\.ya?ml$/.test(f)) continue;
      try {
        const doc = YAML.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        for (const r of [].concat(doc || [])) if (r && r.skill) rules.push({ ...r, source: path.join(dir, f) });
      } catch { /* skip bad file */ }
    }
  }
  return rules;
}
