// Wiring: after `add` has copied a component in, an agent connects it to the app, and `verify`
// decides when that is done. The agent is the hands; it never judges and cannot edit the judge.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as code from './code.js';

/** Known agent CLIs. Each takes the brief on stdin. */
export const AGENTS = {
  // File tools only, no shell; project settings only, so the user's own plugins and hooks stay out of the run.
  claude: ['claude', '-p', '--permission-mode', 'acceptEdits', '--tools', 'Read,Edit,Write,Glob,Grep', '--allowedTools', 'Read,Edit,Write,Glob,Grep', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence'],
  codex: ['codex', '--ask-for-approval', 'never', 'exec', '--sandbox', 'workspace-write', '--ephemeral', '--ignore-user-config', '-'],
};

/** What the agent is asked to do, from the contract and the current verify result. */
export function brief(root, id, result, { inspectWithCommands = false } = {}) {
  const inst = code.loadInstall(root, id);
  const lock = code.readLock(root).installs[id];
  const rel = path.relative(root, inst.dir);
  const p = inst.bindings.params || {};
  const says = (s) => String(s).replace(/\{\{(\w+)\}\}/g, (m, k) => p[k] ?? m);
  const files = Object.keys(lock.files || {});
  const lines = [
    inspectWithCommands
      ? `You are wiring an installed ability into this repository. Use read-only commands to inspect the component files and their actual exports before editing with apply_patch. Leave test execution to the verifier.`
      : `You are wiring an installed ability into this repository. Edit files only; do not run commands.`,
    ``,
    `Ability: ${id} — ${inst.contract.summary || ''}`,
    `Parameters: ${JSON.stringify(p)}`,
    ``,
    files.length
      ? `These component files are already in the repo. Call them from the app; do not re-implement what they do:\n${files.map((f) => `  ${f}`).join('\n')}`
      : `This package ships no component: implement the contract in the repo's own style.`,
    ``,
    `Behaviors (each has a test in ${rel}/verify/, named "<id>: …"):`,
    ...code.activeBehaviors(inst.contract.behaviors, p).map((b) => `  ${b.id} [${b.kind || 'adds'}]: ${says(b.says)}`),
    ...(inst.contract.invariants?.length ? [``, `Invariants (checked on every file):`, ...inst.contract.invariants.map((i) => `  ${i.id}: ${says(i.says)}`)] : []),
    ``,
    `Anchors that must resolve:`,
    ...result.anchors.map((a) => `  ${a.ok ? 'ok     ' : 'MISSING'} ${a.name}: ${a.ok ? a.where : a.reason}`),
    ``,
    `\`abilities verify\` currently reports:`,
    ...result.problems.map((x) => `  - ${x}`),
    ...(result.testOutput ? [``, `Test output (end):`, result.testOutput.slice(-3000)] : []),
    ``,
    `Rules:`,
    `- Make every anchor resolve and every problem above go away with the smallest change to the app.`,
    `- Do not edit ${rel}/ability.yaml, ${rel}/checks/ or the tests in ${rel}/verify/; changes there are undone.`,
    `- If a behavior has no test yet, write one in ${rel}/verify/<name>.test.js named "<behavior-id>: …". It must fail on the code as it was before this install.`,
    `- Keep existing behavior that the contract does not mention.`,
  ];
  return lines.join('\n');
}

// What an agent run may not change: the judge (pinned contract, checks, package tests), the lock,
// every other install, and git's hooks and config (an edit there runs code on the next git command).
const listFiles = (d) => {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) out.push(...listFiles(f)); else if (e.isFile() || e.isSymbolicLink()) out.push(f);
  }
  return out;
};
function protectedState(root, id) {
  const dir = code.installDir(root, id);
  const lock = code.readLock(root).installs[id];
  const files = ['ability.yaml', 'bindings.yaml', 'overrides.yaml'].map((name) => path.join(dir, name));
  files.push(path.join(root, 'abilities.lock'), path.join(root, '.git', 'config'));
  // Whole directories: files that appear in them during the run are removed again.
  const closed = [path.join(root, '.git', 'hooks'), path.join(dir, 'checks'), path.join(dir, 'base'), ...fs.readdirSync(path.join(root, '.abilities'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== path.basename(dir)).map((e) => path.join(root, '.abilities', e.name))];
  if (Object.values(lock.tests || {}).includes('template')) closed.push(path.join(dir, 'verify'));
  for (const d of closed) checkParents(root, path.join(d, 'entry'));
  for (const d of closed) files.push(...listFiles(d));
  const snap = new Map();
  for (const f of files) {
    checkParents(root, f);
    const stat = statFile(f);
    if (stat && !stat.isFile()) throw new Error(`wire cannot protect non-file ${path.relative(root, f)}`);
    snap.set(f, stat ? { text: fs.readFileSync(f), mode: stat.mode } : null);
  }
  return { snap, closed };
}

function statFile(file) {
  try { return fs.lstatSync(file, { throwIfNoEntry: false }); } catch (error) {
    if (error.code !== 'ENOTDIR') throw error;
  }
}

function checkParents(root, file) {
  for (let dir = path.dirname(file); dir !== root; dir = path.dirname(dir)) {
    if (statFile(dir)?.isSymbolicLink()) throw new Error(`wire cannot protect state through symlink ${path.relative(root, dir)}`);
  }
}

function restoreState(root, { snap, closed }) {
  const restored = [];
  for (const [f, was] of snap) {
    checkParents(root, f);
    const now = statFile(f);
    if (!now && !was) continue;
    if (was && now?.isFile() && now.mode === was.mode && fs.readFileSync(f).equals(was.text)) continue;
    fs.rmSync(f, { recursive: true, force: true });
    if (was) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, was.text, { mode: was.mode });
      fs.chmodSync(f, was.mode & 0o7777);
    }
    restored.push(path.relative(root, f));
  }
  for (const d of closed) {
    checkParents(root, path.join(d, 'entry'));
    for (const f of listFiles(d)) if (!snap.has(f)) { fs.rmSync(f, { force: true }); restored.push(path.relative(root, f)); }
  }
  return restored;
}

function runAgent(cmd, root, prompt) {
  // A parent agent session's variables must not leak into the child (it would attach to the parent).
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/.test(k) && k !== 'ANTHROPIC_BASE_URL'));
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, env, input: prompt, encoding: 'utf8', timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`cannot run agent "${cmd[0]}": ${r.error.message}`);
  return { status: r.status, output: (r.stdout || '') + (r.stderr || '') };
}

/**
 * verify → (agent edits → verify)* until it passes or `rounds` agent runs are used.
 * `cmd` is an argv array; the brief goes to its stdin and it runs in the repo root.
 * → { id, ok, state, rounds: [{ problems, restored[] }], result }
 */
export function wire(root, id, { cmd, rounds = 3, run = runAgent, log = () => {} }) {
  if (!Array.isArray(cmd) || !cmd.length) throw new Error('wire needs an agent command');
  root = fs.realpathSync(root);
  const history = [];
  let result = code.verify(root, id);
  for (let n = 1; !result.ok && n <= rounds; n++) {
    log(`round ${n}: ${result.problems.length} problem(s); running ${cmd[0]}`);
    const state = protectedState(root, id);
    let agent, restored;
    try { agent = run(cmd, root, brief(root, id, result, { inspectWithCommands: cmd === AGENTS.codex })); }
    finally { restored = restoreState(root, state); }
    if (restored.length) log(`  agent changed ${restored.join(', ')} — undone`);
    result = code.verify(root, id);
    history.push({ problems: result.problems.length, restored, agentStatus: agent.status });
  }
  return { id, ok: result.ok, state: result.state, rounds: history, result };
}
