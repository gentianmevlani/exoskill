import { optionNames } from './cli-args.js';

// The positional syntax is also used to check arguments before running a command.
const commands = {
  list: ['', 'Browse available agent tools and code abilities.'],
  search: ['[words...]', 'Find catalog entries by name, tag, or description.'],
  show: ['<id>', 'Inspect a catalog entry, its requirements, and its parameters.'],
  add: ['<id-or-git-package>', 'Install an agent tool or add a code ability to the current project.'],
  status: ['[install]', 'Show project abilities and agent tools, or inspect one code install without running its tests.'],
  verify: ['[install...]', 'Check anchors, behaviors, and tests for selected installs or all installs.'],
  bind: ['[install...]', 'Find installed ability anchors in the current project.'],
  wire: ['<install>', 'Run a coding agent to integrate an installed ability and verify its work.'],
  outdated: ['', 'List installed abilities with a newer package version.'],
  upgrade: ['[install...]', 'Update selected installs or all installs, merging local component edits.'],
  remove: ['<install>', 'Remove an ability from the lock and install directory. Keep its project code.'],
  capture: ['<name>', 'Draft an ability from project changes since a Git reference.'],
  'raw-sql': ['<table>', 'Find raw SQL statements that mention a table.'],
  harness: ['[command...]', 'Manage harness packs and run source-backed tools.'],
  tools: ['', 'List MCP tool names and input schemas as JSON.'],
  invoke: ['<tool-name>', 'Call a tool with a JSON object on stdin.'],
  mcp: ['', 'Start the MCP server over stdin and stdout.'],
  'compact-check': ['', 'Check a draft against a JSON writing contract on stdin.'],
  'compress-output': ['', 'Read a JSON object with a text field on stdin and compress its contents.'],
  'expand-output': ['', 'Read a compress-output result on stdin and expand it.'],
  'frontend-audit': ['<local-url>', 'Inspect a local page in Chrome at selected viewport widths.'],
  'pdf-text': ['<file>', 'Extract embedded PDF text with Poppler.'],
  'pdf-ocr': ['<file>', 'Read scanned PDF pages with Poppler and Tesseract.'],
  'pdf-form-inspect': ['<file>', 'List PDF fields, page sizes, and valid choices using pypdf.'],
  'pdf-form-fill': ['<file> <output>', 'Write a new PDF using field values or text placements.'],
};

const flags = {
  json: ['', 'Print machine-readable JSON.'],
  kind: ['agent|code', 'Filter by catalog entry type.'],
  on: ['<scope>', 'Set the install scope and first required ability parameter.'],
  param: ['<key=value>', 'Set an ability parameter. Repeat for additional parameters.'],
  harness: ['claude|codex|all', 'Choose where to install an agent tool.'],
  'dry-run': ['', 'Preview files or install commands before making changes.'],
  yes: ['', 'Approve the displayed install commands or Git package.'],
  tests: ['auto|agent', 'Use package test templates or supply agent-written tests.'],
  'no-files': ['', 'Skip copying component files.'],
  'with-requires': ['', 'Add required code abilities first.'],
  wire: ['', 'Run a coding agent after adding the ability.'],
  agent: ['claude|codex', 'Select the coding agent for wiring.'],
  'agent-cmd': ['<command>', 'Use a custom wiring command that reads its brief on stdin.'],
  rounds: ['<count>', 'Set the maximum number of wiring attempts (default 3).'],
  path: ['<directory>', 'Select a package subdirectory inside a Git repository.'],
  expect: ['<sha256>', 'Require the package contents to match this digest.'],
  from: ['<git-package>', 'Use this Git package as the upgrade source.'],
  base: ['<ref>', 'Compare with this Git reference (default HEAD).'],
  strict: ['', 'Exit with an error if any verification result is unknown.'],
  prove: ['', 'Rerun baseline tests even when a cached proof is available.'],
  sandbox: ['', 'Run behavior tests inside a container.'],
  'no-sandbox': ['', 'Run behavior tests on the host.'],
  verbose: ['', 'Show each anchor, behavior, baseline check, and test output.'],
  widths: ['<w1,w2,...>', 'Set viewport widths in pixels.'],
  first: ['<page>', 'Start at this page (numbering starts at 1).'],
  last: ['<page>', 'End at this page, inclusive.'],
  layout: ['', 'Keep the physical layout of extracted text.'],
  language: ['<code>', 'Choose an installed Tesseract language.'],
  values: ['<json>', 'Supply a JSON object mapping form fields to values.'],
  placements: ['<json>', 'Supply a JSON array of positioned text for static pages.'],
};

const examples = {
  list: 'exoskill list --kind code',
  search: 'exoskill search pagination',
  show: 'exoskill show rate-limit',
  add: 'exoskill add rate-limit --on api --dry-run\n  exoskill add taste --harness codex --dry-run',
  status: 'exoskill status rate-limit',
  verify: 'exoskill verify rate-limit@api --verbose',
  invoke: 'exoskill invoke abilities_verify_result < input.json',
};

const groups = {
  Catalog: ['list', 'search', 'show', 'add'],
  Project: ['status', 'verify', 'bind', 'wire', 'outdated', 'upgrade', 'remove', 'capture', 'raw-sql'],
  Integration: ['harness', 'tools', 'invoke', 'mcp'],
  Checks: ['compact-check', 'frontend-audit'],
  Output: ['compress-output', 'expand-output'],
  PDFs: ['pdf-text', 'pdf-ocr', 'pdf-form-inspect', 'pdf-form-fill'],
};

export function rootHelp() {
  return [
    'ExoSkill — discover agent tools and add verified abilities to a project.',
    '', 'Usage: exoskill <command> [arguments] [options]',
    'Run exoskill with no arguments in a terminal for a guided first ability.',
    '', 'Try it', '  exoskill list', '  exoskill show rate-limit', '  exoskill add rate-limit --on api --dry-run',
    '', 'Commands', ...Object.entries(groups).map(([group, names]) => '  ' + group.padEnd(13) + names.join(', ')),
    '', 'Help:     exoskill <command> --help  or  exoskill help <command>',
    'Version:  exoskill --version',
  ].join('\n');
}

function definition(name) {
  const key = name === 'catalog' ? 'list' : name;
  if (!Object.hasOwn(commands, key)) {
    throw new Error(`Unknown command "${name}". Run exoskill --help to see available commands.`);
  }
  return commands[key];
}

function usage(name) {
  const [syntax] = definition(name);
  return ['Usage: exoskill', name, syntax, optionNames(name).length ? '[options]' : ''].filter(Boolean).join(' ');
}

export function commandHelp(name) {
  const [, description] = definition(name);
  const lines = [usage(name), '', description];
  if (commands[name]?.[0]?.includes('install')) {
    lines.push('Use the ability name for a single install, or name@scope to select a specific one.');
  }
  const names = optionNames(name);
  if (names.length) {
    lines.push('', 'Options');
    for (const key of names) {
      const [value, summary] = flags[key];
      lines.push('  ' + ['--' + key, value].filter(Boolean).join(' ').padEnd(27) + summary);
    }
  }
  const example = examples[name === 'catalog' ? 'list' : name];
  if (example) lines.push('', 'Example', '  ' + example);
  return lines.join('\n');
}

export function checkOperands(name, values) {
  const [syntax] = definition(name);
  const fields = syntax.split(' ').filter(Boolean);
  const missing = fields.filter(field => field.startsWith('<')).length > values.length;
  if (missing || (!syntax.includes('...') && values.length > fields.length)) {
    throw new Error(`${missing ? 'Missing argument.' : 'Too many arguments.'}\n${usage(name)}\nRun exoskill ${name} --help for details.`);
  }
}
