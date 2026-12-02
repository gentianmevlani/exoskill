#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { addPack, capabilities, completionHook, harnessCommand, hooksConfig, statusPack, verifyPack } from './harness.js';

const packHosts = { host: 'cli|claude|codex' };
const packCommands = {
  plan: ['Preview what a host supports.', '[pack]', packHosts],
  add: ['Configure a check pack in this project.', '[pack]', packHosts],
  verify: ['Run checks and write a receipt.', '[pack]', packHosts],
  status: ['Check whether the last receipt still matches this project.', '[pack]', packHosts],
  hooks: ['Print Claude Code completion-hook configuration.', '[pack]', { host: 'claude' }],
  hook: ['Read a Claude Code hook event as JSON from stdin.', '[pack]', packHosts],
};

const capabilityCommands = {
  discover: ['Test a conversion tool from a GitHub repository.', '<github-url>', {
    profile: 'json5-to-json|hjson-to-json', host: 'codex|gemini', model: 'MODEL', commit: 'SHA',
    'source-only': '', 'source-analysis': '', isl: '', 'no-memory': '', 'max-tokens': 'N', 'max-ms': 'N',
  }],
  import: ['Build a capability from a supported repository.', '<github-url>', { archive: 'FILE', analysis: 'FILE', 'inspect-artifact': '' }],
  video: ['Run an installed video tool.', '<tool>', { args: 'JSON' }],
  'install-video': ['Install a video pack from disk.', '<pack-dir>'],
  'video-status': ['Inspect the installed video pack.'],
  'verify-video': ['Validate the installed video pack.'],
  native: ['Run a tool from a native CLI pack.', '<tool>', { id: 'PACK', args: 'JSON' }],
  'verify-native': ['Validate a native CLI pack.', '', { id: 'PACK' }],
  blender: ['Run an installed Blender tool.', '<tool>', { args: 'JSON' }],
  'install-blender': ['Install a Blender pack from disk.', '<pack-dir>'],
  'verify-blender': ['Validate the installed Blender pack.'],
};

const commands = { ...packCommands, ...capabilityCommands };

function commandInfo(command) {
  if (!Object.hasOwn(commands, command)) throw new Error(`Unknown harness command "${command}". Run exoskill harness --help.`);
  const [summary, operand = '', flags] = commands[command];
  return { summary, operand, flags: { ...flags, root: 'DIR' } };
}

function printHelp(command) {
  if (command === undefined) {
    const list = (group) => Object.entries(group).map(([name, [summary]]) => `  ${name.padEnd(16)}${summary}`).join('\n');
    console.log([
      'Usage: exoskill harness <command> [options]', '', 'Project checks', list(packCommands),
      '', 'Executable capabilities', list(capabilityCommands), '',
      'Start with: exoskill harness plan', 'Command help: exoskill harness help <command>',
    ].join('\n'));
    return;
  }
  const { summary, operand, flags } = commandInfo(command);
  const options = Object.entries(flags).map(([key, value]) => `  --${key}${value ? ' ' + value : ''}`);
  const lines = [`Usage: exoskill harness ${command}${operand ? ' ' + operand : ''} [options]`, '', summary];
  if (operand === '[pack]') lines.push('Default pack: code-reliability.');
  lines.push('', 'Options', ...options, '  -h, --help', '', '--root defaults to the current directory.');
  console.log(lines.join('\n'));
}

function parseHarnessOptions(command, args) {
  const { operand, flags } = commandInfo(command);
  const options = Object.fromEntries(Object.entries(flags).map(([name, value]) => [name, { type: value ? 'string' : 'boolean' }]));
  const hint = `Run exoskill harness ${command} --help.`;
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true });
  } catch (error) {
    throw new Error(`${error.message}\n${hint}`);
  }
  const { positionals, values } = parsed;
  if (operand.startsWith('<') && !positionals[0]) throw new Error(`Missing ${operand}. ${hint}`);
  if (positionals.length > (operand ? 1 : 0)) throw new Error(`Unexpected argument "${positionals[operand ? 1 : 0]}". ${hint}`);
  for (const [name, value] of Object.entries(values)) {
    if (value === '') throw new Error(`Missing value for --${name}. ${hint}`);
  }
  return { positionals, values };
}

export async function main(args = process.argv.slice(2)) {
  const [cmd, ...rest] = args;
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    if (rest.length > 1) throw new Error('Usage: exoskill harness help [command]');
    return printHelp(rest[0]);
  }
  const separator = rest.indexOf('--');
  if ((separator < 0 ? rest : rest.slice(0, separator)).some((arg) => arg === '--help' || arg === '-h')) return printHelp(cmd);
  const { positionals: pos, values: options } = parseHarnessOptions(cmd, rest);
  if (Object.hasOwn(capabilityCommands, cmd)) {
    const { runCapability } = await import('./capability/cli.js');
    return runCapability(cmd, pos, options);
  }
  const root = path.resolve(options.root || process.cwd());
  const id = pos[0] || 'code-reliability';
  const host = options.host || (cmd === 'hooks' ? 'claude' : 'cli');
  const report = capabilities(host);
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  switch (cmd) {
    case 'plan': return print({ id, capabilities: report, next: harnessCommand('add', id, root, host) });
    case 'add': return print(addPack(root, id, host));
    case 'hooks': return print(hooksConfig(root, id, host));
    case 'verify': {
      const receipt = verifyPack(root, id);
      print(receipt);
      if (receipt.state !== 'pass') process.exitCode = 1;
      return;
    }
    case 'status': {
      const status = statusPack(root, id);
      print(status);
      if (status.state !== 'pass') process.exitCode = 1;
      return;
    }
    case 'hook': {
      let text = '';
      for await (const chunk of process.stdin) text += chunk;
      const input = JSON.parse(text);
      // Never authorize a different workspace using this pack's receipt.
      if (!input.cwd || path.resolve(input.cwd) !== root) throw new Error('Hook workspace does not match configured root');
      const result = completionHook(root, id, input);
      if (result) print(result);
      return;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`harness: ${e.message}`); process.exitCode = process.argv[2] === 'hook' ? 2 : 1; });
}
