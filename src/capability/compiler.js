import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { docker, dockerPlatform, execute, fileHash, imageInfo, quote, readJson, regularFile, runIsolated, sha256, writeJson } from './common.js';
import { FILES, hostConfiguration } from './runtime.js';
import { validateCapability } from './selftest.js';
import { ARGV_FILES, validateArgvPack } from './argv-runtime.js';
import { collectArtifactEvidence, validateEvidence } from './source-analysis.js';
import { isValidatedProposal, stageJavaScriptSource } from './proposal.js';

const recipeDir = fileURLToPath(new URL('../../harnesses/ffmpeg/', import.meta.url));
export const recipe = () => readJson(path.join(recipeDir, 'recipe.json'));

export function supportedRepository(url) {
  if (url === 'https://github.com/FFmpeg/FFmpeg' || url === 'https://github.com/FFmpeg/FFmpeg.git') return recipe();
  const registry = fileURLToPath(new URL('../../harnesses/argv/', import.meta.url));
  for (const file of fs.existsSync(registry) ? fs.readdirSync(registry).filter((name) => name.endsWith('.json')) : []) {
    const spec = readJson(path.join(registry, file));
    if (url === spec.repository || url === spec.repository + '.git') {
      if (spec.adapter !== 'argv/v1' || !/^[a-z][a-z0-9-]*$/.test(spec.id) || !spec.binaries?.every((bin) => /^[a-z][a-z0-9-]*$/.test(bin.name) && /^[a-zA-Z0-9_./-]+$/.test(bin.source) && !bin.source.split('/').includes('..'))) throw new Error('Invalid reviewed CLI recipe');
      return spec;
    }
  }
  throw new Error('Unsupported repository. A reviewed CLI recipe is required.');
}

/** Inspect selected regular files as data. Never unpack or execute repository code on the host. */
export function inspectArchive(archive, spec = recipe(), { captureSource = false } = {}) {
  regularFile(archive, 64 * 1024 * 1024);
  if (fileHash(archive) !== spec.archiveSha256) throw new Error('Source archive does not match pinned GitHub commit artifact');
  const data = gunzipSync(fs.readFileSync(archive), { maxOutputLength: 256 * 1024 * 1024 });
  const found = {};
  const sourceFiles = Object.create(null);
  let count = 0;
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((v) => v === 0)) break;
    const text = (start, end) => header.subarray(start, end).toString('utf8').split('\0')[0];
    const prefix = text(345, 500);
    const name = (prefix ? prefix + '/' : '') + text(0, 100);
    const sizeText = text(124, 136).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw new Error('Unsupported archive size encoding');
    const size = Number.parseInt(sizeText, 8);
    if (!Number.isSafeInteger(size) || offset + 512 + size > data.length) throw new Error('Malformed source archive');
    if (name.startsWith('/') || name.split('/').includes('..')) throw new Error('Unsafe source archive path');
    const type = text(156, 157);
    const relative = name.startsWith(spec.archivePrefix) ? name.slice(spec.archivePrefix.length) : null;
    if (captureSource && relative && (type === '0' || type === '') && size <= 256 * 1024) {
      const body = data.subarray(offset + 512, offset + 512 + size);
      const text = body.toString('utf8');
      if (!body.includes(0) && Buffer.from(text).equals(body)) sourceFiles[relative] = { sha256: sha256(body), text };
    }
    if (relative && spec.inspect.includes(relative) && (type === '0' || type === '')) {
      const body = data.subarray(offset + 512, offset + 512 + size);
      found[relative] = { sha256: sha256(body), bytes: size, text: body.toString('utf8') };
    }
    offset += 512 + Math.ceil(size / 512) * 512;
    count++;
  }
  for (const file of spec.inspect) if (!found[file]) throw new Error(`Required interface/dependency evidence missing: ${file}`);
  if (!spec.adapter && (!found['INSTALL.md'].text.includes('make') || !found.configure.text.includes('--disable-autodetect'))) throw new Error('Unsupported build interface');
  return { schema: 'abilities.cli-discovery/v1', repository: spec.repository, commit: spec.commit,
    archiveSha256: spec.archiveSha256, archiveEntries: count,
    files: Object.fromEntries(Object.entries(found).map(([name, { text, ...facts }]) => [name, facts])),
    build: { interface: spec.buildInterface || 'configure + GNU make', dependencies: spec.buildDependencies, selectedConfigureArgs: spec.configure || null,
      evidence: spec.adapter ? `Reviewed build steps refer to ${spec.inspect.join(', ')}; source hashes retained.` : 'INSTALL.md names configure/make and default-disabled external plugins; configure declares component controls.' },
    boundaries: { sourceExecutedOnHost: false, arbitraryRepositorySupport: false, intent: 'Reviewed recipe; this is not automatic discovery of every upstream behavior or side effect.' },
    ...(captureSource ? { sourceFiles } : {}) };
}

export function buildScript(spec) {
  if (spec.adapter === 'argv/v1') {
    const steps = spec.steps.map(([command, ...args]) => {
      if (!['cmake', 'autoreconf', './configure', 'make'].includes(command) || !args.every((arg) => typeof arg === 'string')) throw new Error('Unsupported declarative build step');
      return [command, ...args].map(quote).join(' ');
    });
    return `#!/bin/sh\nset -eu\nmkdir -p /work/src\ntar -xzf /source/source.tar.gz --strip-components=1 -C /work/src --no-same-owner --no-same-permissions\ncd /work/src\n${steps.join('\n')}\n${spec.binaries.map((bin) => `cp ${quote(bin.source)} ${quote('/result/' + bin.name)}`).join('\n')}\ndpkg-query -W > /result/packages.txt\nldd ${quote('/result/' + spec.binaries[0].name)} > /result/linked-libraries.txt 2>&1 || true\nprintf '%s\\n' 'Declarative argv build; see recipe.json' > /result/config.mak\n`;
  }
  return `#!/bin/sh\nset -eu\nmkdir -p /work/src\ntar --extract --gzip --file /source/source.tar.gz --strip-components=1 --directory /work/src --no-same-owner --no-same-permissions\ncd /work/src\nsh ./configure ${spec.configure.map(quote).join(' ')}\nmake -j2 ffmpeg ffprobe\ncp ffmpeg ffprobe /result/\ncp ffbuild/config.mak /result/config.mak\ndpkg-query -W > /result/packages.txt\nldd /result/ffmpeg > /result/linked-libraries.txt\n`;
}

export function importCapability({ repository, workspace, archive, analysis, inspectArtifact = false, candidate, onProgress = () => {} }) {
  if (analysis && inspectArtifact) throw new Error('Choose recorded analysis or a fresh artifact inspection');
  let analysisFile = analysis;
  const started = performance.now();
  const timings = {};
  if (candidate && !isValidatedProposal(candidate)) throw new Error('Candidate must pass proposal contract in this process');
  const spec = candidate || supportedRepository(repository);
  if (candidate && (repository !== candidate.repository || !archive)) throw new Error('Candidate requires matching repository and pinned archive');
  const generic = spec.adapter === 'argv/v1';
  const nodeCli = Boolean(spec.entrypoint);
  const owningDir = generic ? fileURLToPath(new URL('../../harnesses/argv/', import.meta.url)) : recipeDir;
  const binaries = nodeCli ? [] : generic ? spec.binaries.map((bin) => bin.name) : ['ffmpeg', 'ffprobe'];
  const artifacts = generic ? ARGV_FILES : FILES;
  workspace = fs.realpathSync(workspace);
  if (dockerPlatform() !== spec.platform) throw new Error(`Unsupported Docker platform; reviewed recipe requires ${spec.platform}`);
  const base = path.join(workspace, '.harnesses');
  try { if (fs.lstatSync(base).isSymbolicLink()) throw new Error('Harness directory cannot be a symlink'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.mkdirSync(base, { recursive: true });
  const target = path.join(base, spec.id);
  if (fs.existsSync(target)) throw new Error('Capability already exists; refusing to overwrite');
  // Keep staging on the same shared filesystem as the installed pack. macOS
  // Docker VMs do not necessarily share the host's /var/folders temporary tree.
  const job = fs.mkdtempSync(path.join(base, '.compile-'));
  const stage = path.join(job, 'pack');
  fs.mkdirSync(stage);
  const mark = (label, fn) => {
    onProgress(label);
    const start = performance.now();
    const value = fn();
    timings[label] = performance.now() - start;
    return value;
  };
  try {
    mark('discover', () => {
      const source = path.join(stage, 'source.tar.gz');
      if (archive) fs.copyFileSync(archive, source, fs.constants.COPYFILE_EXCL);
      else {
        const slug = new URL(spec.repository).pathname.slice(1);
        if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(slug)) throw new Error('Invalid reviewed repository slug');
        const downloaded = execute('gh', ['api', `repos/${slug}/tarball/${spec.commit}`], { encoding: null, maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
        fs.writeFileSync(source, downloaded.stdout, { flag: 'wx' });
      }
      const discovery = inspectArchive(source, spec);
      if (candidate) discovery.boundaries.intent = 'Unreviewed agent proposal; citations bind to source text, not a proof of semantic correctness.';
      writeJson(path.join(stage, 'discovery.json'), discovery);
      writeJson(path.join(stage, 'recipe.json'), spec);
      if (nodeCli) fs.writeFileSync(path.join(stage, 'Builder.Dockerfile'), `FROM ${spec.baseImage}\n`);
      else fs.copyFileSync(path.join(owningDir, 'Builder.Dockerfile'), path.join(stage, 'Builder.Dockerfile'));
      if (analysis) {
        regularFile(analysis, 4 * 1024 * 1024);
        validateEvidence(readJson(analysis), fileHash(source));
        fs.copyFileSync(analysis, path.join(stage, 'analysis.json'));
      }
      fs.writeFileSync(path.join(stage, 'build.sh'), nodeCli ? '# No build or package install for this Node capability.\n' : buildScript(spec));
    });
    const builder = nodeCli ? { id: null, cacheUsed: null } : mark('prepare-dependencies', () => {
      const tag = `abilities-ffmpeg-builder:${fileHash(path.join(stage, 'Builder.Dockerfile')).slice(0, 16)}`;
      let info, cacheUsed = true;
      try { info = imageInfo(tag); }
      catch {
        cacheUsed = false;
        docker(['build', '--platform', spec.platform, '--tag', tag, '--file', path.join(owningDir, 'Builder.Dockerfile'), owningDir], { timeout: 300000 });
        info = imageInfo(tag);
      }
      return { id: info.Id, cacheUsed };
    });
    const built = path.join(job, 'compiled');
    if (!nodeCli) mark('build-offline', () => {
      fs.mkdirSync(built, { mode: 0o777 });
      fs.chmodSync(built, 0o777);
      const result = runIsolated({ image: builder.id, build: true, mounts: [
        { source: path.join(stage, 'source.tar.gz'), target: '/source/source.tar.gz', readonly: true },
        { source: path.join(stage, 'build.sh'), target: '/source/build.sh', readonly: true },
        { source: built, target: '/result', readonly: false },
      ] }, '/bin/sh', ['/source/build.sh'], 600000);
      fs.writeFileSync(path.join(job, 'build.log'), result.stdout + result.stderr);
      for (const binary of binaries) {
        regularFile(path.join(built, binary));
        if (fs.readFileSync(path.join(built, binary)).subarray(0, 4).toString('hex') !== '7f454c46') throw new Error('Build did not produce an ELF executable');
      }
    });
    const image = mark('capture-runtime', () => {
      const context = path.join(job, 'runtime');
      fs.mkdirSync(context);
      for (const name of binaries) fs.copyFileSync(path.join(built, name), path.join(context, name));
      if (nodeCli) {
        const files = inspectArchive(path.join(stage, 'source.tar.gz'), spec, { captureSource: true }).sourceFiles;
        stageJavaScriptSource(files, path.join(context, 'application'));
      }
      const payload = nodeCli ? 'COPY application /opt/exo-skeleton/application' :
        `COPY ${binaries.join(' ')} /usr/local/bin/\nRUN chmod 0555 ${binaries.map((name) => '/usr/local/bin/' + name).join(' ')}`;
      const dockerfile = `FROM ${spec.baseImage}\n${payload}\nUSER 65534:65534\nENV HOME=/tmp TMPDIR=/tmp\n`;
      fs.writeFileSync(path.join(context, 'Dockerfile'), dockerfile);
      fs.writeFileSync(path.join(stage, 'Runtime.Dockerfile'), dockerfile);
      const key = sha256(nodeCli ? spec.archiveSha256 + dockerfile : spec.commit + builder.id + fileHash(path.join(built, binaries[0]))).slice(0, 16);
      const tag = `abilities-video:${key}`;
      docker(['build', '--network=none', '--platform', spec.platform, '--tag', tag, context], { timeout: 120000 });
      const info = imageInfo(tag);
      docker(['image', 'save', '--output', path.join(stage, 'runtime-image.tar'), info.Id], { timeout: 120000 });
      return info.Id;
    });
    if (inspectArtifact) {
      const binary = binaries[0];
      const evidence = mark('artifact-analysis', () => collectArtifactEvidence({ source: path.join(stage, 'source.tar.gz'), image,
        binary, binaryFile: binary && path.join(built, binary) }));
      analysisFile = path.join(stage, 'analysis.json');
      writeJson(analysisFile, evidence);
    }
    mark('integrate', () => {
      for (const name of generic ? ['common.js', 'argv-runtime.js', 'argv-server.js'] : ['common.js', 'tools.js', 'runtime.js', 'mcp.js', 'selftest.js']) fs.copyFileSync(new URL(name, import.meta.url), path.join(stage, name));
      writeJson(path.join(stage, 'package.json'), { type: 'module', private: true });
      if (generic) {
        writeJson(path.join(stage, 'environment.json'), { builderImageId: builder.id, runtimeImageId: image, platform: spec.platform,
          packages: nodeCli ? [] : fs.readFileSync(path.join(built, 'packages.txt'), 'utf8'), linkedLibraries: nodeCli ? null : fs.readFileSync(path.join(built, 'linked-libraries.txt'), 'utf8'),
          sourceExecutedOnHost: false, rebuilds: nodeCli ? 'Pinned Node base and staged source bytes.' : 'Dependency packages resolved at preparation; captured image is immutable.' });
        writeJson(path.join(stage, 'capability.json'), { schema: 'exo-skeleton.argv-capability/v1', id: spec.id, repository: spec.repository, commit: spec.commit, imageId: image, platform: spec.platform,
          files: Object.fromEntries(artifacts.map((file) => [file, fileHash(path.join(stage, file))])),
          ...(analysisFile ? { analysis: { ...validateEvidence(readJson(analysisFile), spec.archiveSha256), artifactSha256: fileHash(path.join(stage, 'analysis.json')) } } : {}), releaseVerdict: 'NOT_EVALUATED' });
        return;
      }
      fs.writeFileSync(path.join(stage, 'SKILL.md'), '---\nname: ffmpeg-video\ndescription: Process local video with isolated, executable MCP tools.\n---\nUse video_generate, video_transform, or video_probe. The tool schemas define supported parameters. Tool calls work without loading this skill. Never claim a release verdict from media checks.\n');
      const version = runIsolated({ image }, '/usr/local/bin/ffmpeg', ['-version']).stdout;
      const help = runIsolated({ image }, '/usr/local/bin/ffmpeg', ['-hide_banner', '-h']).stdout;
      writeJson(path.join(stage, 'environment.json'), { builderImageId: builder.id, runtimeImageId: image, baseImage: spec.baseImage, platform: spec.platform,
        compilerPackages: fs.readFileSync(path.join(built, 'packages.txt'), 'utf8'), linkedLibraries: fs.readFileSync(path.join(built, 'linked-libraries.txt'), 'utf8'),
        buildConfiguration: fs.readFileSync(path.join(built, 'config.mak'), 'utf8'), binaryHashes: Object.fromEntries(['ffmpeg', 'ffprobe'].map((name) => [name, fileHash(path.join(built, name))])),
        observedInterface: { version, helpSha256: sha256(help), helpExcerpt: help.slice(0, 3000) },
        reproducibility: 'Captured runtime image is content-addressed and exported. Apt packages were resolved during preparation; fresh rebuilds can differ.' });
      writeJson(path.join(stage, 'capability.json'), { schema: 'abilities.executable-capability/v1', id: spec.id, version: '0.1.0', repository: spec.repository,
        commit: spec.commit, imageId: image, platform: spec.platform, files: Object.fromEntries(FILES.map((file) => [file, fileHash(path.join(stage, file))])),
        permissions: { network: 'none', user: '65534:65534', rootFilesystem: 'read-only', hostAccess: 'one staged input file; scratch output only', credentials: 'not forwarded' },
        compatibility: { transport: 'MCP stdio', hosts: ['claude', 'codex'], hostActivation: 'not established', completionHooks: 'not supplied' },
        releaseVerdict: 'NOT_EVALUATED' });
    });
    const validation = mark(generic ? 'validate-real-cli' : 'validate-real-video', () => generic ? validateArgvPack(stage) : validateCapability(stage));
    writeJson(path.join(stage, 'validation.json'), validation);
    timings.totalMs = performance.now() - started;
    const manifest = readJson(path.join(stage, 'capability.json'));
    if (analysisFile) manifest.observations = { ...validateEvidence(readJson(analysisFile), spec.archiveSha256), artifactSha256: fileHash(path.join(stage, 'analysis.json')) };
    manifest.preparation = { timings, builderCacheUsed: builder.cacheUsed, sourceAcquisition: archive ? 'Provided archive; prior download time excluded' : 'Downloaded during preparation', coldPreparationEstablished: builder.cacheUsed === false && !archive, validationSha256: fileHash(path.join(stage, 'validation.json')) };
    fs.writeFileSync(path.join(stage, 'capability.json'), JSON.stringify(manifest, null, 2) + '\n');
    fs.mkdirSync(target);
    for (const file of [...artifacts, 'capability.json', 'validation.json', ...(analysisFile ? ['analysis.json'] : [])]) fs.copyFileSync(path.join(stage, file), path.join(target, file), fs.constants.COPYFILE_EXCL);
    const args = [path.join(target, 'argv-server.js'), workspace];
    const config = generic ? { claude: { mcpServers: { [spec.id]: { command: process.execPath, args } } }, codex: `[mcp_servers.${spec.id}]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\n` } : hostConfiguration(target, workspace);
    fs.writeFileSync(path.join(target, 'claude.mcp.json'), JSON.stringify(config.claude, null, 2) + '\n');
    fs.writeFileSync(path.join(target, 'codex.mcp.toml'), config.codex);
    return { packDir: target, imageId: image, preparation: timings, validation, configuration: config, releaseVerdict: 'NOT_EVALUATED' };
  } catch (error) {
    if (!nodeCli) fs.writeFileSync(path.join(base, 'ffmpeg-last-failure.json'), JSON.stringify({ schema: 'abilities.capability-failure/v1',
      at: new Date().toISOString(), timings, message: error.message, diagnostics: error.diagnostics || null, releaseVerdict: 'NOT_EVALUATED' }, null, 2) + '\n');
    throw error;
  } finally { fs.rmSync(job, { recursive: true, force: true }); }
}
