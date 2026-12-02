import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { catalogDirs, fill, loadCatalog, validName } from './catalog.js';
import { add, installDir, preview, readLock, repoRoot, verify } from './code.js';
import { verificationReport } from './cli-report.js';
import { initializeDemo, withDemoGitEnvironment } from './first-run-demo.js';

const starters = [
  { id: 'rate-limit', scope: 'api' },
  { id: 'webhook-signature', scope: 'billing' },
];

function projectHint(root) {
  const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: root, stdio: 'ignore' });
  if (head.status !== 0) return 'Verification needs a Git commit to compare against.';
  try {
    if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))?.type === 'module') return '';
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return 'These starters use ES modules. To install here, the root package.json needs "type": "module".';
}

function printPreview(entry, scope, plan, root) {
  const stateDir = '.abilities/' + entry.id + '@' + scope;
  console.log(`\nPreview · ${entry.id}@${scope}\nProject: ${root}\n\nFiles`);
  for (const file of plan.files) console.log(`  ${file.exists ? 'Keep' : 'Create'}  ${file.to}`);
  for (const file of [...plan.tests, ...plan.checks]) console.log(`  Create  ${stateDir}/${file}`);
  console.log(`  Record contract and bindings in ${stateDir}/ and installation in abilities.lock`);
  console.log('\nWhat verification will check');
  for (const behavior of entry.doc.behaviors) console.log('  • ' + fill(behavior.says, plan.params));
  console.log('\nType v to read the component source before deciding.');
}

function hasInstallDirectory(root, id) {
  const state = fs.lstatSync(path.join(root, '.abilities'), { throwIfNoEntry: false });
  if (state && !state.isDirectory()) throw new Error('.abilities must be a project directory. Run the walkthrough in a temporary demo instead.');
  const directory = fs.lstatSync(installDir(root, id), { throwIfNoEntry: false });
  if (directory && !directory.isDirectory()) throw new Error(`Expected a project directory for ${id}. Inspect .abilities before continuing.`);
  return Boolean(directory);
}

function verifyInstall(root, id) {
  hasInstallDirectory(root, id);
  console.log(`\nVerifying ${id} against its Git baseline…`);
  const result = verify(root, id);
  console.log(verificationReport(result));
  console.log(`\nFrom ${root}\n  exoskill verify ${id} --verbose\n  exoskill status ${id}`);
  if (!result.ok) process.exitCode = 1;
}

export async function firstRun(cwd) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines = rl[Symbol.asyncIterator]();
  rl.on('SIGINT', () => rl.close());
  const quit = Symbol('quit');
  async function ask(prompt) {
    process.stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done || /^(q|quit)$/i.test(value.trim())) throw quit;
    return value.trim();
  }
  async function choose(prompt, ids) {
    for (;;) {
      const answer = (await ask(prompt)).toLowerCase();
      const choice = ids.find((id, i) => answer === id || answer === String(i + 1));
      if (!answer || choice) return choice || ids[0];
      console.log('Choose ' + ids.map((id, i) => `${i + 1} (${id})`).join(' or ') + ', or q to quit.');
    }
  }
  let demo;
  let keepDemo = false;
  try {
    const shipped = loadCatalog(catalogDirs(cwd).filter(source => source.origin === 'shipped'));
    const choices = starters.map(starter => {
      const entry = shipped.find(e => e.id === starter.id && e.kind === 'code');
      if (!entry) throw new Error(`Missing built-in starter ${starter.id}. Reinstall ExoSkill and try again.`);
      return { ...starter, entry };
    });
    console.log('Find your first ability\nChoose a built-in that fits what you want to do. Enter accepts a default. Type q to quit.\n');
    for (const [i, choice] of choices.entries()) console.log(`  ${i + 1}  ${choice.id}\n     ${choice.entry.summary}`);
    console.log('\nFor the full catalog, run exoskill list --kind code.');
    const id = await choose('Choose an ability [1]: ', choices.map(c => c.id));
    const starter = choices.find(c => c.id === id);
    let root = repoRoot(cwd);
    const reason = projectHint(root);
    let target = 'demo';
    if (reason) {
      console.log(`\n${reason}\nTry it in a temporary demo project. Your current project stays untouched.`);
    } else {
      console.log(`\n  1  Current project · ${root}\n  2  Temporary demo project`);
      target = await choose('Choose a project [1]: ', ['current', 'demo']);
    }
    if (target === 'demo') {
      demo = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-demo-'));
      root = demo;
      console.log(`\nDemo: ${root}\nIf you install, ExoSkill will initialize Git here and keep this demo for you.`);
    }

    let scope, installId, plan;
    for (;;) {
      console.log('\nChoose a short name for this use of the ability.');
      scope = (await ask(`Scope [${starter.scope}]: `)) || starter.scope;
      if (!validName(scope)) {
        console.log('Start with a letter or digit. Use up to 100 letters, digits, dots, hyphens or underscores. Double dots are reserved.');
        continue;
      }
      installId = id + '@' + scope;
      const exists = hasInstallDirectory(root, installId);
      if (Object.hasOwn(readLock(root).installs, installId)) {
        console.log(`\n${installId} is already installed in ${root}.`);
        if (/^y(es)?$/i.test(await ask('Verify this install? [y/N] '))) verifyInstall(root, installId);
        return;
      }
      if (exists) {
        console.log(`Installation files already exist for ${installId}. Choose another scope.`);
        continue;
      }
      try {
        plan = preview(starter.entry, { root, on: scope });
        break;
      } catch (error) {
        if (!error.message.includes('would overwrite')) throw error;
        console.log(error.message + '\nChoose another scope to preview different files.');
      }
    }
    printPreview(starter.entry, scope, plan, root);
    for (;;) {
      const answer = (await ask('Install and verify? [y/N] ')).toLowerCase();
      if (!answer || answer === 'n' || answer === 'no') return console.log('Preview closed. No ability installed.');
      if (answer === 'y' || answer === 'yes') break;
      if (answer === 'v') {
        for (const file of plan.files) console.log(`\n${file.to}\n${file.text.trimEnd()}\n`);
      } else console.log('Enter y to install, n to finish, or v to read the source.');
    }
    const install = () => {
      if (demo) {
        initializeDemo(root);
        keepDemo = true;
      }
      const installed = add(starter.entry, { root, on: scope });
      console.log(`\nInstalled ${installed.id}. Component: ${installed.files.join(', ')}`);
      verifyInstall(root, installed.id);
    };
    if (demo) withDemoGitEnvironment(install);
    else install();
  } catch (error) {
    if (error !== quit) throw error;
    console.log('\nWalkthrough closed.');
  } finally {
    rl.close();
    if (demo && !keepDemo) fs.rmSync(demo, { recursive: true, force: true });
  }
}
