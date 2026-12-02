// MCP server (stdio, newline-delimited JSON-RPC 2.0) so any MCP-speaking agent can use Abilities:
// Claude Code, Codex, Cursor, Windsurf, Copilot, Zed…  Start with: agent-abilities mcp
//
// Agent tools are never installed from here: abilities_add returns their install plan, and the
// agent runs those commands through its own shell, where the user's permission prompts apply.
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { loadCatalog, catalogDirs } from './catalog.js';
import { detect, plan, HARNESSES } from './agent.js';
import * as code from './code.js';
import { extractPdfText, pdfTextTool } from './pdf-text.js';
import { ocrPdf, pdfOcrTool } from './pdf-ocr.js';
import { inspectPdfForm, fillPdfForm, pdfFormInspectTool, pdfFormFillTool } from './pdf-forms.js';
import { auditFrontend, frontendAuditTool } from './frontend-audit.js';
import { checkCompactReply, compactCheckTool } from './compact-check.js';
import { compressOutput, expandOutput, outputCompressTool, outputExpandTool } from './output-compression.js';
import { verifyResult, verifyResultTool } from './verify-result.js';

const { version: VERSION } = createRequire(import.meta.url)('../../package.json');
const PROTOCOL = '2025-06-18';

const str = { type: 'string' };
export const tools = [
  outputCompressTool,
  outputExpandTool,
  compactCheckTool,
  verifyResultTool,
  frontendAuditTool,
  pdfTextTool,
  pdfOcrTool,
  pdfFormInspectTool,
  pdfFormFillTool,
  {
    name: 'abilities_list',
    description: 'List what can be added: agent tools (caveman, headroom, taste…) for Claude Code/Codex, and code abilities (undo-delete…) installed into this repo. Shows what is already installed. Use to show the user a picker.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['agent', 'code'] }, cwd: str } },
  },
  {
    name: 'abilities_add',
    description: 'Add one ability. Code ability: writes .abilities/<id>@<scope>/ and returns the contract, anchors and tests to satisfy; then implement it and call abilities_verify. Agent tool: returns the install commands and source repo only — show them to the user and, if they agree, run them with your shell tool.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: str,
        on: { type: 'string', description: 'scope for code abilities, e.g. the table name' },
        params: { type: 'object', additionalProperties: { type: 'string' } },
        harness: { type: 'string', enum: ['claude', 'codex', 'all'], description: 'agent tools: which harness to plan for (default all)' },
        with_requires: { type: 'boolean', description: 'code abilities: also add the abilities this one requires, on the same scope (default: refuse if they are absent)' },
        tests: { type: 'string', enum: ['auto', 'agent'], description: 'code abilities: "agent" skips package test templates (app not shaped like them); you then write the tests' },
        cwd: str,
      },
    },
  },
  {
    name: 'abilities_verify',
    description: 'Verify installed code abilities: anchors, trusted checks (file:line findings), behavior tests, and the before-install proof. The only judge of whether an ability is installed. Never calls a model.',
    inputSchema: { type: 'object', properties: { install: str, prove: { type: 'boolean' }, sandbox: { type: 'boolean', description: 'true: run the tests in a no-network, read-only container. Default: only for packages that came from git. There is no way to turn the container off from here; that is the user\'s call on the command line.' }, cwd: str } },
  },
  {
    name: 'abilities_status',
    description: 'Fast status of every code ability in this repo (installed / drifted / broken / unverified) plus which agent tools are installed. No tests run.',
    inputSchema: { type: 'object', properties: { cwd: str } },
  },
  {
    name: 'abilities_bind',
    description: 'Resolve the anchors (tables, columns, symbols, files) of installed code abilities against the current tree.',
    inputSchema: { type: 'object', properties: { install: str, cwd: str } },
  },
];

function rootOf(args) { return code.repoRoot(args.cwd || process.cwd()); }

const handlers = {
  abilities_compress_output: compressOutput,
  abilities_expand_output: expandOutput,
  abilities_compact_check: checkCompactReply,
  abilities_verify_result: verifyResult,
  abilities_frontend_audit: auditFrontend,
  abilities_pdf_text(args) {
    return extractPdfText(args);
  },
  abilities_pdf_ocr: ocrPdf,
  abilities_pdf_form_inspect: inspectPdfForm,
  abilities_pdf_form_fill: fillPdfForm,
  abilities_list(args) {
    const root = rootOf(args);
    const installs = code.readLock(root).installs;
    return loadCatalog(catalogDirs(root))
      .filter((e) => !args.kind || e.kind === args.kind)
      .map((e) => ({
        id: e.id, kind: e.kind, summary: e.summary, tags: e.tags, source: e.source,
        installed: e.kind === 'agent' ? detect(e, { cwd: root }) : Object.keys(installs).filter((k) => k.startsWith(e.id + '@')),
      }));
  },
  abilities_add(args) {
    const root = rootOf(args);
    const e = loadCatalog(catalogDirs(root)).find((x) => x.id === args.id);
    if (!e) throw new Error(`unknown ability: ${args.id}`);
    if (e.kind === 'agent') {
      if (e.origin === 'project') throw new Error(`${e.id} comes from this repo's abilities-catalog/ and is not installable as an agent tool`);
      const harnesses = !args.harness || args.harness === 'all' ? HARNESSES : [args.harness];
      const installed = detect(e, { cwd: root });
      const todo = harnesses.filter((h) => !installed[h]);
      return {
        id: e.id, kind: 'agent', source: e.source, installed, notes: e.doc.notes || null,
        commands: plan(e, todo).map((s) => s.cmd),
        next: todo.length ? 'Show these commands and the source repo to the user. Run them with your shell tool only if they agree.' : 'Already installed for the requested harnesses.',
      };
    }
    const r = code.add(e, { root, on: args.on, params: args.params || {}, tests: args.tests === 'agent' ? 'agent' : 'auto', resolve: args.with_requires ? (id) => loadCatalog(catalogDirs(root)).find((x) => x.id === id && x.kind === 'code') : null });
    return {
      id: r.id, kind: 'code', dir: r.dir, params: r.params, anchors: r.anchors, requires: r.requires,
      files: r.files, alsoAdded: r.added.map((a) => a.id),
      behaviors: r.contract.behaviors, invariants: r.contract.invariants,
      tests: r.stack ? `template for ${r.stack} written to ${r.dir}/verify/` : `none for this stack: write one test per behavior in ${r.dir}/verify/*.test.js named "<behavior-id>: …"`,
      next: `${r.files.length ? 'Component files were written into the repo (listed in files). Wire them into the app' : 'Implement the contract'} so every anchor resolves, then call abilities_verify with install "${r.id}". It is not installed until verify passes.`,
    };
  },
  abilities_verify(args) {
    const root = rootOf(args);
    const ids = args.install ? [args.install] : Object.keys(code.readLock(root).installs);
    return ids.map((id) => {
      const { testOutput, ...r } = code.verify(root, id, { doProve: !!args.prove, sandbox: args.sandbox === true ? true : 'auto' });
      return r.ok ? r : { ...r, testOutput: testOutput.slice(-4000) };
    });
  },
  abilities_status(args) {
    const root = rootOf(args);
    return { code: code.status(root), agent: handlers.abilities_list({ ...args, kind: 'agent' }).map(({ id, installed }) => ({ id, installed })) };
  },
  abilities_bind(args) {
    const root = rootOf(args);
    const ids = args.install ? [args.install] : Object.keys(code.readLock(root).installs);
    return Object.fromEntries(ids.map((id) => [id, code.bind(root, code.loadInstall(root, id))]));
  },
};

export function invokeTool(name, args = {}) {
  if (!Object.hasOwn(handlers, name)) throw new Error(`unknown tool: ${name}`);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('tool input must be a JSON object');
  return handlers[name](args);
}

export function handle(msg) {
  const { id, method, params = {} } = msg;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code_, message) => ({ jsonrpc: '2.0', id, error: { code: code_, message } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params.protocolVersion || PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'agent-abilities', version: VERSION },
        instructions: 'Abilities: agent tools you can pick (abilities_list → abilities_add returns install commands for the user to approve) and code capabilities installed into the repo. abilities_verify is the only judge of whether a code ability is installed.',
      });
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools });
    case 'tools/call': {
      if (!Object.hasOwn(handlers, params.name)) return fail(-32602, `unknown tool: ${params.name}`);
      const success = (out) => reply({
        content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        structuredContent: Array.isArray(out) ? { results: out } : out,
      });
      const error = (e) => reply({ content: [{ type: 'text', text: String(e.message) }], isError: true });
      try {
        const out = invokeTool(params.name, params.arguments);
        return out instanceof Promise ? out.then(success).catch(error) : success(out);
      } catch (e) {
        return error(e);
      }
    }
    default:
      return id === undefined ? null : fail(-32601, `method not found: ${method}`);
  }
}

export function serve(input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); return; }
    const write = (res) => { if (res) output.write(JSON.stringify(res) + '\n'); };
    const res = handle(msg);
    if (res instanceof Promise) void res.then(write);
    else write(res);
  });
}
