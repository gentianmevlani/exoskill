// An executable before/after demonstration using the real ast-grep dependency.
// No model session or external repository is part of this experiment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../../src/abilities/cli.js', import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-harness-demo-')));
const steps = [];
function command(args, expected = 0) {
  const result = spawnSync(process.execPath, [cli, 'harness', ...args, '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
function passed(name, evidence) { steps.push({ name, result: 'pass', evidence }); }
try {
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}\n');
  const file = path.join(root, 'app.js');
  fs.writeFileSync(file, 'function answer() { debugger; return 42; }\nconsole.log(answer());\n');
  const ordinary = spawnSync(process.execPath, [file], { encoding: 'utf8' });
  assert.equal(ordinary.status, 0);
  assert.equal(ordinary.stdout.trim(), '42');
  passed('Without the pack, the program runs with a debugger statement.', { exitCode: ordinary.status });

  const installed = command(['add', 'code-reliability', '--host', 'claude']);
  const hooks = JSON.parse(fs.readFileSync(installed.hooksFile, 'utf8'));
  const hookCommand = hooks.hooks.Stop[0].hooks[0].command;
  const stop = () => {
    const result = spawnSync(hookCommand, { shell: true, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', cwd: root, stop_hook_active: false }) });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  };
  assert.equal(stop().decision, 'block');
  passed('Emitted Stop hook blocks without verification.', { state: command(['status'], 1).state });

  const failed = command(['verify'], 1);
  assert.equal(failed.state, 'fail');
  assert.equal(failed.findings[0].check, 'no-debugger');
  assert.equal(stop().decision, 'block');
  passed('Pinned ast-grep detects the planted violation.', { tool: failed.tool.name, version: failed.tool.version, findings: failed.findings });

  fs.writeFileSync(file, 'function answer() { return 42; }\nconsole.log(answer());\n');
  const clean = command(['verify']);
  assert.equal(stop(), null);
  passed('Repair and verification release the hook.', { state: clean.state, sourceFiles: clean.files.length });

  fs.appendFileSync(file, '// An otherwise harmless edit still changes the verified input.\n');
  assert.equal(command(['status'], 1).state, 'stale');
  assert.equal(stop().decision, 'block');
  command(['verify']);
  assert.equal(stop(), null);
  passed('Source edits invalidate evidence until checks rerun.', { staleBlocked: true, rerunReleased: true });

  fs.writeFileSync(path.join(root, 'new.ts'), 'export function later() { debugger; }\n');
  assert.equal(command(['status'], 1).state, 'stale');
  assert.equal(command(['verify'], 1).state, 'fail');
  passed('New source files join the checked input set.', { addedViolationDetected: true });

  const codex = command(['plan', '--host', 'codex']);
  assert.equal(codex.capabilities.completion_gate.state, 'unsupported');
  const rejected = spawnSync(process.execPath, [cli, 'harness', 'hooks', '--host', 'codex', '--root', root], { encoding: 'utf8' });
  assert.equal(rejected.status, 1);
  passed('Codex hook emission refuses unsupported control.', { state: 'unsupported', exitCode: rejected.status });

  console.log(JSON.stringify({
    experiment: 'abilities-harness-demo/v1', result: 'pass', steps,
    scope: 'Real CLI, native ast-grep, and emitted hook subprocess. Synthetic source fixture.',
    notEstablished: ['Live Claude Code hook activation', 'Codex completion enforcement', 'Automatic GitHub installation', 'Improvement over skills or tests', 'Application correctness'],
  }, null, 2));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
