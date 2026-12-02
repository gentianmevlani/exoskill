import test from 'node:test';
import assert from 'node:assert/strict';
import { BLENDER_TOOLS, validateBlenderCall } from '../src/capability/blender/tools.js';
import { blenderContainerArgs } from '../src/capability/blender/runtime.js';
import { handleBlenderMessage } from '../src/capability/blender/mcp.js';
import { blenderRecipe, isBlenderRepository } from '../src/capability/blender/compiler.js';

test('Blender studio recipe pins upstream GitHub commit and CLI flags', () => {
  assert.equal(isBlenderRepository('https://github.com/blender/blender'), true);
  assert.equal(isBlenderRepository('https://github.com/blender/blender.git'), true);
  assert.equal(isBlenderRepository('https://github.com/attacker/blender'), false);
  const spec = blenderRecipe();
  assert.match(spec.commit, /^[a-f0-9]{40}$/);
  assert.match(spec.baseImage, /@sha256:[a-f0-9]{64}$/);
  assert.ok(spec.inspectFiles[0].requiredFlags.includes('--background'));
  assert.ok(spec.inspectFiles[0].requiredFlags.includes('--factory-startup'));
});

test('Blender tool validation enforces metric bounds, shapes, file extensions, and rejects unknown fields', () => {
  const okScene = validateBlenderCall('blender_create_scene', { project: 'gearbox.blend', width: 640, height: 360, samples: 16 });
  assert.equal(okScene.operation, 'create_scene');
  assert.throws(() => validateBlenderCall('blender_create_scene', { project: 'gearbox.py' }), /\.blend/);
  assert.throws(() => validateBlenderCall('blender_create_scene', { project: 'a.blend', shell: 'sh' }), /Unknown argument/);
  assert.throws(() => validateBlenderCall('blender_create_scene', { project: 'a.blend', samples: 999 }), /Invalid samples/);

  const okComp = validateBlenderCall('blender_add_components', {
    project: 'gearbox.blend',
    components: [{ name: 'sun_gear', shape: 'gear', dimensions: [0.06, 0.06, 0.036], location: [0, 0, 0.055], teeth: 16 }],
  });
  assert.equal(okComp.components.length, 1);
  assert.throws(() => validateBlenderCall('blender_add_components', {
    project: 'gearbox.blend',
    components: [{ name: 'bad', shape: 'python_exec', dimensions: [0.1, 0.1, 0.1], location: [0, 0, 0] }],
  }), /Invalid component/);
  assert.throws(() => validateBlenderCall('blender_add_components', {
    project: 'gearbox.blend',
    components: [{ name: 'zero', shape: 'box', dimensions: [0, 0.1, 0.1], location: [0, 0, 0] }],
  }), /Invalid component/);

  assert.throws(() => validateBlenderCall('blender_render', {
    project: 'gearbox.blend',
    renders: [{ frame: 1, output: 'out.jpg' }],
  }), /\.png/);
  assert.throws(() => validateBlenderCall('blender_render', {
    project: 'gearbox.blend',
    renders: [{ frame: 1, output: 'dup.png' }, { frame: 2, output: 'dup.png' }],
  }), /Duplicate render/);
  assert.throws(() => validateBlenderCall('shell', { project: 'a.blend' }), /Unsupported tool/);
});

test('Blender container policy enforces offline, read-only, non-root, dropped caps, and immutable digest', () => {
  const args = blenderContainerArgs({
    image: 'sha256:' + 'a'.repeat(64),
    name: 'test-blender',
    mounts: [{ source: '/tmp/worker.py', target: '/opt/worker.py', readonly: true }],
  });
  for (const flag of ['--network=none', '--read-only', '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pull=never']) {
    assert.ok(args.includes(flag), `Missing security flag ${flag}`);
  }
  assert.throws(() => blenderContainerArgs({ image: 'blender:latest', name: 'bad', mounts: [] }), /immutable/);
});

test('Blender MCP server advertises all 6 studio tools and handles invalid calls safely', () => {
  const ctx = { packDir: '/nonexistent-blender-pack', workspace: process.cwd() };
  const listed = handleBlenderMessage({ id: 1, method: 'tools/list' }, ctx);
  assert.deepEqual(listed.result.tools.map((t) => t.name), BLENDER_TOOLS.map((t) => t.name));
  assert.equal(listed.result.tools.length, 6);
  const bad = handleBlenderMessage({ id: 2, method: 'tools/call', params: { name: 'run_shell', arguments: {} } }, ctx);
  assert.equal(bad.result.isError, true);
  assert.equal(handleBlenderMessage({ method: 'notifications/initialized' }, ctx), null);
});
