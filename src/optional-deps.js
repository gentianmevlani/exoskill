// Heavy tools (@ast-grep/napi ~40 MB native, playwright-core ~14 MB) are optional peer
// dependencies, so `npx exoskill` stays small. They are found next to exoskill or in the
// project exoskill runs in; a feature that needs a missing one says exactly what to install.
import path from 'node:path';
import { createRequire } from 'node:module';

const own = createRequire(import.meta.url);
const PINS = own('../package.json').peerDependencies || {};

/** { require, file } for the first place `name + sub` resolves, or null. */
export function resolveOptional(name, sub = '') {
  for (const req of [own, createRequire(path.join(process.cwd(), 'package.json'))]) {
    try { return { require: req, file: req.resolve(name + sub) }; } catch {}
  }
  return null;
}

export function missingMessage(name, feature) {
  return `${feature} needs ${name}, which is not installed. Install it in this project with: npm i -D ${name}@${PINS[name] || 'latest'}`;
}
