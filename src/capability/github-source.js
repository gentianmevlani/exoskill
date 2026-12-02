import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { execute, sha256 } from './common.js';
import { inspectArchive } from './compiler.js';

export function fetchGitHubSource(repository, archive, { commit: pinned } = {}) {
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(repository);
  if (!match) throw new Error('Expected a public GitHub repository URL');
  const slug = match[1];
  if (pinned !== undefined && !/^[a-f0-9]{40}$/.test(pinned)) throw new Error('Pinned commit must be a full 40-character SHA');
  // A pinned commit keeps paired experiment conditions on identical source.
  const commit = pinned || execute('gh', ['api', `repos/${slug}/commits/HEAD`, '--jq', '.sha'], { timeout: 30000 }).stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('GitHub did not return a commit SHA');
  const { stdout: bytes } = execute('gh', ['api', `repos/${slug}/tarball/${commit}`], { encoding: null, maxBuffer: 32 * 1024 * 1024, timeout: 90000 });
  gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 });
  const prefix = `${slug.replace('/', '-')}-${commit.slice(0, 7)}/`;
  const source = { repository: `https://github.com/${slug}`, commit, archiveSha256: sha256(bytes), archivePrefix: prefix };
  fs.writeFileSync(archive, bytes, { flag: 'wx' });
  const files = inspectArchive(archive, { ...source, adapter: 'argv/v1', inspect: [] }, { captureSource: true }).sourceFiles;
  if (!Object.keys(files).length) throw new Error('No source found under the pinned GitHub archive root. Use canonical repository casing.');
  return { source, files };
}
