import { isDeepStrictEqual } from 'node:util';

// Gold-free result checker. It never sees an answer key. It checks:
//   shape     exact key set and declared types
//   grounding string tokens must occur in the evidence
//   computed  host-computed keys must equal the host's values
//   lists     arrays of distinct evidence-grounded tokens
//   rules     declared domain rules: cross-field consistency (require, forbid,
//             pattern), claims that need a supporting evidence line (evidence)
//             and claims the evidence contradicts (absent)
// Rules are necessary conditions written from domain semantics. A rule whose
// fields are not all requested does not apply.

const escape = (text) => String(text).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const placeholders = (template) => [...template.matchAll(/\{(\w+)\}/g)].map(([, key]) => key);
const lines = (source) => source.split('\n');

function typed(type, value, source, allowUnknown) {
  if (allowUnknown && value === 'unknown') return true;
  if (type === 'integer') return Number.isSafeInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  const token = (item) => typeof item === 'string' && item.length > 1 && item.trim() === item && (item === 'none' || source.includes(item));
  if (type === 'token') return token(value);
  if (type === 'list') return Array.isArray(value) && value.every((item) => item !== 'none' && token(item)) && new Set(value).size === value.length;
  return Array.isArray(type?.enum) && type.enum.includes(value);
}

function referenced(rule) {
  return [...new Set([...Object.keys(rule.when ?? {}), ...Object.keys(rule.require ?? {}), ...Object.keys(rule.forbid ?? {}),
    ...Object.keys(rule.pattern ?? {}), ...(rule.each ? [rule.each] : []),
    ...placeholders(rule.evidence ?? '').filter((key) => key !== 'item'), ...placeholders(rule.absent ?? '')])];
}

function instantiate(template, value) {
  const keys = placeholders(template);
  if (keys.some((key) => value[key] === 'none')) return null;
  return new RegExp(template.replace(/\{(\w+)\}/g, (_, key) => escape(value[key])));
}

export function checkRule(rule, value, source) {
  const holds = Object.entries(rule.when ?? {}).every(([key, allowed]) => allowed.some((option) => isDeepStrictEqual(option, value[key])));
  if (!holds) return null;
  const bad = (code) => ({ code, keys: referenced(rule), why: rule.why });
  if (Object.entries(rule.require ?? {}).some(([key, allowed]) => !allowed.some((option) => isDeepStrictEqual(option, value[key])))) return bad('inconsistent');
  if (Object.entries(rule.forbid ?? {}).some(([key, banned]) => banned.some((option) => isDeepStrictEqual(option, value[key])))) return bad('inconsistent');
  if (Object.entries(rule.pattern ?? {}).some(([key, regex]) => typeof value[key] !== 'string' || !new RegExp(regex).test(value[key]))) return bad('inconsistent');
  if (rule.each) {
    // Every list item must have a supporting line; {item} names the item.
    const missing = value[rule.each].some((item) => {
      const expression = instantiate(rule.evidence, { ...value, item });
      return expression && !lines(source).some((line) => expression.test(line));
    });
    return missing ? bad('unsupported') : null;
  }
  if (rule.evidence) {
    const expression = instantiate(rule.evidence, value);
    if (expression && !lines(source).some((line) => expression.test(line))) return bad('unsupported');
  }
  if (rule.absent) {
    const expression = instantiate(rule.absent, value);
    if (expression && lines(source).some((line) => expression.test(line))) return bad('contradicted');
  }
  return null;
}

// contract: { keys, fields: { key: { type } }, rules?, source, computed?, allowUnknown? }
// allowUnknown accepts the literal answer "unknown" for any type.
export function checkConsistency(contract, value) {
  const { keys, fields, rules = [], source, computed = {}, allowUnknown = false } = contract;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { pass: false, failed: [...keys], extra: [], violations: [{ code: 'not-object', keys: [...keys] }] };
  }
  const violations = [];
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) violations.push({ code: 'missing', keys: [key] });
    else if (!typed(fields[key].type, value[key], source, allowUnknown)) violations.push({ code: fields[key].type === 'token' ? 'ungrounded-or-mistyped' : 'mistyped', keys: [key] });
    else if (Object.hasOwn(computed, key) && !isDeepStrictEqual(value[key], computed[key])) violations.push({ code: 'computed-mismatch', keys: [key] });
  }
  const extra = Object.keys(value).filter((key) => !keys.includes(key));
  // Rules run only on well-formed values, so one bad key does not cascade.
  if (!violations.length) {
    for (const rule of rules) {
      if (!referenced(rule).every((key) => keys.includes(key))) continue;
      const violation = checkRule(rule, value, source);
      if (violation) violations.push(violation);
    }
  }
  // A correct host-computed key never needs model repair, even inside a rule.
  const failed = [...new Set(violations.flatMap((violation) => violation.keys))]
    .filter((key) => !Object.hasOwn(computed, key) || !isDeepStrictEqual(value[key], computed[key]));
  return { pass: !violations.length && !extra.length, failed, extra, violations };
}
