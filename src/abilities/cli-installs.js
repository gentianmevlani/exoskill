import { readLock } from './code.js';

export function selectInstalls(root, requested) {
  const installs = readLock(root).installs;
  const installed = Object.keys(installs);
  if (!requested.length) return installed;

  return requested.map((target) => {
    if (Object.hasOwn(installs, target)) return target;
    const matches = installed.filter((id) => id.startsWith(target + '@'));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(`"${target}" is installed in multiple scopes. Use a full install ID: ${matches.sort().join(', ')}.`);
    }
    throw new Error(`No install matches "${target}" in this project. Run exoskill status to see installed IDs.`);
  });
}
