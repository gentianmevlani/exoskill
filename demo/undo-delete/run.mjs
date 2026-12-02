#!/usr/bin/env node
// End-to-end Abilities demo: Undo Delete on a Drizzle + Postgres (PGlite) app.
// Runs in a throwaway git repo under the OS temp dir. Each step states what must happen;
// the script exits 1 if any step does not behave as stated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const abilities = path.join(repo, 'src', 'abilities', 'cli.js');
const reflex = path.join(repo, 'src', 'cli.js');
const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-demo-')));
const keep = process.argv.includes('--keep');
let failed = 0;
if (!fs.existsSync(path.join(here, 'node_modules', 'drizzle-orm'))) {
  console.error(`demo deps missing. Run first:\n  (cd ${path.relative(process.cwd(), here) || '.'} && npm install)`);
  process.exit(1);
}

const sh = (cmd, args, extra = {}) => spawnSync(cmd, args, { cwd: app, encoding: 'utf8', ...extra });
const ab = (...args) => sh(process.execPath, [abilities, ...args]);
const copyTree = (from) => fs.cpSync(from, app, { recursive: true });
const gitc = (msg) => {
  sh('git', ['add', '-A']);
  sh('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', msg]);
};

function step(n, title, expect, fn) {
  console.log(`\n━━ ${n}. ${title}\n   expect: ${expect}`);
  const { ok, show } = fn();
  if (show) console.log(show.trimEnd().split('\n').map((l) => '   │ ' + l).join('\n'));
  console.log(`   ${ok ? '✓' : '✗ UNEXPECTED'}`);
  if (!ok) failed++;
}

// 0. Baseline app: hard delete, no restore.
copyTree(path.join(here, 'baseline'));
fs.symlinkSync(path.join(here, 'node_modules'), path.join(app, 'node_modules'));
sh('git', ['init', '-q']);
gitc('baseline: hard delete');
console.log(`demo app: ${app}`);

step(1, 'abilities add undo-delete --on records', 'install dir + lock written; component file copied into src/; contract and anchors printed', () => {
  const r = ab('add', 'undo-delete', '--on', 'records', '--param', 'restore_policy=inline: only the record owner (ownerId) may restore');
  return { ok: r.status === 0 && fs.existsSync(path.join(app, '.abilities', 'undo-delete@records', 'verify', 'undo-delete.test.js')) && fs.existsSync(path.join(app, 'src', 'records.undo.js')), show: r.stdout + r.stderr };
});

step(2, 'abilities verify (before implementing)', 'FAIL: restore + deletedAt anchors missing, hard delete flagged', () => {
  const r = ab('verify');
  return { ok: r.status === 1 && /anchor restore/.test(r.stdout) && /no-hard-delete/.test(r.stdout), show: r.stdout };
});

step(3, 'agent wires the shipped component (src/records.undo.js) into the app, then abilities verify --prove', 'PASS, and proof shows the new tests fail on the baseline tree', () => {
  copyTree(path.join(here, 'implementation')); // schema column + db DDL
  copyTree(path.join(here, 'wiring'));         // records.js calls softRemove / restoreRemoved
  const diff = sh('git', ['diff', '--stat']).stdout;
  const r = ab('verify', '--prove');
  return { ok: r.status === 0 && /PASS\s+undo-delete@records/.test(r.stdout), show: 'git diff --stat:\n' + diff + '\n' + r.stdout };
});
gitc('install undo-delete on records');

step(4, 'restart: survives-restart behavior (opens the on-disk db twice)', 'covered by verify; re-run is green', () => {
  const r = ab('verify', 'undo-delete@records', '--json');
  const j = JSON.parse(r.stdout)[0];
  const b = j.behaviors.find((x) => x.id === 'survives-restart');
  return { ok: j.ok && b?.result === 'pass', show: `survives-restart: ${b?.result}` };
});

step(5, 'second agent adds a report query without the deleted filter', 'reflex after-edit hook flags src/report.js:4; abilities verify fails', () => {
  fs.copyFileSync(path.join(here, 'second-agent', 'report.js'), path.join(app, 'src', 'report.js'));
  const env = { ...process.env, REFLEX_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-demo-reflex-')) };
  const hook = (input) => sh(process.execPath, [reflex, 'hook', 'claude-code'], { input: JSON.stringify({ session_id: 'demo', cwd: app, ...input }), env });
  hook({ hook_event_name: 'SessionStart', source: 'startup' });
  const h = hook({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(app, 'src', 'report.js') } });
  let ctx = '';
  try { ctx = JSON.parse(h.stdout).hookSpecificOutput.additionalContext; } catch {}
  const v = ab('verify');
  fs.rmSync(path.join(app, 'src', 'report.js'));
  const line = v.stdout.split('\n').find((l) => l.includes('src/report.js')) || '';
  return { ok: /report\.js:4 .*reads-filter-deleted-select/.test(ctx) && v.status === 1 && /src\/report\.js:4/.test(v.stdout), show: 'hook said:\n' + ctx + '\n\nverify said:\n' + line.trim() };
});

step(6, 'someone renames restore() → restoreRecord()', 'abilities status: drifted, anchor restore', () => {
  const f = path.join(app, 'src', 'records.js');
  const orig = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, orig.replace('export async function restore(', 'export async function restoreRecord('));
  const r = ab('status');
  fs.writeFileSync(f, orig);
  return { ok: r.status === 1 && /drifted/.test(r.stdout) && /anchor restore/.test(r.stdout), show: r.stdout.split('\nAgent tools')[0] };
});

step(7, 'fresh agent: abilities add undo-delete --on notes, implement, verify', 'same package, new bindings; both installs PASS', () => {
  const a = ab('add', 'undo-delete', '--on', 'notes', '--param', 'restore_policy=inline: only the note owner (ownerId) may restore');
  copyTree(path.join(here, 'implementation-notes'));
  const r = ab('verify');
  const both = /PASS\s+undo-delete@notes/.test(r.stdout) && /PASS\s+undo-delete@records/.test(r.stdout);
  return { ok: a.status === 0 && r.status === 0 && both, show: r.stdout.split('\n').filter((l) => /^(PASS|FAIL)/.test(l)).join('\n') };
});

console.log(`\n${failed ? `✗ ${failed} step(s) did not behave as expected` : '✓ all 7 steps behaved as expected'}`);
if (keep) console.log(`kept: ${app}`); else fs.rmSync(app, { recursive: true, force: true });
process.exitCode = failed ? 1 : 0;
