// Typed tool schemas and strict validation for the ExoSkill Blender 3D Studio pack.
const num = (minimum, maximum, integer = false) => ({ type: integer ? 'integer' : 'number', minimum, maximum });
const vec3 = (min, max) => ({ type: 'array', minItems: 3, maxItems: 3, items: num(min, max) });
const rgb = () => ({ type: 'array', minItems: 3, maxItems: 3, items: num(0, 1) });
const objSchema = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required });

export const SHAPES = Object.freeze(['box', 'cylinder', 'cone', 'sphere', 'hollow_cylinder', 'collar', 'tube', 'gear', 'torus']);

export const BLENDER_TOOLS = [
  {
    name: 'blender_create_scene',
    description: 'Initialize a new editable metric .blend project with Cycles CPU rendering, 3-point studio lighting, and a camera.',
    inputSchema: objSchema({
      project: { type: 'string', description: 'Workspace-relative .blend file path (e.g. assembly.blend).' },
      width: num(64, 1920, true),
      height: num(64, 1080, true),
      samples: num(1, 128, true),
      fps: num(1, 60, true),
      frame_start: num(1, 1000, true),
      frame_end: num(1, 1000, true),
      camera_lens_mm: num(14, 200),
      focus_target: vec3(-50, 50),
      background_color: rgb(),
      overwrite: { type: 'boolean' },
    }, ['project']),
  },
  {
    name: 'blender_create_materials',
    description: 'Create or update one or more Principled BSDF materials inside an existing .blend project.',
    inputSchema: objSchema({
      project: { type: 'string', description: 'Workspace-relative .blend file path.' },
      materials: {
        type: 'array',
        minItems: 1,
        maxItems: 24,
        items: objSchema({
          name: { type: 'string' },
          base_color: rgb(),
          metallic: num(0, 1),
          roughness: num(0, 1),
          clearcoat: num(0, 1),
          emission_color: rgb(),
          emission_strength: num(0, 20),
        }, ['name', 'base_color']),
      },
    }, ['project', 'materials']),
  },
  {
    name: 'blender_add_components',
    description: 'Add one or more named 3D mechanical mesh components (box, cylinder, hollow_cylinder, collar, tube, gear, cone, sphere, torus) with exact metric dimensions [dx, dy, dz] in meters to an existing .blend project.',
    inputSchema: objSchema({
      project: { type: 'string', description: 'Workspace-relative .blend file path.' },
      components: {
        type: 'array',
        minItems: 1,
        maxItems: 32,
        items: objSchema({
          name: { type: 'string' },
          shape: { type: 'string', enum: [...SHAPES] },
          dimensions: vec3(0.001, 100),
          location: vec3(-100, 100),
          rotation_deg: vec3(-360, 360),
          material: { type: 'string' },
          parent: { type: 'string' },
          bevel: num(0, 0.12),
          segments: num(12, 96, true),
          wall_ratio: num(0.05, 0.45),
          teeth: num(8, 48, true),
          bore_ratio: num(0.1, 0.6),
          top_ratio: num(0, 0.5),
        }, ['name', 'shape', 'dimensions', 'location']),
      },
    }, ['project', 'components']),
  },
  {
    name: 'blender_animate_camera',
    description: 'Animate the active camera with a smooth orbit or explicit keyframes tracking a 3D target point in the .blend project. The result includes a framing report checked on every frame of the range: whether every mesh stays fully inside the frame, which meshes leave it (edge, frames, worst % inside), and fit_lens_mm, the longest lens that keeps everything in frame on this camera path. Check it before rendering.',
    inputSchema: objSchema({
      project: { type: 'string', description: 'Workspace-relative .blend file path.' },
      mode: { type: 'string', enum: ['orbit', 'keyframes'] },
      target: vec3(-100, 100),
      lens_mm: num(14, 200),
      frame_start: num(1, 1000, true),
      frame_end: num(2, 1000, true),
      radius: { ...num(0.05, 100), description: 'Orbit: horizontal distance from the target (m).' },
      start_angle_deg: num(-720, 720),
      end_angle_deg: num(-720, 720),
      height_start: { ...num(-50, 50), description: 'Orbit: camera height ABOVE the target point at frame_start (m), not absolute z.' },
      height_end: { ...num(-50, 50), description: 'Orbit: camera height ABOVE the target point at frame_end (m), not absolute z.' },
      keyframe_steps: num(2, 48, true),
      keyframes: {
        type: 'array',
        minItems: 2,
        maxItems: 64,
        items: objSchema({
          frame: num(1, 1000, true),
          location: vec3(-100, 100),
        }, ['frame', 'location']),
      },
    }, ['project']),
  },
  {
    name: 'blender_render',
    description: 'Render one or more frames from an existing .blend project to PNG files using headless Cycles CPU rendering. Existing PNG outputs are never replaced unless overwrite is true (use it to re-render after editing a project).',
    inputSchema: objSchema({
      project: { type: 'string', description: 'Workspace-relative .blend file path.' },
      renders: {
        type: 'array',
        minItems: 1,
        maxItems: 24,
        items: objSchema({
          frame: num(1, 1000, true),
          output: { type: 'string', description: 'Workspace-relative .png path.' },
        }, ['frame', 'output']),
      },
      width: num(64, 1920, true),
      height: num(64, 1080, true),
      samples: num(1, 128, true),
      overwrite: { type: 'boolean', description: 'Replace existing PNG outputs (default false: an existing output is an error).' },
    }, ['project', 'renders']),
  },
  {
    name: 'blender_inspect_project',
    description: 'Inspect an existing .blend file in headless Blender: returns exact mesh count, evaluated world-space bounding-box dimensions, materials, camera animation keyframes/positions, and the same per-frame framing report as blender_animate_camera (useful after adding or moving components).',
    inputSchema: objSchema({
      project: { type: 'string', description: 'Workspace-relative .blend file path.' },
    }, ['project']),
  },
];

const ident = (value, max = 96) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
const checkNum = (v, min, max, int = false) => typeof v === 'number' && Number.isFinite(v) && (!int || Number.isInteger(v)) && v >= min && v <= max;
const checkVec = (v, min, max) => Array.isArray(v) && v.length === 3 && v.every((x) => checkNum(x, min, max));
const checkKeys = (obj, allowed) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Expected arguments object');
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw new Error(`Unknown argument: ${k}`);
};

export function validateBlenderCall(toolName, given) {
  const tool = BLENDER_TOOLS.find((t) => t.name === toolName);
  if (!tool) throw new Error(`Unsupported tool: ${toolName}`);
  checkKeys(given, Object.keys(tool.inputSchema.properties));
  if (!ident(given.project, 240) || !given.project.endsWith('.blend')) throw new Error('project must be a relative .blend path');

  if (toolName === 'blender_create_scene') {
    const out = { operation: 'create_scene', project: given.project };
    if (given.width !== undefined) { if (!checkNum(given.width, 64, 1920, true)) throw new Error('Invalid width'); out.width = given.width; }
    if (given.height !== undefined) { if (!checkNum(given.height, 64, 1080, true)) throw new Error('Invalid height'); out.height = given.height; }
    if (given.samples !== undefined) { if (!checkNum(given.samples, 1, 128, true)) throw new Error('Invalid samples'); out.samples = given.samples; }
    if (given.fps !== undefined) { if (!checkNum(given.fps, 1, 60, true)) throw new Error('Invalid fps'); out.fps = given.fps; }
    if (given.frame_start !== undefined) { if (!checkNum(given.frame_start, 1, 1000, true)) throw new Error('Invalid frame_start'); out.frame_start = given.frame_start; }
    if (given.frame_end !== undefined) { if (!checkNum(given.frame_end, 1, 1000, true)) throw new Error('Invalid frame_end'); out.frame_end = given.frame_end; }
    if (out.frame_start && out.frame_end && out.frame_end < out.frame_start) throw new Error('frame_end must be >= frame_start');
    if (given.camera_lens_mm !== undefined) { if (!checkNum(given.camera_lens_mm, 14, 200)) throw new Error('Invalid camera_lens_mm'); out.camera_lens_mm = given.camera_lens_mm; }
    if (given.focus_target !== undefined) { if (!checkVec(given.focus_target, -50, 50)) throw new Error('Invalid focus_target'); out.focus_target = given.focus_target; }
    if (given.background_color !== undefined) { if (!checkVec(given.background_color, 0, 1)) throw new Error('Invalid background_color'); out.background_color = given.background_color; }
    if (given.overwrite !== undefined) { if (typeof given.overwrite !== 'boolean') throw new Error('Invalid overwrite'); out.overwrite = given.overwrite; }
    return out;
  }

  if (toolName === 'blender_create_materials') {
    if (!Array.isArray(given.materials) || given.materials.length < 1 || given.materials.length > 24) throw new Error('Provide 1-24 materials');
    const materials = given.materials.map((m) => {
      checkKeys(m, ['name', 'base_color', 'metallic', 'roughness', 'clearcoat', 'emission_color', 'emission_strength']);
      if (!ident(m.name) || !checkVec(m.base_color, 0, 1)) throw new Error('Invalid material name or base_color');
      const item = { name: m.name, base_color: m.base_color };
      if (m.metallic !== undefined) { if (!checkNum(m.metallic, 0, 1)) throw new Error('Invalid metallic'); item.metallic = m.metallic; }
      if (m.roughness !== undefined) { if (!checkNum(m.roughness, 0, 1)) throw new Error('Invalid roughness'); item.roughness = m.roughness; }
      if (m.clearcoat !== undefined) { if (!checkNum(m.clearcoat, 0, 1)) throw new Error('Invalid clearcoat'); item.clearcoat = m.clearcoat; }
      if (m.emission_color !== undefined) { if (!checkVec(m.emission_color, 0, 1)) throw new Error('Invalid emission_color'); item.emission_color = m.emission_color; }
      if (m.emission_strength !== undefined) { if (!checkNum(m.emission_strength, 0, 20)) throw new Error('Invalid emission_strength'); item.emission_strength = m.emission_strength; }
      return item;
    });
    return { operation: 'create_materials', project: given.project, materials };
  }

  if (toolName === 'blender_add_components') {
    if (!Array.isArray(given.components) || given.components.length < 1 || given.components.length > 32) throw new Error('Provide 1-32 components');
    const allowed = ['name', 'shape', 'dimensions', 'location', 'rotation_deg', 'material', 'parent', 'bevel', 'segments', 'wall_ratio', 'teeth', 'bore_ratio', 'top_ratio'];
    const components = given.components.map((c) => {
      checkKeys(c, allowed);
      if (!ident(c.name) || !SHAPES.includes(c.shape) || !checkVec(c.dimensions, 0.001, 100) || !checkVec(c.location, -100, 100)) {
        throw new Error(`Invalid component definition: ${c?.name || '(unnamed)'}`);
      }
      const item = { name: c.name, shape: c.shape, dimensions: c.dimensions, location: c.location };
      if (c.rotation_deg !== undefined) { if (!checkVec(c.rotation_deg, -360, 360)) throw new Error('Invalid rotation_deg'); item.rotation_deg = c.rotation_deg; }
      if (c.material !== undefined) { if (!ident(c.material)) throw new Error('Invalid material'); item.material = c.material; }
      if (c.parent !== undefined) { if (!ident(c.parent)) throw new Error('Invalid parent'); item.parent = c.parent; }
      if (c.bevel !== undefined) { if (!checkNum(c.bevel, 0, 0.12)) throw new Error('Invalid bevel'); item.bevel = c.bevel; }
      if (c.segments !== undefined) { if (!checkNum(c.segments, 12, 96, true)) throw new Error('Invalid segments'); item.segments = c.segments; }
      if (c.wall_ratio !== undefined) { if (!checkNum(c.wall_ratio, 0.05, 0.45)) throw new Error('Invalid wall_ratio'); item.wall_ratio = c.wall_ratio; }
      if (c.teeth !== undefined) { if (!checkNum(c.teeth, 8, 48, true)) throw new Error('Invalid teeth'); item.teeth = c.teeth; }
      if (c.bore_ratio !== undefined) { if (!checkNum(c.bore_ratio, 0.1, 0.6)) throw new Error('Invalid bore_ratio'); item.bore_ratio = c.bore_ratio; }
      if (c.top_ratio !== undefined) { if (!checkNum(c.top_ratio, 0, 0.5)) throw new Error('Invalid top_ratio'); item.top_ratio = c.top_ratio; }
      return item;
    });
    return { operation: 'add_components', project: given.project, components };
  }

  if (toolName === 'blender_animate_camera') {
    const mode = given.mode || 'orbit';
    if (!['orbit', 'keyframes'].includes(mode)) throw new Error('Invalid animation mode');
    const out = { operation: 'animate_camera', project: given.project, mode };
    if (given.target !== undefined) { if (!checkVec(given.target, -100, 100)) throw new Error('Invalid target'); out.target = given.target; }
    if (given.lens_mm !== undefined) { if (!checkNum(given.lens_mm, 14, 200)) throw new Error('Invalid lens_mm'); out.lens_mm = given.lens_mm; }
    if (given.frame_start !== undefined) { if (!checkNum(given.frame_start, 1, 1000, true)) throw new Error('Invalid frame_start'); out.frame_start = given.frame_start; }
    if (given.frame_end !== undefined) { if (!checkNum(given.frame_end, 2, 1000, true)) throw new Error('Invalid frame_end'); out.frame_end = given.frame_end; }
    if (out.frame_start && out.frame_end && out.frame_end <= out.frame_start) throw new Error('frame_end must be > frame_start');
    if (mode === 'orbit') {
      if (given.radius !== undefined) { if (!checkNum(given.radius, 0.05, 100)) throw new Error('Invalid radius'); out.radius = given.radius; }
      if (given.start_angle_deg !== undefined) { if (!checkNum(given.start_angle_deg, -720, 720)) throw new Error('Invalid start_angle_deg'); out.start_angle_deg = given.start_angle_deg; }
      if (given.end_angle_deg !== undefined) { if (!checkNum(given.end_angle_deg, -720, 720)) throw new Error('Invalid end_angle_deg'); out.end_angle_deg = given.end_angle_deg; }
      if (given.height_start !== undefined) { if (!checkNum(given.height_start, -50, 50)) throw new Error('Invalid height_start'); out.height_start = given.height_start; }
      if (given.height_end !== undefined) { if (!checkNum(given.height_end, -50, 50)) throw new Error('Invalid height_end'); out.height_end = given.height_end; }
      if (given.keyframe_steps !== undefined) { if (!checkNum(given.keyframe_steps, 2, 48, true)) throw new Error('Invalid keyframe_steps'); out.keyframe_steps = given.keyframe_steps; }
    } else {
      if (!Array.isArray(given.keyframes) || given.keyframes.length < 2 || given.keyframes.length > 64) throw new Error('keyframes mode requires 2-64 keyframes');
      out.keyframes = given.keyframes.map((kf) => {
        checkKeys(kf, ['frame', 'location']);
        if (!checkNum(kf.frame, 1, 1000, true) || !checkVec(kf.location, -100, 100)) throw new Error('Invalid keyframe');
        return { frame: kf.frame, location: kf.location };
      });
    }
    return out;
  }

  if (toolName === 'blender_render') {
    if (!Array.isArray(given.renders) || given.renders.length < 1 || given.renders.length > 24) throw new Error('Provide 1-24 renders');
    const seen = new Set();
    const renders = given.renders.map((r) => {
      checkKeys(r, ['frame', 'output']);
      if (!checkNum(r.frame, 1, 1000, true) || !ident(r.output, 240) || !r.output.endsWith('.png')) throw new Error('Each render needs integer frame and .png output');
      if (seen.has(r.output)) throw new Error(`Duplicate render output: ${r.output}`);
      seen.add(r.output);
      return { frame: r.frame, output: r.output };
    });
    const out = { operation: 'render', project: given.project, renders };
    if (given.overwrite !== undefined) { if (typeof given.overwrite !== 'boolean') throw new Error('Invalid overwrite'); out.overwrite = given.overwrite; }
    if (given.width !== undefined) { if (!checkNum(given.width, 64, 1920, true)) throw new Error('Invalid width'); out.width = given.width; }
    if (given.height !== undefined) { if (!checkNum(given.height, 64, 1080, true)) throw new Error('Invalid height'); out.height = given.height; }
    if (given.samples !== undefined) { if (!checkNum(given.samples, 1, 128, true)) throw new Error('Invalid samples'); out.samples = given.samples; }
    return out;
  }

  return { operation: 'inspect_project', project: given.project };
}
