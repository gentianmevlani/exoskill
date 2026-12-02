// Independent arithmetic/pixel expectations. This checker never reads a pack's
// success flag and may grade artifacts produced directly by an ordinary agent.
import fs from 'node:fs';
import path from 'node:path';
import { loadCapability, probeInJob } from '../../src/capability/runtime.js';
import { regularFile, runIsolated } from '../../src/capability/common.js';

function frame(pack, source, time = 0) {
  const job = fs.mkdtempSync(path.join(path.dirname(pack.packDir), '.judge-'));
  try {
    fs.chmodSync(job, 0o777);
    runIsolated({ image: pack.imageId, mounts: [{ source, target: '/input/source', readonly: true }, { source: job, target: '/output', readonly: false }] }, '/usr/local/bin/ffmpeg',
      ['-hide_banner', '-nostdin', '-v', 'error', '-threads', '1', '-ss', String(time), '-i', '/input/source', '-frames:v', '1', '-an', '-c:v', 'rawvideo', '-pix_fmt', 'rgb24', '-threads', '1', '-f', 'rawvideo', '/output/frame.rgb']);
    regularFile(path.join(job, 'frame.rgb'));
    return fs.readFileSync(path.join(job, 'frame.rgb'));
  } finally { fs.rmSync(job, { recursive: true, force: true }); }
}

function difference(actual, expected, width, height, sourceWidth, map) {
  if (actual.length !== width * height * 3) throw new Error('Decoded RGB frame size mismatch');
  let error = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [sx, sy] = map(x, y);
    for (let c = 0; c < 3; c++) error += Math.abs(actual[(y * width + x) * 3 + c] - expected[(sy * sourceWidth + sx) * 3 + c]);
  }
  return error / actual.length;
}

export function gradeArtifacts(packDir, workspace, tasks) {
  const pack = loadCapability(packDir);
  const source = path.join(workspace, 'input.mp4');
  const original = frame(pack, source);
  const rows = [];
  for (const task of tasks) {
    try {
      const file = path.join(workspace, task.output);
      regularFile(file);
      const metadata = probeInJob(pack.imageId, file);
      const stream = metadata.streams.find((s) => s.codec_type === 'video');
      const expected = task.id === 'rotate90' ? [180, 320] : ['resize', 'crop'].includes(task.id) ? [160, 90] : [320, 180];
      if (stream.width !== expected[0] || stream.height !== expected[1]) throw new Error('Wrong dimensions');
      if (task.id !== 'thumbnail') {
        const duration = Number(metadata.format.duration);
        const wanted = ['trim', 'speed'].includes(task.id) ? 1 : 2;
        if (Math.abs(duration - wanted) > 0.18) throw new Error(`Wrong duration: ${duration}`);
        if (stream.codec_name !== 'mpeg4' && stream.codec_name !== 'h264') throw new Error('Unsupported output codec');
      } else if (stream.codec_name !== 'png') throw new Error('Thumbnail is not PNG');
      if (task.id === 'fps' && stream.r_frame_rate !== '6/1') throw new Error('Wrong frame rate');
      const actual = frame(pack, file);
      let pixelError;
      if (task.id === 'grayscale') {
        let difference = 0, luminanceError = 0;
        for (let i = 0; i < actual.length; i += 3) {
          difference += Math.abs(actual[i] - actual[i + 1]) + Math.abs(actual[i + 1] - actual[i + 2]);
          luminanceError += Math.abs(actual[i] - (0.299 * original[i] + 0.587 * original[i + 1] + 0.114 * original[i + 2]));
        }
        if (difference / (actual.length / 3) > 3) throw new Error('Frame is not grayscale');
        const luminance = actual.reduce((a, b) => a + b, 0) / actual.length;
        if (luminance < 10 || luminance > 245 || luminanceError / (actual.length / 3) > 14) throw new Error('Grayscale output lost content');
      } else {
        const expectedFrame = task.id === 'trim' ? frame(pack, source, 0.5) : original;
        const map = {
          hflip: (x, y) => [319 - x, y], vflip: (x, y) => [x, 179 - y], rotate90: (x, y) => [y, 179 - x],
          crop: (x, y) => [x + 80, y + 44], resize: (x, y) => [Math.min(319, x * 2 + 1), Math.min(179, y * 2 + 1)],
        }[task.id] || ((x, y) => [x, y]);
        pixelError = difference(actual, expectedFrame, ...expected, 320, map);
        if (!Number.isFinite(pixelError) || pixelError > (task.id === 'resize' ? 23 : 12)) throw new Error(`Wrong pixel transformation: mean error ${pixelError}`);
      }
      rows.push({ id: task.id, result: 'pass', dimensions: expected, ...(pixelError === undefined ? {} : { meanPixelError: pixelError }) });
    } catch (error) { rows.push({ id: task.id, result: 'fail', reason: error.message }); }
  }
  return rows;
}
