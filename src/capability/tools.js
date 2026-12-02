const number = (minimum, maximum, integer = false) => ({ type: integer ? 'integer' : 'number', minimum, maximum });
const common = { input: { type: 'string' }, output: { type: 'string' } };
export const TOOLS = [
  {
    name: 'video_generate',
    description: 'Create a silent MP4 test clip with a color or test pattern. Local workspace output only; never overwrites.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['output'], properties: {
      output: common.output, width: number(16, 1920, true), height: number(16, 1920, true),
      duration: number(0.1, 60), fps: number(1, 60, true), pattern: { type: 'string', enum: ['testsrc2', 'blue', 'red'] },
    } },
  },
  {
    name: 'video_transform',
    description: 'Transform one local MP4 (MPEG-4 or H.264) into silent MPEG-4 MP4, or a PNG thumbnail. No URLs, shell commands, arbitrary filters, or overwrite.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['input', 'output', 'operation'], properties: {
      ...common, operation: { type: 'string', enum: ['resize', 'trim', 'grayscale', 'hflip', 'vflip', 'rotate90', 'crop', 'speed', 'fps', 'thumbnail'] },
      width: number(16, 1920, true), height: number(16, 1920, true), x: number(0, 1920, true), y: number(0, 1920, true),
      start: number(0, 60), duration: number(0.1, 60), fps: number(1, 60, true), factor: number(0.25, 4),
    } },
  },
  {
    name: 'video_probe', description: 'Inspect local media dimensions, codec, frame rate and duration inside the isolated runtime.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['input'], properties: { input: common.input } },
  },
];

export function validateCall(name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unsupported tool: ${name}`);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object');
  const schema = tool.inputSchema;
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument: ${key}`);
    const spec = schema.properties[key];
    const value = args[key];
    if (spec.type === 'string' && (typeof value !== 'string' || !value || value.length > 1024)) throw new Error(`Invalid ${key}`);
    if (['number', 'integer'].includes(spec.type) && (!Number.isFinite(value) || value < spec.minimum || value > spec.maximum || (spec.type === 'integer' && !Number.isInteger(value)))) throw new Error(`Invalid ${key}`);
    if (spec.enum && !spec.enum.includes(value)) throw new Error(`Invalid ${key}`);
  }
  for (const key of schema.required) if (args[key] === undefined) throw new Error(`Missing ${key}`);
  if (name === 'video_transform') {
    const required = { resize: ['width', 'height'], trim: ['start', 'duration'], crop: ['width', 'height', 'x', 'y'], speed: ['factor'], fps: ['fps'] }[args.operation] || [];
    for (const key of required) if (args[key] === undefined) throw new Error(`Missing ${key} for ${args.operation}`);
    const relevant = new Set(['input', 'output', 'operation', ...required]);
    for (const key of Object.keys(args)) if (!relevant.has(key)) throw new Error(`Argument ${key} does not apply to ${args.operation}`);
  }
  for (const key of ['width', 'height', 'x', 'y']) if (args[key] !== undefined && args[key] % 2) throw new Error(`${key} must be even`);
  if (args.output && !new RegExp(args.operation === 'thumbnail' ? '\\.png$' : '\\.mp4$', 'i').test(args.output)) throw new Error('Output extension must match the tool operation');
  return tool;
}

const BASE = ['-hide_banner', '-nostdin', '-v', 'error', '-n', '-threads', '1', '-filter_threads', '1'];
const ENCODE = ['-an', '-c:v', 'mpeg4', '-q:v', '2', '-pix_fmt', 'yuv420p', '-threads', '1', '-t', '60', '-movflags', '+faststart'];
export function toolCommand(name, args) {
  validateCall(name, args);
  if (name === 'video_probe') return { command: '/usr/local/bin/ffprobe', args: ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate,nb_frames,duration:format=duration,size', '-of', 'json', '/input/source'] };
  if (name === 'video_generate') {
    const filter = args.pattern === 'blue' || args.pattern === 'red' ? `color=c=${args.pattern}:` : 'testsrc2=';
    return { command: '/usr/local/bin/ffmpeg', args: [...BASE, '-f', 'lavfi', '-i', `${filter}s=${args.width || 320}x${args.height || 180}:r=${args.fps || 12}:d=${args.duration || 2}`, ...ENCODE, '/output/result.mp4'] };
  }
  const filters = {
    resize: `scale=${args.width}:${args.height}`, grayscale: 'format=gray', hflip: 'hflip', vflip: 'vflip', rotate90: 'transpose=clock',
    crop: `crop=${args.width}:${args.height}:${args.x}:${args.y}`, speed: `setpts=PTS/${args.factor}`, fps: `fps=${args.fps}`,
  };
  const command = [...BASE, '-protocol_whitelist', 'file,pipe'];
  if (args.operation === 'trim') command.push('-ss', String(args.start));
  command.push('-i', '/input/source');
  if (args.operation === 'thumbnail') command.push('-frames:v', '1', '-an', '-c:v', 'png', '-threads', '1', '/output/result.png');
  else {
    if (filters[args.operation]) command.push('-vf', filters[args.operation]);
    command.push(...ENCODE);
    if (args.operation === 'trim') command.push('-t', String(args.duration));
    command.push('/output/result.mp4');
  }
  return { command: '/usr/local/bin/ffmpeg', args: command };
}
