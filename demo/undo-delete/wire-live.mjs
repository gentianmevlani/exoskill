#!/usr/bin/env node
// Live demo: one command adds Undo Delete and a real agent wires it. Costs model tokens.
//   node demo/undo-delete/wire-live.mjs [--agent claude] [--rounds 2] [--keep]
// Runs in a throwaway git repo under the OS temp dir; exits 1 unless verify ends in PASS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, '..', '..', 'src', 'abilities', 'cli.js');
if (!fs.existsSync(path.join(here, 'node_modules', 'drizzle-orm'))) {
  console.error('demo deps missing. Run first:  (cd demo/undo-delete && npm install)');
  process.exit(1);
}
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-wire-')));
const sh = (cmd, a, extra = {}) => spawnSync(cmd, a, { cwd: app, encoding: 'utf8', ...extra });

fs.cpSync(path.join(here, 'baseline'), app, { recursive: true });
fs.symlinkSync(path.join(here, 'node_modules'), path.join(app, 'node_modules'));
sh('git', ['init', '-q']);
sh('git', ['add', '-A']);
sh('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'baseline: hard delete']);
console.log(`demo app: ${app}\n`);

const started = Date.now();
const r = sh(process.execPath, [cli, 'add', 'undo-delete', '--on', 'records', '--param', 'restore_policy=inline: only the record owner (ownerId) may restore', '--wire', ...args.filter((a) => a !== '--keep')], { stdio: 'inherit' });
console.log(`\n${Math.round((Date.now() - started) / 1000)}s. What the agent changed:`);
console.log(sh('git', ['status', '--short', '--', 'src']).stdout + sh('git', ['diff', '--stat']).stdout);
if (keep) console.log(`kept: ${app}`); else fs.rmSync(app, { recursive: true, force: true });
process.exitCode = r.status === 0 ? 0 : 1;
