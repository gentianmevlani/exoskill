#!/usr/bin/env node
// abilities — pick agent tools (caveman, headroom, taste…) and install verified capabilities into a repo.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { loadCatalog, catalogDirs, isGitSpec, fetchPackage } from './catalog.js';
import { detect, plan, runSteps, availableHarnesses, HARNESSES } from './agent.js';
import { checkAddOptions, parseCliArgs } from './cli-args.js';
import { selectInstalls } from './cli-installs.js';
import { rootHelp, commandHelp, checkOperands } from './cli-help.js';
import { verificationFailed, verificationReport } from './cli-report.js';
import * as code from './code.js';

const [cmd, ...rest] = process.argv.slice(2);
// Older command names still work; nudge toward the one name the docs use (stderr, so piped output is untouched).
const invokedAs = path.basename(process.argv[1] || '');
if (['abilities', 'agent-abilities', 'exo-skeleton'].includes(invokedAs)) {
  process.stderr.write(`note: \`${invokedAs}\` is a deprecated alias and will be removed; use \`exoskill\` instead.\n`);
}
const banner = [
  '     ┌┬──┐ ─┬┐ ┌ ┌┬──┐ ┌┬──┐ ┌┐ ┌─ ┌┐ ┌┐    ┌┐',
  '     ├┼─   ┌┴┼┬┘ ├┤  │ └┴─┬┐ ├┼─┴┐ ├┤ ├┤    ├┤',
  '     └┴──┘ ┘ └┴─ └┴──┘ └──┴┘ └┘  └ └┘ └┴──┘ └┴──┘',
].join('\n');
let positional, opts;

const cwd = process.cwd();
let root;
const catalog = () => loadCatalog(catalogDirs(root));
// An id from the catalogs, or a package straight from git (github:owner/repo/dir#tag, or a git URL + --path).
const find = (id) => (isGitSpec(id) ? fetchPackage(id, { sub: typeof opts.path === 'string' ? opts.path : '' }) : catalog().find((e) => e.id === id));
const out = (o) => console.log(JSON.stringify(o, null, 2));

function catalogRows() {
  const installed = code.readLock(root).installs;
  return catalog().map((e) => ({
    id: e.id,
    kind: e.kind,
    summary: e.summary,
    tags: e.tags,
    source: e.source,
    installed: e.kind === 'agent' ? detect(e, { cwd: root }) : Object.keys(installed).filter((k) => k.startsWith(e.id + '@')),
  }));
}

function unknownAbility(id) {
  return new Error(`Unknown ability "${id}". Run exoskill list to browse the catalog.`);
}

function showEntry({ id, kind, summary, source, origin, doc }) {
  console.log(`${id}  (${kind}${doc.version ? ', ' + doc.version : ''})\n${summary}\n\nCatalog: ${origin}`);
  if (source) console.log(`Source: ${source}`);
  if (doc.requires?.stack?.any?.length) console.log(`Supported stacks: ${doc.requires.stack.any.join(', ')}`);
  if (doc.requires?.abilities?.length) console.log(`Requires: ${doc.requires.abilities.join(', ')}`);
  if (doc.notes) console.log(doc.notes);
  const params = Object.entries(doc.params || {});
  if (params.length) {
    console.log('\nParameters');
    for (const [name, spec] of params) {
      const hint = spec?.required ? 'required' : spec?.default === undefined ? 'optional' : 'default: ' + spec.default;
      console.log(`  ${name} (${hint})${spec?.describe ? '  ' + spec.describe : ''}`);
    }
  }
  if (kind === 'agent' && origin === 'project') return console.log('\nAgent installs require a shipped or user catalog entry.');
  const required = params.filter(([, spec]) => spec?.required);
  const options = required.flatMap(([name, spec], i) => {
    if (spec.default !== undefined) return [];
    return i === 0 ? ['--on', name] : ['--param', name + '=value'];
  });
  if (kind === 'agent') options.push('--harness', 'codex');
  console.log('\nExample preview: ' + ['exoskill', 'add', id, ...options, '--dry-run'].join(' '));
}

function readJsonInput() {
  const hint = `Pass a JSON object on stdin. Run exoskill ${[cmd, ...positional].join(' ')} < input.json`;
  if (process.stdin.isTTY) throw new Error(hint);
  const text = fs.readFileSync(0, 'utf8');
  if (!text.trim()) throw new Error(hint);
  try { return JSON.parse(text); } catch { throw new Error('Invalid JSON on stdin. ' + hint); }
}

async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(question)).trim()); } finally { rl.close(); }
}

// GitHub Actions: inline annotations on the PR diff + a job summary table.
function githubReport(results, strict, annotate) {
  const esc = (m) => String(m).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for (const r of results) {
    if (strict) for (const u of r.unknowns) annotate(`::error title=${r.id}::${esc('Unverified: ' + u)}`);
    for (const f of r.findings) annotate(`::error file=${f.file},line=${f.line},title=${r.id} ${f.check}::${esc(f.message)}`);
    for (const p of r.problems.filter((x) => !/^\S+:\d+ /.test(x))) annotate(`::error title=${r.id}::${esc(p)}`);
  }
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const rows = results.map((r) => `| ${verificationFailed(r, strict) ? '❌' : '✅'} | \`${r.id}\` | ${r.behaviors.filter((b) => b.result === 'pass').length}/${r.behaviors.length} | ${r.findings.length} | ${r.problems.length} |`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Abilities', '', '| | install | behaviors | findings | problems |', '|---|---|---|---|---|', ...rows, ''].join('\n'));
}

async function addAgent(e) {
  if (e.origin === 'project') throw new Error(`${e.id} comes from this repo's abilities-catalog/; agent tools are only installed from the shipped or ~/.abilities catalog`);
  const harnesses = opts.harness ? (opts.harness === 'all' ? HARNESSES : String(opts.harness).split(',')) : availableHarnesses();
  if (!harnesses.length) throw new Error('No agent detected on PATH. Preview with --dry-run --harness claude or --dry-run --harness codex.');
  const before = detect(e, { cwd: root });
  const todo = harnesses.filter((h) => !before[h]);
  if (!todo.length) { console.log(`${e.id} already installed for ${harnesses.join(', ')}`); return; }
  const steps = plan(e, todo);
  console.log(`${e.id} — ${e.summary}\nsource: ${e.source}\nfor: ${todo.join(', ')}\n\nwill run:`);
  for (const s of steps) console.log(`  ${s.cmd}`);
  if (e.doc.notes) console.log(`\nnote: ${e.doc.notes}`);
  if (opts['dry-run']) return;
  if (!opts.yes && !(await confirm('\nRun these commands? [y/N] '))) {
    console.log('\nnot run. Re-run with --yes to run them, or run them yourself.');
    process.exitCode = 2;
    return;
  }
  const r = runSteps(steps);
  if (!r.ok) { console.error(`\nfailed: ${r.failed.cmd}`); process.exitCode = 1; return; }
  const after = detect(e, { cwd: root });
  for (const h of todo) console.log(`${h}: ${after[h] ? 'installed' : 'command ran but install not detected — check the tool\'s README'}`);
}

async function wireInstall(id) {
  const { wire, AGENTS } = await import('./wire.js');
  const cmd = opts['agent-cmd'] ? opts['agent-cmd'].trim().split(/\s+/) : AGENTS[opts.agent || 'claude'];
  console.log(`\nwiring ${id} with ${cmd[0]} (it edits files in this repo; verify is the judge)`);
  const w = wire(root, id, { cmd, rounds: Number(opts.rounds) || 3, log: (m) => console.log(m) });
  console.log(verificationReport(w.result));
  console.log(`\n${w.ok ? `wired in ${w.rounds.length} agent round(s)` : `not passing after ${w.rounds.length} agent round(s)`}. Review the changes:  git diff`);
  if (!w.ok) process.exitCode = 1;
}

async function addCode(e) {
  const options = { root, on: opts.on, params: opts.param, tests: opts.tests, files: opts['no-files'] ? false : undefined };
  if (opts['dry-run'] || e.origin === 'git' || opts.expect) {
    // A package puts files in this repo and its tests run on every verify: show exactly what, and from where.
    const pv = code.preview(e, options);
    console.log(`${e.id} ${pv.version} from ${e.ref || e.origin + ' catalog'}\npackage sha256: ${pv.packageHash}`);
    if (!pv.hasBaseline) console.log('Before installing, make a Git commit in this project so verify can check the pre-install baseline.');
    for (const f of pv.files) {
      if (f.exists) console.log(`\n── would keep ${f.to} (identical)`);
      else console.log(`\n── would write ${f.to}\n${f.text.trimEnd().split('\n').map((line) => '   │ ' + line).join('\n')}`);
    }
    if (!pv.files.length) console.log('Component files: none');
    console.log(`\nTest files: ${pv.tests.join(', ') || 'none (supply behavior tests)'}\nCheck files: ${pv.checks.join(', ') || 'none'}`);
    if (pv.missingRequires.length) {
      console.log(`\nRequired installs: ${pv.missingRequires.join(', ')}`);
      console.log(opts['with-requires']
        ? 'Applying --with-requires adds these first. This preview covers the requested ability only.'
        : 'Install these first, or add --with-requires to include them.');
      console.log('Preview each requirement with exoskill add <ability> --on <scope> --dry-run and the same file and test options.');
    }
    if (typeof opts.expect === 'string' && opts.expect !== pv.packageHash) throw new Error(`package sha256 is not the expected ${opts.expect}`);
    if (opts['dry-run']) return;
  }
  if (e.origin === 'git') {
    if (!opts.yes && !(await confirm('Its component files are copied into this repo and its tests run on verify. Add it? [y/N] '))) {
      console.log('not added. Re-run with --yes after reviewing the package.');
      process.exitCode = 2;
      return;
    }
  }
  const r = code.add(e, { ...options, resolve: opts['with-requires'] ? (id) => catalog().find((x) => x.id === id && x.kind === 'code') : null });
  for (const a of r.added) console.log(`added ${a.id} first (required by ${r.id})`);
  console.log(`added ${r.id} → ${path.relative(cwd, r.dir) || '.'}  (not installed until verify passes)\n`);
  console.log(`contract: ${r.contract.summary}`);
  for (const b of r.contract.behaviors || []) console.log(`  behavior ${b.id} [${b.kind || 'adds'}]: ${b.says}`);
  for (const i of r.contract.invariants || []) console.log(`  invariant ${i.id}: ${i.says.replace(/\{\{(\w+)\}\}/g, (_, k) => r.params[k] ?? k)}`);
  console.log('\nanchors to satisfy:');
  for (const [k, a] of Object.entries(r.anchors)) console.log(`  ${k.padEnd(8)} ${a.kind} ${a.name || a.table || a.file}${a.file ? ' in ' + a.file : ''}`);
  if (r.files.length) console.log(`\ncomponent files written (yours to edit; \`exoskill upgrade\` merges later versions):\n${r.files.map((f) => '  ' + f).join('\n')}`);
  if (r.requires.length) console.log(`\nrequires: ${r.requires.join(', ')} — its obligations apply to this change too`);
  console.log(r.stack ? `\ntests: from the package's ${r.stack} template` : `\ntests: agent-written — one per behavior in ${path.relative(cwd, r.dir)}/verify/*.test.js, named "<behavior-id>: …"`);
  if (opts.wire) return wireInstall(r.id);
  console.log(`\nCheck this install: exoskill verify ${r.id}\nInspect its bindings: exoskill bind ${r.id}`);
}

async function main() {
  const helpFlag = (arg) => arg === '--help' || arg === '-h';
  const overview = cmd === undefined || ((cmd === 'help' || helpFlag(cmd)) &&
    (!rest.length || (rest.length === 1 && helpFlag(rest[0]))));
  if (overview) {
    if (process.stdout.isTTY && process.stderr.isTTY) {
      const color = !Object.hasOwn(process.env, 'NO_COLOR') && process.env.TERM !== 'dumb';
      console.log(`${color ? '\x1b[0;37m' : ''}${banner}${color ? '\x1b[0m' : ''}\n`);
    }
    if (cmd === undefined && process.stdin.isTTY && process.stdout.isTTY) {
      const { firstRun } = await import('./first-run.js');
      return firstRun(cwd);
    }
    return console.log(rootHelp());
  }
  if (cmd === '--version' || cmd === '-V' || cmd === '-v') {
    if (rest.length) throw new Error('Usage: exoskill --version');
    const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    return console.log(version);
  }
  const helpRequest = cmd === 'help' || helpFlag(cmd);
  const topic = helpRequest ? rest[0] : cmd;
  if (topic === 'harness') {
    const { main: harnessMain } = await import('../harness-cli.js');
    return harnessMain(helpRequest ? ['help', ...rest.slice(1)] : rest);
  }
  if (helpRequest) {
    if (rest.length > 1) throw new Error('Usage: exoskill help <command>');
    return console.log(commandHelp(topic));
  }
  const endOfOptions = rest.indexOf('--');
  if (rest.slice(0, endOfOptions < 0 ? rest.length : endOfOptions).some(helpFlag)) {
    return console.log(commandHelp(cmd));
  }
  try {
    ({ positional, opts } = parseCliArgs(cmd, rest));
  } catch (error) {
    throw new Error(`${error.message}\nRun exoskill ${cmd} --help for usage.`);
  }
  checkOperands(cmd, positional);
  root = code.repoRoot(cwd);
  switch (cmd) {
    case 'list':
    case 'catalog': {
      const rows = catalogRows().filter((r) => !opts.kind || r.kind === opts.kind);
      if (opts.json) return out(rows);
      for (const kind of ['agent', 'code']) {
        const ks = rows.filter((r) => r.kind === kind);
        if (!ks.length) continue;
        console.log(kind === 'agent' ? '\nAgent tools (installed into Claude Code / Codex):' : '\nCode abilities (installed into this repo, verified on every change):');
        for (const r of ks) {
          const st = kind === 'agent'
            ? HARNESSES.map((h) => `${h}:${r.installed[h] ? 'yes' : 'no'}`).join(' ')
            : r.installed.length ? `in repo: ${r.installed.join(', ')}` : 'not in repo';
          console.log(`  ${r.id.padEnd(14)} ${st.padEnd(22)} ${r.summary}`);
        }
      }
      console.log('\nInspect an entry with exoskill show <id>.');
      break;
    }
    case 'show': {
      const entry = catalog().find(e => e.id === positional[0]);
      if (!entry) throw unknownAbility(positional[0]);
      if (opts.json) return out({ ...entry.doc, id: entry.id, kind: entry.kind, origin: entry.origin });
      return showEntry(entry);
    }
    case 'add': {
      const e = find(positional[0]);
      if (!e) throw unknownAbility(positional[0]);
      checkAddOptions(e, opts);
      if (e.kind === 'agent' && e.origin === 'git') throw new Error('agent tools are only installed from the shipped or ~/.abilities catalog, not from a git URL');
      if (e.kind === 'agent') await addAgent(e); else await addCode(e);
      break;
    }
    case 'wire': {
      const [id] = selectInstalls(root, positional);
      await wireInstall(id);
      break;
    }
    case 'outdated': {
      const rows = code.outdated(root, (l) => (l.from ? fetchPackage(l.from, { sub: l.sub || '' }) : catalog().find((x) => x.id === l.ability)));
      if (opts.json) return out(rows);
      for (const r of rows) console.log(`${r.id}: ${r.from} → ${r.to}`);
      if (!rows.length) console.log('every install is on its package\'s current version');
      break;
    }
    case 'search': {
      const terms = positional.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
      const rows = catalogRows().filter((r) => terms.every((t) => `${r.id} ${r.summary} ${r.tags.join(' ')}`.toLowerCase().includes(t)));
      if (opts.json) return out(rows);
      for (const r of rows) console.log(`  ${r.id.padEnd(14)} ${r.kind.padEnd(6)} ${r.summary}`);
      if (!rows.length) console.log('No matching abilities. Try a shorter search or run exoskill list.');
      break;
    }
    case 'upgrade': {
      const results = [];
      const ids = selectInstalls(root, positional);
      for (const id of ids) {
        const cur = code.readLock(root).installs[id];
        if (!cur) throw new Error(`not installed: ${id}`);
        const spec = typeof opts.from === 'string' ? opts.from : cur.from;
        const e = spec ? fetchPackage(spec, { sub: typeof opts.path === 'string' ? opts.path : cur.sub || '' }) : catalog().find((x) => x.id === cur.ability);
        if (!e) throw new Error(`${cur.ability} is not in the catalog; pass --from <git package>`);
        const r = code.upgrade(root, id, e);
        if (r.conflicts) process.exitCode = 1;
        if (opts.json) { results.push(r); continue; }
        if (r.upToDate) { console.log(`${id} is up to date (${r.version})`); continue; }
        console.log(`${id}: ${r.from} → ${r.to}`);
        for (const f of r.files) console.log(`  ${f.to}: ${f.state}`);
        for (const b of r.addedBehaviors) console.log(`  new behavior: ${b}`);
        for (const b of r.removedBehaviors) console.log(`  behavior removed: ${b}`);
        for (const o of r.staleOverrides) console.log(`  overrides.yaml still names ${o}, which this version no longer has`);
        console.log(r.conflicts ? `  resolve the conflict markers, then run  exoskill verify ${id}` : `  next: exoskill verify ${id}`);
      }
      if (opts.json) return out(results.length === 1 ? results[0] : results);
      if (!ids.length) console.log('No abilities installed in this project. Run exoskill list to browse.');
      break;
    }
    case 'capture': {
      const r = code.capture(root, positional[0], { base: typeof opts.base === 'string' ? opts.base : 'HEAD', params: opts.param });
      if (opts.json) return out(r);
      console.log(`draft package → ${path.relative(cwd, r.dir)}  (stack: ${r.stack})`);
      console.log(`  component files: ${r.files.join(', ') || 'none'}`);
      console.log(`  tests: ${r.tests.join(', ') || 'none'}  → behaviors: ${r.behaviors.join(', ') || 'none'}`);
      console.log(`  anchors: ${r.anchors.join(', ') || 'none'}${r.modified.length ? `\n  edits to existing files are not packaged (the installer wires them): ${r.modified.join(', ')}` : ''}`);
      for (const w of r.warnings) console.log(`  ! ${w}`);
      console.log(`\nnext: fill in summary and each behavior's "says" in ability.yaml, then try it:  exoskill add ${r.name} --on <scope>`);
      break;
    }
    case 'raw-sql': {
      const hits = code.rawSql(root, positional[0]);
      if (opts.json) return out(hits);
      for (const h of hits) console.log(h);
      console.log(`${hits.length} raw SQL statement(s) name ${positional[0]}; static checks cannot see into them`);
      break;
    }
    case 'bind': {
      const ids = selectInstalls(root, positional);
      let bad = 0;
      for (const id of ids) {
        console.log(id);
        for (const a of code.bind(root, code.loadInstall(root, id))) {
          if (!a.ok) bad++;
          console.log(`  ${a.ok ? 'ok  ' : 'MISS'} ${a.name.padEnd(9)} ${a.ok ? a.where : a.reason}`);
        }
      }
      if (bad) process.exitCode = 1;
      break;
    }
    case 'verify': {
      const ids = selectInstalls(root, positional);
      if (!ids.length) return opts.json ? out([]) : console.log('No abilities installed in this project. Run exoskill list to browse.');
      const results = ids.map((id) => code.verify(root, id, { doProve: !!opts.prove, includeTestOutput: !!opts.verbose, sandbox: opts['no-sandbox'] ? false : opts.sandbox ? true : 'auto' }));
      if (opts.json) out(results.map(({ testOutput, ...r }) => r));
      else console.log(results.map(r => verificationReport(r, opts)).join('\n\n'));
      if (process.env.GITHUB_ACTIONS === 'true') githubReport(results, opts.strict, opts.json ? console.error : console.log);
      if (opts.verbose) for (const r of results) if (r.testOutput) (opts.json ? console.error : console.log)(r.testOutput);
      if (results.some(r => verificationFailed(r, opts.strict))) process.exitCode = 1;
      break;
    }
    case 'status': {
      const selected = positional.length ? selectInstalls(root, positional)[0] : undefined;
      const codeRows = code.status(root, selected);
      const agentRows = selected ? [] : catalogRows().filter((r) => r.kind === 'agent');
      if (codeRows.some((r) => r.state === 'drifted' || r.state === 'broken')) process.exitCode = 1;
      if (opts.json) return out({ code: codeRows, agent: agentRows });
      console.log('Project abilities');
      if (!codeRows.length) console.log('  No installs yet. Run exoskill list --kind code to browse.');
      for (const r of codeRows) {
        console.log(`  ${r.id.padEnd(24)} ${r.state}`);
        for (const d of r.detail) console.log(`    - ${d}`);
        if (selected && r.lastVerify?.at) {
          const head = r.lastVerify.head ? ` at commit ${r.lastVerify.head.slice(0, 12)}` : '';
          console.log(`  Last verification: ${r.lastVerify.at}${head}`);
        }
        if (selected || r.state === 'unverified' || r.state === 'broken' || r.state === 'drifted') {
          console.log(`  Run checks: exoskill verify ${r.id}`);
        }
      }
      if (selected) break;
      console.log('\nAgent tools:');
      for (const r of agentRows) console.log(`  ${r.id.padEnd(14)} ${HARNESSES.map((h) => `${h}:${r.installed[h] ? 'yes' : 'no'}`).join(' ')}`);
      break;
    }
    case 'remove': {
      const [id] = selectInstalls(root, positional);
      code.remove(root, id);
      console.log(`removed ${id} (app code is unchanged; remove it separately)`);
      break;
    }
    case 'mcp': {
      const { serve } = await import('./mcp.js');
      serve();
      return;
    }
    case 'tools': {
      const { tools } = await import('./mcp.js');
      return out({ tools });
    }
    case 'invoke': {
      const { invokeTool } = await import('./mcp.js');
      const result = await invokeTool(positional[0], readJsonInput());
      if (result?.pass === false) process.exitCode = 1;
      return out(result);
    }
    case 'compress-output':
    case 'expand-output': {
      const { compressOutput, expandOutput } = await import('./output-compression.js');
      const args = readJsonInput();
      return out(cmd === 'compress-output' ? compressOutput(args) : expandOutput(args));
    }
    case 'compact-check': {
      const { checkCompactReply } = await import('./compact-check.js');
      const result = checkCompactReply(readJsonInput());
      if (!result.pass) process.exitCode = 1;
      return out(result);
    }
    case 'frontend-audit': {
      const { auditFrontend } = await import('./frontend-audit.js');
      return out(await auditFrontend({ url: positional[0], widths: opts.widths?.split(',').map(Number) }));
    }
    case 'pdf-text': {
      const { extractPdfText } = await import('./pdf-text.js');
      return out(extractPdfText({
        file: positional[0],
        first: opts.first === undefined ? undefined : Number(opts.first),
        last: opts.last === undefined ? undefined : Number(opts.last),
        layout: opts.layout === true,
      }));
    }
    case 'pdf-ocr': {
      const { ocrPdf } = await import('./pdf-ocr.js');
      return out(ocrPdf({
        file: positional[0],
        first: opts.first === undefined ? undefined : Number(opts.first),
        last: opts.last === undefined ? undefined : Number(opts.last),
        language: opts.language,
      }));
    }
    case 'pdf-form-inspect': {
      const { inspectPdfForm } = await import('./pdf-forms.js');
      return out(inspectPdfForm({ file: positional[0] }));
    }
    case 'pdf-form-fill': {
      const { fillPdfForm } = await import('./pdf-forms.js');
      return out(fillPdfForm({
        file: positional[0],
        output: positional[1],
        values: opts.values === undefined ? undefined : JSON.parse(opts.values),
        placements: opts.placements === undefined ? undefined : JSON.parse(opts.placements),
      }));
    }
  }
}

main().catch((e) => { console.error(`exoskill: ${e.message}`); process.exitCode = cmd === 'harness' && rest[0] === 'hook' ? 2 : 1; });
