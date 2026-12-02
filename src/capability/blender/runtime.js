// Isolated Docker execution runtime for the ExoSkill Blender 3D Studio pack.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { docker, dockerPlatform, fileHash, imageInfo, readJson, regularFile, workspacePath } from './common.js';
import { validateBlenderCall } from './tools.js';

export const BLENDER_FILES = [
  'recipe.json', 'discovery.json', 'environment.json', 'Runtime.Dockerfile',
  'package.json', 'common.js', 'tools.js', 'runtime.js', 'mcp.js', 'studio_worker.py', 'SKILL.md',
];

export function loadBlenderPack(packDir, { checkImage = true } = {}) {
  packDir = fs.realpathSync(packDir);
  const manifest = readJson(path.join(packDir, 'capability.json'));
  if (manifest.schema !== 'exoskill.blender-studio/v1' || manifest.id !== 'blender-studio' || !/^sha256:[a-f0-9]{64}$/.test(manifest.imageId)) {
    throw new Error('Invalid Blender studio capability manifest');
  }
  if (Object.keys(manifest.files || {}).sort().join() !== [...BLENDER_FILES].sort().join()) {
    throw new Error('Invalid Blender studio pack inventory');
  }
  for (const file of BLENDER_FILES) {
    regularFile(path.join(packDir, file), 16 * 1024 * 1024);
    if (fileHash(path.join(packDir, file)) !== manifest.files[file]) throw new Error(`Changed Blender studio pack artifact: ${file}`);
  }
  if (checkImage && (dockerPlatform() !== manifest.platform || imageInfo(manifest.imageId).Id !== manifest.imageId)) {
    throw new Error('Blender studio runtime platform/image mismatch');
  }
  return { ...manifest, packDir };
}

export function blenderHostConfiguration(packDir, workspace) {
  const args = [path.join(packDir, 'mcp.js'), '--workspace', workspace];
  return {
    claude: { mcpServers: { 'blender-studio': { command: process.execPath, args } } },
    codex: `[mcp_servers.blender-studio]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\n`,
    gemini: { mcpServers: { 'blender-studio': { command: process.execPath, args, trust: true } } },
  };
}

export function blenderContainerArgs({ image, name, mounts }) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Container image must be an immutable sha256 digest');
  const args = [
    'run', '--rm', '--init', '--name', name, '--pull=never', '--network=none', '--read-only',
    '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit=256', '--memory=2g', '--cpus=4',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=512m,mode=1777',
    '--env', 'HOME=/tmp', '--env', 'TMPDIR=/tmp',
    '--env', 'BLENDER_USER_CONFIG=/tmp/blender-cfg', '--env', 'BLENDER_USER_SCRIPTS=/tmp/blender-scripts',
  ];
  for (const { source, target, readonly = true } of mounts) {
    if ([source, target].some((v) => /[,:\n\0]/.test(v))) throw new Error('Invalid container mount path');
    args.push('--mount', `type=bind,src=${source},dst=${target}${readonly ? ',readonly' : ''}`);
  }
  return [...args, image];
}

export function executeBlenderTool(packDir, workspace, toolName, givenArgs) {
  const pack = loadBlenderPack(packDir);
  const req = validateBlenderCall(toolName, givenArgs);
  const root = fs.realpathSync(workspace);
  const createsNew = req.operation === 'create_scene';
  const mutatesBlend = ['create_scene', 'create_materials', 'add_components', 'animate_camera'].includes(req.operation);

  // create_scene writes a new file; with overwrite it may also replace an
  // existing one (and still creates the file when it does not exist yet).
  let projectAbs;
  if (createsNew) {
    try { projectAbs = workspacePath(root, req.project, { output: true }); }
    catch (e) {
      if (!req.overwrite || !/already exists/.test(e.message)) throw e;
      projectAbs = workspacePath(root, req.project, { output: false });
    }
  } else projectAbs = workspacePath(root, req.project, { output: false });

  if (!createsNew) {
    regularFile(projectAbs, 128 * 1024 * 1024);
  } else if (req.overwrite && fs.existsSync(projectAbs)) {
    regularFile(projectAbs, 128 * 1024 * 1024);
  }

  // Render outputs: new files only, unless the caller opts into overwrite,
  // which may replace an existing regular .png inside the workspace (never a
  // symlink; workspacePath rejects symlinked segments either way).
  const renderPath = (output) => {
    if (!req.overwrite) return workspacePath(root, output, { output: true });
    try { return workspacePath(root, output, { output: true }); }
    catch (e) { if (!/already exists/.test(e.message)) throw e; }
    return workspacePath(root, output, { output: false });
  };
  const renderTargets = [];
  if (req.operation === 'render') {
    for (const item of req.renders) {
      const dst = renderPath(item.output);
      renderTargets.push({ frame: item.frame, output: item.output, dst });
    }
  }

  const job = fs.mkdtempSync(path.join(path.dirname(pack.packDir), '.blender-job-'));
  const containerName = `exoskill-blender-${crypto.randomUUID()}`;
  const started = performance.now();
  try {
    const ioDir = path.join(job, 'io');
    fs.mkdirSync(ioDir, { mode: 0o777 });
    fs.chmodSync(ioDir, 0o777);

    const stagedProject = path.join(ioDir, 'project.blend');
    if (!createsNew) fs.copyFileSync(projectAbs, stagedProject, fs.constants.COPYFILE_EXCL);

    const workerReq = { ...req, project_path: '/job/project.blend' };
    if (req.operation === 'render') {
      workerReq.renders = renderTargets.map((t, idx) => ({
        frame: t.frame,
        output: t.output,
        output_path: `/job/render_${idx}.png`,
      }));
    }
    const reqPath = path.join(ioDir, 'request.json');
    const resPath = path.join(ioDir, 'response.json');
    fs.writeFileSync(reqPath, JSON.stringify(workerReq, null, 2));

    const mounts = [
      { source: path.join(pack.packDir, 'studio_worker.py'), target: '/opt/exoskill/studio_worker.py', readonly: true },
      { source: ioDir, target: '/job', readonly: false },
    ];
    const dockerArgs = [
      ...blenderContainerArgs({ image: pack.imageId, name: containerName, mounts }),
      '/usr/bin/blender', '--background', '--factory-startup', '--python-exit-code', '1',
      '--python', '/opt/exoskill/studio_worker.py', '--', '/job/request.json', '/job/response.json',
    ];
    const timeout = req.operation === 'render' ? 180000 : 90000;
    const run = spawnSync('docker', dockerArgs, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });

    let workerResponse = null;
    if (fs.existsSync(resPath)) {
      try { workerResponse = JSON.parse(fs.readFileSync(resPath, 'utf8')); } catch {}
    }
    if (run.status !== 0 || !workerResponse?.ok) {
      const reason = workerResponse?.error || run.error?.message || (String(run.stderr || '') + String(run.stdout || '')).slice(-2000) || `Blender exited ${run.status}`;
      throw new Error(`Blender ${req.operation} failed: ${reason}`);
    }

    if (mutatesBlend) {
      regularFile(stagedProject, 128 * 1024 * 1024);
      const header = fs.readFileSync(stagedProject).subarray(0, 7).toString('ascii');
      if (header !== 'BLENDER') throw new Error('Blender did not write a valid .blend file header');
      fs.mkdirSync(path.dirname(projectAbs), { recursive: true });
      const tmpDst = projectAbs + `.tmp-${crypto.randomUUID()}`;
      fs.copyFileSync(stagedProject, tmpDst, fs.constants.COPYFILE_EXCL);
      fs.renameSync(tmpDst, projectAbs);
    }

    if (req.operation === 'render') {
      for (let idx = 0; idx < renderTargets.length; idx++) {
        const srcPng = path.join(ioDir, `render_${idx}.png`);
        regularFile(srcPng, 32 * 1024 * 1024);
        if (fs.readFileSync(srcPng).subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
          throw new Error(`Render ${renderTargets[idx].output} is not a valid PNG`);
        }
        const dst = renderPath(renderTargets[idx].output);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        const tmpDst = dst + `.tmp-${crypto.randomUUID()}`;
        fs.copyFileSync(srcPng, tmpDst, fs.constants.COPYFILE_EXCL);
        fs.renameSync(tmpDst, dst);
      }
    }

    return {
      ...workerResponse.result,
      project: req.project,
      projectSha256: fs.existsSync(projectAbs) ? fileHash(projectAbs) : null,
      imageId: pack.imageId,
      durationMs: performance.now() - started,
      releaseVerdict: 'NOT_EVALUATED',
    };
  } finally {
    spawnSync('docker', ['rm', '-f', containerName], { encoding: 'utf8', timeout: 10000 });
    fs.rmSync(job, { recursive: true, force: true });
  }
}

export function installBlenderPack(sourcePackDir, targetWorkspace) {
  const source = loadBlenderPack(sourcePackDir);
  targetWorkspace = fs.realpathSync(targetWorkspace);
  const base = path.join(targetWorkspace, '.harnesses');
  fs.mkdirSync(base, { recursive: true });
  if (fs.lstatSync(base).isSymbolicLink()) throw new Error('Harness directory cannot be a symlink');
  const destination = path.join(base, source.id);
  if (fs.existsSync(destination)) throw new Error('Blender studio pack already installed in target workspace');
  fs.mkdirSync(destination);
  for (const file of [...BLENDER_FILES, 'capability.json', 'validation.json']) {
    const srcFile = path.join(source.packDir, file);
    if (fs.existsSync(srcFile)) fs.copyFileSync(srcFile, path.join(destination, file), fs.constants.COPYFILE_EXCL);
  }
  const config = blenderHostConfiguration(destination, targetWorkspace);
  fs.writeFileSync(path.join(destination, 'claude.mcp.json'), JSON.stringify(config.claude, null, 2) + '\n');
  fs.writeFileSync(path.join(destination, 'codex.mcp.toml'), config.codex);
  fs.writeFileSync(path.join(destination, 'gemini.mcp.json'), JSON.stringify(config.gemini, null, 2) + '\n');
  loadBlenderPack(destination);
  return { id: source.id, packDir: destination, imageId: source.imageId, rebuilt: false, configuration: config, releaseVerdict: 'NOT_EVALUATED' };
}
