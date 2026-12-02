import path from 'node:path';
import { importCapability } from './compiler.js';
import { executeTool, installCapability, loadCapability } from './runtime.js';
import { validateCapability } from './selftest.js';
import { invokeArgv, validateArgvPack } from './argv-runtime.js';

export async function runCapability(command, positional, options) {
  const workspace = path.resolve(options.root || process.cwd());
  const pack = path.join(workspace, '.harnesses/ffmpeg-video');
  let result;
  switch (command) {
    case 'discover': {
      if (options['source-only'] && options['source-analysis']) throw new Error('Choose either --source-only or --source-analysis, not both');
      const budget = {};
      if (options['max-tokens']) {
        const tokens = Number(options['max-tokens']);
        if (!Number.isInteger(tokens) || tokens < 1000) throw new Error('Invalid --max-tokens');
        budget.tokens = tokens;
      }
      if (options['max-ms']) {
        const wallMs = Number(options['max-ms']);
        if (!Number.isInteger(wallMs) || wallMs < 15000) throw new Error('Invalid --max-ms');
        budget.wallMs = wallMs;
      }
      const profile = options.profile || 'json5-to-json';
      let islContract = null;
      if (options.isl) {
        const { loadProfileIslContract } = await import('./isl-contract.js');
        islContract = loadProfileIslContract(profile);
      }
      const { discoverCapability } = await import('./discover.js');
      result = discoverCapability({
        repository: positional[0], workspace, sourceOnly: !options['source-analysis'],
        host: options.host || 'codex', model: options.model, profile,
        commit: options.commit, memoryEnabled: !options['no-memory'], islContract, budget,
        onProgress: (stage) => console.error(`[exo-skeleton] ${stage}`),
      });
      if (result.result !== 'pass') process.exitCode = 1;
      break;
    }
    case 'import': {
      const { isBlenderRepository, importBlenderStudio } = await import('./blender/compiler.js');
      if (isBlenderRepository(positional[0])) {
        result = importBlenderStudio({ repository: positional[0], workspace, onProgress: (stage) => console.error(`[exo-skeleton] ${stage}`) });
      } else {
        result = importCapability({ repository: positional[0], workspace, archive: options.archive, analysis: options.analysis, inspectArtifact: options['inspect-artifact'], onProgress: (stage) => console.error(`[exo-skeleton] ${stage}`) });
      }
      break;
    }
    case 'blender': {
      const { executeBlenderTool } = await import('./blender/runtime.js');
      result = executeBlenderTool(path.join(workspace, '.harnesses/blender-studio'), workspace, positional[0], JSON.parse(options.args || '{}'));
      break;
    }
    case 'install-blender': {
      const { installBlenderPack } = await import('./blender/runtime.js');
      result = installBlenderPack(path.resolve(positional[0]), workspace);
      break;
    }
    case 'verify-blender': {
      const { validateBlenderPack } = await import('./blender/compiler.js');
      result = validateBlenderPack(path.join(workspace, '.harnesses/blender-studio'));
      break;
    }
    case 'native': result = invokeArgv(path.join(workspace, '.harnesses', options.id || 'brotli-cli'), workspace, positional[0], JSON.parse(options.args || '{}')); break;
    case 'verify-native': result = validateArgvPack(path.join(workspace, '.harnesses', options.id || 'brotli-cli')); break;
    case 'video': result = executeTool(pack, workspace, positional[0], JSON.parse(options.args || '{}')); break;
    case 'install-video': result = installCapability(path.resolve(positional[0]), workspace); break;
    case 'video-status': {
      const manifest = loadCapability(pack);
      result = { id: manifest.id, imageId: manifest.imageId, platform: manifest.platform, state: 'artifacts-match', releaseVerdict: 'NOT_EVALUATED' };
      break;
    }
    case 'verify-video': result = validateCapability(pack); break;
    default: throw new Error('Unsupported capability command');
  }
  console.log(JSON.stringify(result, null, 2));
}
