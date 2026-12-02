#!/usr/bin/env node
// reflex — make agents use their installed skills.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { scanSkills, scanRuleFiles } from './scan.js';
import { compile } from './compile.js';
import { scoreAll, route } from './route.js';
import { report } from './report.js';
import { loadIndex, saveIndex, loadSession, saveSession, readLog, reflexHome, indexPath } from './state.js';
import * as claudeCode from './adapters/claude-code.js';
import { loadCheckFiles, validateCheck, checkFile, formatFindings } from './checks.js';
import { generateChecks, writeCheckFile } from './generate.js';

const [cmd, ...args] = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

function doCompile({ quiet = false, cwd = process.cwd() } = {}) {
  const t0 = performance.now();
  const skills = scanSkills({ cwd });
  const rules = scanRuleFiles({ cwd, reflexHome: reflexHome() });
  let overrides = {};
  try { overrides = YAML.parse(fs.readFileSync(path.join(reflexHome(), 'overrides.yaml'), 'utf8')) || {}; } catch {}
  const index = compile(skills, rules, { overrides });
  index.cwd = cwd;
  // Only checks that pass their own examples are loaded into the index.
  const allChecks = loadCheckFiles(checkDirs(cwd));
  index.checks = allChecks.filter((c) => validateCheck(c).ok);
  index.checksRejected = allChecks.length - index.checks.length;
  saveIndex(index);
  if (!quiet) {
    const by = (k) => index.entries.reduce((m, e) => ((m[e[k]] = (m[e[k]] || 0) + 1), m), {});
    console.log(`compiled ${index.count} skills (${rules.length} rule files) in ${(performance.now() - t0).toFixed(0)}ms → ${indexPath()}`);
    console.log('  by level: ', JSON.stringify(by('level')));
    console.log('  by source:', JSON.stringify(by('source')));
    console.log(`  checks:    ${index.checks.length} loaded, ${index.checksRejected} rejected (failed their examples)`);
  }
  return index;
}

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function checkDirs(cwd) {
  // Installed abilities (.abilities/<id>/checks) feed the same after-edit check runner.
  let installs = [];
  try { installs = fs.readdirSync(path.join(cwd, '.abilities')).map((d) => path.join(cwd, '.abilities', d, 'checks')); } catch {}
  return [path.join(PKG_ROOT, 'checks'), path.join(reflexHome(), 'checks'), path.join(cwd, 'reflexes', 'checks'), path.join(cwd, '.claude', 'reflexes', 'checks'), ...installs];
}

// Recompile when plugins or user skills changed since the index was built.
function isStale(index) {
  if (!index) return true;
  const built = Date.parse(index.compiledAt);
  const claude = path.join(os.homedir(), '.claude');
  for (const p of [path.join(claude, 'plugins', 'installed_plugins.json'), path.join(claude, 'skills'), path.join(process.cwd(), '.claude', 'skills')]) {
    try { if (fs.statSync(p).mtimeMs > built) return true; } catch {}
  }
  return false;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  switch (cmd) {
    case 'compile':
      doCompile({ cwd: flag('cwd', process.cwd()) });
      break;

    case 'route': {
      const prompt = args.filter((a) => !a.startsWith('--')).join(' ');
      const index = loadIndex() || doCompile({ quiet: true });
      if (flag('explain')) {
        for (const r of scoreAll(index, prompt).slice(0, 10)) {
          console.log(`${r.score.toFixed(2).padStart(6)}  ${r.id}  [${r.matched.join(', ')}]${r.explicit ? ' explicit' : ''}`);
        }
        console.log('---');
      }
      const picked = route(index, prompt, { top: Number(flag('top', 3)) });
      if (!picked.length) console.log('(no skill surfaced)');
      for (const r of picked) console.log(`→ ${r.id}  (${r.score.toFixed(2)})`);
      break;
    }

    case 'hook': {
      // Must never break the agent: any error → no output, exit 0.
      try {
        const adapter = flag('harness', args[0] && !args[0].startsWith('--') ? args[0] : 'claude-code');
        if (adapter !== 'claude-code') return;
        const input = JSON.parse((await readStdin()) || '{}');
        let index = loadIndex();
        if (input.hook_event_name === 'SessionStart' && isStale(index)) index = doCompile({ quiet: true, cwd: input.cwd || process.cwd() });
        if (!index) return;
        const session = loadSession(input.session_id || 'default');
        const out = claudeCode.run(index, session, input);
        saveSession(session);
        if (out) process.stdout.write(JSON.stringify(out));
      } catch (e) {
        if (process.env.REFLEX_DEBUG) console.error(e);
      }
      break;
    }

    case 'check': {
      // reflex check <files...>  — run all loaded checks; exit 1 on error-severity findings (CI use).
      const index = loadIndex() || doCompile({ quiet: true });
      const files = args.filter((a) => !a.startsWith('--'));
      const findings = files.flatMap((f) => checkFile(index.checks || [], path.resolve(f)));
      console.log(formatFindings(findings, { max: 200 }) || 'no findings');
      if (findings.some((f) => f.severity === 'error')) process.exitCode = 1;
      break;
    }

    case 'checks': {
      const sub = args[0];
      if (sub === 'validate') {
        let bad = 0;
        for (const c of loadCheckFiles(checkDirs(process.cwd()))) {
          const v = validateCheck(c);
          if (!v.ok) bad++;
          console.log(`${v.ok ? 'ok  ' : 'FAIL'}  ${c.skill} / ${c.id}${v.ok ? '' : '  — ' + v.reason}`);
        }
        if (bad) process.exitCode = 1;
      } else if (sub === 'generate') {
        // reflex checks generate <skill-id> [--out dir] [--model m]
        const index = loadIndex() || doCompile({ quiet: true });
        const skill = index.entries.find((e) => e.id === args[1]);
        if (!skill) { console.error(`unknown skill: ${args[1]}`); process.exitCode = 1; break; }
        const { kept, dropped } = generateChecks(skill, { model: flag('model') === true ? undefined : flag('model') });
        const outDir = flag('out', path.join(reflexHome(), 'checks'));
        fs.mkdirSync(outDir, { recursive: true });
        const file = path.join(outDir, `${skill.id.replace(/[:/]/g, '__')}.yaml`);
        writeCheckFile(file, skill.id, kept, { dropped });
        console.log(`kept ${kept.length} validated checks → ${file}`);
        for (const d of dropped) console.log(`  dropped ${d.id}: ${d.reason}`);
      } else {
        console.log('reflex checks validate | reflex checks generate <skill-id> [--out dir] [--model m]');
      }
      break;
    }

    case 'report': {
      const { totals, rows } = report(readLog());
      console.log(`surfaced ${totals.surfaced} · used after surfacing ${totals.usedAfterSurface} · used unprompted ${totals.usedOrganic} · gates ${totals.gated}`);
      console.log('\nskill'.padEnd(52) + 'surfaced  used  forgotten  organic  gated');
      for (const r of rows.slice(0, Number(flag('top', 25)))) {
        console.log(r.id.padEnd(51) + String(r.surfaced).padStart(8) + String(r.usedAfterSurface).padStart(6) + String(r.forgotten).padStart(11) + String(r.usedOrganic).padStart(9) + String(r.gated).padStart(7));
      }
      break;
    }

    case 'install': {
      // Prints config; never edits the user's settings files.
      const self = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');
      const conf = claudeCode.hooksConfig(`node "${self}" hook claude-code`);
      console.log(JSON.stringify(conf, null, 2));
      console.error('\nMerge the "hooks" block above into ~/.claude/settings.json, or install the plugin in ./plugin, or try it for one run:\n  claude --plugin-dir ./plugin');
      break;
    }

    default:
      console.log(`reflex — make agents use their installed skills

  reflex compile            scan skills + plugins, build ~/.reflex/index.json
  reflex route "<prompt>"   show which skills would surface  [--explain] [--top N]
  reflex hook claude-code   hook entrypoint (reads hook JSON on stdin)
  reflex report             surfaced vs used vs forgotten
  reflex install            print Claude Code hook config`);
  }
}

main();
