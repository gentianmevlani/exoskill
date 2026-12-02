import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';

function demoGitEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_ATTR_NOSYSTEM: '1' };
}

/** Run synchronous demo operations without the caller's Git repository or configuration. */
export function withDemoGitEnvironment(callback) {
  const original = process.env;
  try {
    process.env = demoGitEnvironment();
    return callback();
  } finally {
    process.env = original;
  }
}

/** Create the demo's first commit in an empty directory allocated by the guide. */
export function initializeDemo(root) {
  if (!fs.lstatSync(root).isDirectory() || fs.readdirSync(root).length !== 0) {
    throw new Error('The demo needs a new, empty directory.');
  }
  const directory = fs.realpathSync(root);
  const gitDirectory = path.join(directory, '.git');
  const env = { ...demoGitEnvironment(), HOME: directory, XDG_CONFIG_HOME: directory };

  function git(...args) {
    const result = spawnSync('git', [
      '--git-dir', gitDirectory, '--work-tree', directory,
      '-c', 'core.hooksPath=' + path.join(gitDirectory, 'disabled-hooks'),
      '-c', 'commit.gpgSign=false',
      '-c', 'user.name=ExoSkill Demo', '-c', 'user.email=demo@example.com',
      ...args,
    ], { cwd: directory, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (result.error?.code === 'ENOENT') throw new Error('Git is required for the demo. Install Git and run exoskill again.');
    if (result.status !== 0) {
      throw new Error('Could not initialize the demo repository. ' + (result.stderr?.trim() || result.error?.message || 'Git exited unexpectedly.'));
    }
  }

  git('-c', 'init.defaultBranch=main', 'init', '--quiet', '--template=');
  const manifest = { name: 'exoskill-demo', private: true, type: 'module' };
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  git('add', '--', 'package.json');
  git('commit', '--quiet', '-m', 'Create ExoSkill demo project');
}
