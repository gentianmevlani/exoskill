import { isDeepStrictEqual } from 'node:util';

const maxChecks = 100;
const pointerPattern = /^(?:\/(?:[^~/]|~[01])*)*(?![\s\S])/u;

export const verifyResultTool = {
  name: 'abilities_verify_result',
  description: 'Check JSON returned by any skill or plugin. Each JSON Pointer must exist and may be required to equal a trusted expected value. Returns pass and field-level violations.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['result', 'checks'],
    properties: {
      result: { description: 'JSON output to check (any JSON value).' },
      checks: {
        type: 'array', minItems: 1, maxItems: maxChecks,
        items: {
          type: 'object', additionalProperties: false, required: ['path'],
          properties: {
            path: { type: 'string', maxLength: 1024, pattern: pointerPattern.source, description: 'RFC 6901 JSON Pointer. Empty string selects the entire result.' },
            equals: { description: 'Optional expected JSON value. Without it, only check field presence.' },
          },
        },
      },
    },
  },
};

function findValue(value, path) {
  const tokens = path === '' ? [] : path.slice(1).split('/');
  for (const token of tokens) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key) ||
        (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(key))) return { found: false };
    value = value[key];
  }
  return { found: true, value };
}

export function verifyResult(args) {
  const { result, checks } = args;
  if (!Object.hasOwn(args, 'result') || Object.keys(args).some((key) => key !== 'result' && key !== 'checks') ||
      !Array.isArray(checks) || checks.length < 1 || checks.length > maxChecks) {
    throw new Error(`provide result and 1–${maxChecks} checks`);
  }
  const violations = [];
  for (const [index, check] of checks.entries()) {
    if (!check || typeof check !== 'object' || Array.isArray(check) ||
        typeof check.path !== 'string' || check.path.length > 1024 || !pointerPattern.test(check.path) ||
        Object.keys(check).some((key) => key !== 'path' && key !== 'equals')) {
      throw new Error(`invalid check ${index}: expected path (JSON Pointer) and optional equals`);
    }
    const match = findValue(result, check.path);
    if (!match.found) violations.push({ index, path: check.path, code: 'missing' });
    else if (Object.hasOwn(check, 'equals') && !isDeepStrictEqual(match.value, check.equals)) {
      violations.push({ index, path: check.path, code: 'mismatch' });
    }
  }
  return { pass: violations.length === 0, checked: checks.length, violations };
}
