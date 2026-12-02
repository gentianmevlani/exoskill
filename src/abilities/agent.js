// Agent tools: detect whether a catalog tool is installed in Claude Code / Codex, and
// plan (and, only when confirmed, run) its documented install commands.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const HARNESSES = ['claude', 'codex'];

function onPath(cmd) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    try { if (dir && fs.statSync(path.join(dir, cmd)).isFile()) return true; } catch {}
  }
  return false;
}

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }

function skillDirs(harness, { home, cwd }) {
  return harness === 'claude'
    ? [path.join(home, '.claude', 'skills'), path.join(cwd, '.claude', 'skills'), path.join(home, '.agents', 'skills')]
    : [path.join(home, '.codex', 'skills'), path.join(cwd, '.codex', 'skills'), path.join(home, '.agents', 'skills')];
}

function probe(rule, harness, ctx) {
  if (rule.command) return onPath(rule.command);
  if (rule.skill) return skillDirs(harness, ctx).some((d) => fs.existsSync(path.join(d, rule.skill, 'SKILL.md')));
  if (rule.plugin && harness === 'claude') {
    const plugins = readJson(path.join(ctx.home, '.claude', 'plugins', 'installed_plugins.json'))?.plugins || {};
    return Object.keys(plugins).some((k) => k === rule.plugin || k.startsWith(rule.plugin + '@'));
  }
  if (rule.hook && harness === 'claude') {
    // Read-only: a hook command in user settings that mentions the tool.
    const hooks = readJson(path.join(ctx.home, '.claude', 'settings.json'))?.hooks;
    return !!hooks && JSON.stringify(hooks).includes(rule.hook);
  }
  return false;
}

/** → { claude: bool, codex: bool } (harness-independent `any` rules count for both). */
export function detect(entry, { home = os.homedir(), cwd = process.cwd() } = {}) {
  const d = entry.doc.detect || {};
  const out = {};
  for (const h of HARNESSES) {
    const rules = [...(d[h] || []), ...(d.any || [])];
    out[h] = rules.some((r) => probe(r, h, { home, cwd }));
  }
  return out;
}

export function availableHarnesses() {
  return HARNESSES.filter((h) => onPath(h));
}

/** Ordered install steps for the chosen harnesses; `any` steps run once, first. */
export function plan(entry, harnesses) {
  const inst = entry.doc.install || {};
  const steps = (inst.any || []).map((cmd) => ({ harness: 'any', cmd }));
  for (const h of harnesses) for (const cmd of inst[h] || []) steps.push({ harness: h, cmd });
  return steps;
}

/** Runs catalog-defined commands. Callers must have the user's confirmation first. */
export function runSteps(steps, { spawn = spawnSync } = {}) {
  for (const s of steps) {
    console.log(`\n$ ${s.cmd}`);
    const r = spawn(s.cmd, { shell: true, stdio: 'inherit' });
    if (r.status !== 0) return { ok: false, failed: s };
  }
  return { ok: true };
}
