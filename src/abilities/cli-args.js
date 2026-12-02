import { parseArgs } from 'node:util';
import { HARNESSES } from './agent.js';
import { AGENTS } from './wire.js';

const wireOptions = ['agent', 'agent-cmd', 'rounds'];
const codeAddOptions = ['on', 'param', 'tests', 'no-files', 'with-requires', 'wire', ...wireOptions, 'path', 'expect'];
const commandOptions = {
  list: ['kind', 'json'],
  show: ['json'],
  search: ['json'],
  add: ['dry-run', 'yes', 'harness', ...codeAddOptions],
  wire: wireOptions,
  outdated: ['json'],
  upgrade: ['from', 'path', 'json'],
  capture: ['base', 'param', 'json'],
  'raw-sql': ['json'],
  verify: ['prove', 'strict', 'sandbox', 'no-sandbox', 'verbose', 'json'],
  status: ['json'],
  'frontend-audit': ['widths'],
  'pdf-text': ['first', 'last', 'layout'],
  'pdf-ocr': ['first', 'last', 'language'],
  'pdf-form-fill': ['values', 'placements'],
};
const booleans = new Set(['json', 'yes', 'dry-run', 'no-files', 'with-requires', 'wire',
  'prove', 'strict', 'sandbox', 'no-sandbox', 'verbose', 'layout']);

export function optionNames(command) {
  const key = command === 'catalog' ? 'list' : command;
  return Object.hasOwn(commandOptions, key) ? commandOptions[key] : [];
}

export function checkAddOptions(entry, opts) {
  const wrongKind = entry.kind === 'agent' ? codeAddOptions : ['harness'];
  const rejected = wrongKind.filter((key) => Object.hasOwn(opts, key)).map((key) => '--' + key);
  if (rejected.length) {
    const kind = entry.kind === 'agent' ? 'an agent tool' : 'a code ability';
    throw new Error(`${entry.id} is ${kind} and does not support ${rejected.join(', ')}. Run exoskill show ${entry.id} for its preview command.`);
  }
  if (opts.path && entry.origin !== 'git') throw new Error('--path requires a Git package source');
  if (!opts.wire && wireOptions.some((key) => Object.hasOwn(opts, key))) {
    throw new Error('Add --wire to use wiring options, or use exoskill wire for an existing install.');
  }
}

function checkChoice(flag, value, choices) {
  if (value !== undefined && !choices.includes(value)) {
    throw new Error(`--${flag} expects one of ${choices.join(', ')}`);
  }
}

export function parseCliArgs(command, args) {
  const options = Object.fromEntries(optionNames(command).map((name) => [
    name, { type: booleans.has(name) ? 'boolean' : 'string', multiple: name === 'param' },
  ]));
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'string' && !value.trim()) throw new Error(`--${name} requires a value`);
  }
  checkChoice('kind', values.kind, ['agent', 'code']);
  checkChoice('tests', values.tests, ['auto', 'agent']);
  checkChoice('agent', values.agent, Object.keys(AGENTS));
  if (values.harness && values.harness !== 'all' && !values.harness.split(',').every((h) => HARNESSES.includes(h))) {
    throw new Error(`--harness expects ${HARNESSES.join(', ')}, a comma-separated list, or all`);
  }
  if (values.rounds && (!Number.isSafeInteger(Number(values.rounds)) || Number(values.rounds) < 1)) {
    throw new Error('--rounds expects a positive integer');
  }
  if (values.expect) {
    if (!/^[0-9a-f]{64}$/i.test(values.expect)) throw new Error('--expect requires a 64-digit SHA-256 hash in hexadecimal');
    values.expect = values.expect.toLowerCase();
  }
  if (values.sandbox && values['no-sandbox']) throw new Error('choose either --sandbox or --no-sandbox');

  if (values.param) {
    const params = Object.create(null);
    for (const pair of values.param) {
      const split = pair.indexOf('=');
      if (split < 1 || !/^[\w.-]+$/.test(pair.slice(0, split))) throw new Error('--param expects KEY=VALUE');
      params[pair.slice(0, split)] = pair.slice(split + 1);
    }
    values.param = params;
  }
  return { positional: positionals, opts: values };
}
