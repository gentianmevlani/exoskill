// Compiler for GitHub (https://github.com/blender/blender) -> isolated reusable Blender 3D Studio pack.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { docker, dockerPlatform, execute, fileHash, imageInfo, readJson, sha256, writeJson } from '../common.js';
import { BLENDER_FILES, blenderHostConfiguration, executeBlenderTool } from './runtime.js';

const recipeDir = fileURLToPath(new URL('../../../harnesses/blender/', import.meta.url));
export const blenderRecipe = () => readJson(path.join(recipeDir, 'recipe.json'));

export function isBlenderRepository(url) {
  return url === 'https://github.com/blender/blender' || url === 'https://github.com/blender/blender.git';
}

function discoverUpstreamBlender(spec) {
  const inspected = {};
  for (const fileSpec of spec.inspectFiles) {
    const raw = execute('gh', ['api', `repos/blender/blender/contents/${fileSpec.path}?ref=${spec.commit}`], { timeout: 30000 }).stdout;
    const meta = JSON.parse(raw);
    if (meta.sha !== fileSpec.gitBlobSha) throw new Error(`Upstream ${fileSpec.path} blob SHA mismatch`);
    const text = Buffer.from(meta.content, 'base64').toString('utf8');
    const missing = fileSpec.requiredFlags.filter((flag) => !text.includes(`"${flag}"`));
    if (missing.length) throw new Error(`Required CLI flags missing in ${fileSpec.path}: ${missing.join(', ')}`);
    inspected[fileSpec.path] = { gitBlobSha: meta.sha, bytes: meta.size, sha256: sha256(text), verifiedFlags: fileSpec.requiredFlags };
  }
  return {
    schema: 'exoskill.studio-discovery/v1',
    repository: spec.repository,
    tag: spec.tag,
    commit: spec.commit,
    inspected,
    boundaries: {
      sourceExecutedOnHost: false,
      arbitraryRepositorySupport: false,
      intent: 'Reviewed studio adapter class pinned to upstream Blender v3.4.1 CLI flags.',
    },
  };
}

export function validateBlenderPack(packDir) {
  const workspace = fs.mkdtempSync(path.join(path.dirname(fs.realpathSync(packDir)), '.blender-selftest-'));
  try {
    const scene = executeBlenderTool(packDir, workspace, 'blender_create_scene', {
      project: 'selftest.blend', width: 256, height: 144, samples: 8, frame_start: 1, frame_end: 10,
    });
    assert.match(scene.blender_version, /^3\.4/);
    executeBlenderTool(packDir, workspace, 'blender_create_materials', {
      project: 'selftest.blend',
      materials: [{ name: 'steel', base_color: [0.7, 0.72, 0.76], metallic: 0.9, roughness: 0.25 }],
    });
    const added = executeBlenderTool(packDir, workspace, 'blender_add_components', {
      project: 'selftest.blend',
      components: [{ name: 'test_gear', shape: 'gear', dimensions: [0.12, 0.12, 0.03], location: [0, 0, 0.015], material: 'steel', teeth: 16 }],
    });
    assert.equal(added.total_meshes, 1);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(added.added[0].dimensions[i] - [0.12, 0.12, 0.03][i]) < 0.001);
    const anim = executeBlenderTool(packDir, workspace, 'blender_animate_camera', {
      project: 'selftest.blend', mode: 'orbit', target: [0, 0, 0.015], radius: 0.3, start_angle_deg: 0, end_angle_deg: 90, frame_start: 1, frame_end: 10,
    });
    assert.notDeepEqual(anim.sampled_positions['1'], anim.sampled_positions['10']);
    // More orbit steps than frames must not stack two keyframes on one frame
    const dense = executeBlenderTool(packDir, workspace, 'blender_animate_camera', {
      project: 'selftest.blend', mode: 'orbit', target: [0, 0, 0.015], radius: 0.3, start_angle_deg: 0, end_angle_deg: 90, frame_start: 1, frame_end: 10, keyframe_steps: 24,
    });
    assert.equal(dense.keyframe_count, 10, 'Orbit keyframes collided on integer frames');
    const rendered = executeBlenderTool(packDir, workspace, 'blender_render', {
      project: 'selftest.blend', renders: [{ frame: 1, output: 'selftest.png' }], samples: 8,
    });
    assert.ok(rendered.renders[0].luminance_stddev > 0.01, 'Self-test render appears blank/uniform');
    const inspected = executeBlenderTool(packDir, workspace, 'blender_inspect_project', { project: 'selftest.blend' });
    assert.equal(inspected.mesh_count, 1);
    assert.equal(inspected.meshes[0].name, 'test_gear');
    const tracking = inspected.camera?.constraints?.find((c) => c.type === 'TRACK_TO');
    assert.ok(tracking && tracking.target_location.every((v, i) => Math.abs(v - [0, 0, 0.015][i]) < 1e-4), 'Inspect does not report the TRACK_TO target');
    // overwrite on create_scene must also create a project that does not exist yet
    const fresh = executeBlenderTool(packDir, workspace, 'blender_create_scene', { project: 'fresh.blend', overwrite: true });
    assert.ok(fresh.projectSha256, 'create_scene overwrite did not create a missing project');
    // Confirm overwrite protection on render outputs
    let overwriteDenied = false;
    try { executeBlenderTool(packDir, workspace, 'blender_render', { project: 'selftest.blend', renders: [{ frame: 1, output: 'selftest.png' }] }); }
    catch (e) { overwriteDenied = /already exists/.test(e.message); }
    assert.ok(overwriteDenied, 'Render overwrite was not denied');
    // Confirm explicit opt-in overwrite replaces the PNG in place
    fs.writeFileSync(path.join(workspace, 'selftest.png'), 'stale');
    executeBlenderTool(packDir, workspace, 'blender_render', { project: 'selftest.blend', renders: [{ frame: 1, output: 'selftest.png' }], samples: 8, overwrite: true });
    const replaced = fs.readFileSync(path.join(workspace, 'selftest.png')).subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    assert.ok(replaced, 'Opt-in render overwrite did not replace the PNG');
    let symlinkDenied = false;
    fs.symlinkSync(path.join(workspace, 'selftest.png'), path.join(workspace, 'link.png'));
    try { executeBlenderTool(packDir, workspace, 'blender_render', { project: 'selftest.blend', renders: [{ frame: 1, output: 'link.png' }], overwrite: true }); }
    catch (e) { symlinkDenied = /Symlink/.test(e.message); }
    assert.ok(symlinkDenied, 'Opt-in overwrite followed a symlink');
    // Framing report: the orbit above keeps the gear in frame on all 10 frames;
    // a 200 mm lens crops it, and re-animating at the reported fit_lens_mm
    // brings it back. Inspect reports the same.
    assert.ok(anim.framing?.all_inside && anim.framing.frames_checked === 10, 'Framing report missing or wrong for an in-frame orbit');
    const orbit = { project: 'selftest.blend', mode: 'orbit', target: [0, 0, 0.015], radius: 0.3, start_angle_deg: 0, end_angle_deg: 90, frame_start: 1, frame_end: 10 };
    const tight = executeBlenderTool(packDir, workspace, 'blender_animate_camera', { ...orbit, lens_mm: 200 });
    assert.ok(!tight.framing.all_inside && tight.framing.cut[0]?.object === 'test_gear' && tight.framing.fit_lens_mm < 200, 'Framing report missed a cropped gear');
    const fitted = executeBlenderTool(packDir, workspace, 'blender_animate_camera', { ...orbit, lens_mm: tight.framing.fit_lens_mm });
    assert.ok(fitted.framing.all_inside && Math.abs(fitted.framing.fit_lens_mm - tight.framing.fit_lens_mm) < 0.2, 'fit_lens_mm does not frame the gear');
    const inspectedFraming = executeBlenderTool(packDir, workspace, 'blender_inspect_project', { project: 'selftest.blend' }).framing;
    assert.ok(inspectedFraming?.all_inside && inspectedFraming.lens_mm === fitted.framing.lens_mm, 'Inspect framing disagrees with animate_camera');
    return {
      result: 'pass',
      id: 'blender-studio',
      blenderVersion: scene.blender_version,
      meshCount: inspected.mesh_count,
      renderBytes: rendered.renders[0].bytes,
      renderStddev: rendered.renders[0].luminance_stddev,
      overwriteDenied,
      optInOverwriteReplaced: replaced,
      createSceneOverwriteCreatesMissing: Boolean(fresh.projectSha256),
      orbitKeyframesUnique: dense.keyframe_count === 10,
      inspectReportsTracking: Boolean(tracking),
      overwriteSymlinkDenied: symlinkDenied,
      framingFitLensMm: tight.framing.fit_lens_mm,
      releaseVerdict: 'NOT_EVALUATED',
    };
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

export function importBlenderStudio({ repository, workspace, onProgress = () => {} }) {
  if (!isBlenderRepository(repository)) throw new Error('Expected https://github.com/blender/blender');
  const spec = blenderRecipe();
  workspace = fs.realpathSync(workspace);
  if (dockerPlatform() !== spec.platform) throw new Error(`Blender studio requires ${spec.platform} Docker`);
  const base = path.join(workspace, '.harnesses');
  fs.mkdirSync(base, { recursive: true });
  if (fs.lstatSync(base).isSymbolicLink()) throw new Error('Harness directory cannot be a symlink');
  const target = path.join(base, spec.id);
  if (fs.existsSync(target)) throw new Error('Capability already exists; refusing to overwrite');

  const started = performance.now();
  const timings = {};
  const mark = (label, fn) => {
    onProgress(label);
    const t0 = performance.now();
    const val = fn();
    timings[label] = performance.now() - t0;
    return val;
  };

  const job = fs.mkdtempSync(path.join(base, '.compile-blender-'));
  const stage = path.join(job, 'pack');
  fs.mkdirSync(stage);
  try {
    const discovery = mark('discover-github', () => discoverUpstreamBlender(spec));
    writeJson(path.join(stage, 'discovery.json'), discovery);
    writeJson(path.join(stage, 'recipe.json'), spec);
    const dockerfileSrc = path.join(recipeDir, 'Runtime.Dockerfile');
    fs.copyFileSync(dockerfileSrc, path.join(stage, 'Runtime.Dockerfile'));

    const runtime = mark('prepare-blender-runtime', () => {
      const tag = `exoskill-blender-runtime:${fileHash(dockerfileSrc).slice(0, 16)}`;
      let info, cacheUsed = true;
      try { info = imageInfo(tag); }
      catch {
        cacheUsed = false;
        docker(['build', '--platform', spec.platform, '--tag', tag, '--file', dockerfileSrc, recipeDir], { timeout: 600000 });
        info = imageInfo(tag);
      }
      return { imageId: info.Id, cacheUsed };
    });

    mark('integrate', () => {
      fs.copyFileSync(new URL('../common.js', import.meta.url), path.join(stage, 'common.js'));
      for (const name of ['tools.js', 'runtime.js', 'mcp.js', 'studio_worker.py']) {
        fs.copyFileSync(new URL(name, import.meta.url), path.join(stage, name));
      }
      writeJson(path.join(stage, 'package.json'), { type: 'module', private: true });
      fs.writeFileSync(path.join(stage, 'SKILL.md'), [
        '---',
        'name: blender-studio',
        'description: Create, animate, inspect, and render editable 3D mechanical projects in isolated headless Blender.',
        '---',
        'Use blender_create_scene, blender_create_materials, blender_add_components, blender_animate_camera, blender_render, and blender_inspect_project.',
        'All coordinates and dimensions are metric (meters). Always inspect the generated .blend project before finishing.',
      ].join('\n') + '\n');
      const versionOut = docker(['run', '--rm', '--network=none', '--read-only', '--user=65534:65534', runtime.imageId, '/usr/bin/blender', '--version'], { timeout: 30000 }).stdout.trim();
      writeJson(path.join(stage, 'environment.json'), {
        runtimeImageId: runtime.imageId,
        baseImage: spec.baseImage,
        platform: spec.platform,
        blenderVersion: versionOut.split('\n')[0],
        imageCacheUsed: runtime.cacheUsed,
        isolation: { network: 'none', user: '65534:65534', rootFilesystem: 'read-only', capabilities: 'dropped' },
      });
      writeJson(path.join(stage, 'capability.json'), {
        schema: 'exoskill.blender-studio/v1',
        id: spec.id,
        version: '0.1.0',
        repository: spec.repository,
        tag: spec.tag,
        commit: spec.commit,
        imageId: runtime.imageId,
        platform: spec.platform,
        files: Object.fromEntries(BLENDER_FILES.map((file) => [file, fileHash(path.join(stage, file))])),
        compatibility: { transport: 'MCP stdio', hosts: ['claude', 'codex', 'gemini'] },
        releaseVerdict: 'NOT_EVALUATED',
      });
    });

    const validation = mark('validate-real-blender', () => validateBlenderPack(stage));
    writeJson(path.join(stage, 'validation.json'), validation);
    timings.totalMs = performance.now() - started;
    const manifest = readJson(path.join(stage, 'capability.json'));
    manifest.preparation = { timings, imageCacheUsed: runtime.cacheUsed, validationSha256: fileHash(path.join(stage, 'validation.json')) };
    fs.writeFileSync(path.join(stage, 'capability.json'), JSON.stringify(manifest, null, 2) + '\n');

    fs.mkdirSync(target);
    for (const file of [...BLENDER_FILES, 'capability.json', 'validation.json']) {
      fs.copyFileSync(path.join(stage, file), path.join(target, file), fs.constants.COPYFILE_EXCL);
    }
    const config = blenderHostConfiguration(target, workspace);
    fs.writeFileSync(path.join(target, 'claude.mcp.json'), JSON.stringify(config.claude, null, 2) + '\n');
    fs.writeFileSync(path.join(target, 'codex.mcp.toml'), config.codex);
    fs.writeFileSync(path.join(target, 'gemini.mcp.json'), JSON.stringify(config.gemini, null, 2) + '\n');

    return { packDir: target, imageId: runtime.imageId, preparation: timings, imageCacheUsed: runtime.cacheUsed, validation, configuration: config, releaseVerdict: 'NOT_EVALUATED' };
  } finally {
    fs.rmSync(job, { recursive: true, force: true });
  }
}
