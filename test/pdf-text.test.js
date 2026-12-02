import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { extractPdfText } from '../src/abilities/pdf-text.js';
import { samplePdf } from './fixtures/pdf-text.js';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
const poppler = spawnSync('pdftotext', ['-v']).status === 0;

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-pdf-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sample file.pdf'), samplePdf());
  return root;
}

test('PDF CLI extracts Unicode, layout and empty pages with original page numbers', { skip: !poppler }, (t) => {
  const cwd = workspace(t);
  const run = spawnSync(process.execPath, [cli, 'pdf-text', 'sample file.pdf', '--layout'], { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { pages } = JSON.parse(run.stdout);
  assert.deepEqual(pages.slice(0, 2), [{ page: 1, text: 'Café ledger\nBatch: A-17' }, { page: 2, text: '' }]);
  assert.equal(pages[2].page, 3);
  assert.match(pages[2].text, /^Item {2,}Qty\nPaper {2,}7$/);
});

test('PDF MCP passes the inclusive range through and reports invalid input', { skip: !poppler }, (t) => {
  const cwd = workspace(t);
  const rows = [{ first: 2, last: 2 }, { first: 2, last: 4 }, { first: '2' }, { first: 3, last: 2 }].map((options, id) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'abilities_pdf_text', arguments: { file: 'sample file.pdf', ...options } },
  }));
  const run = spawnSync(process.execPath, [cli, 'mcp'], { cwd, input: rows.map(JSON.stringify).join('\n') + '\n', encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const [valid, ...invalid] = run.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(valid.result.structuredContent, { pages: [{ page: 2, text: '' }] });
  assert.ok(invalid.every((row) => row.result.isError));
});

test('PDF extraction rejects path traversal, outside symlinks and non-files', (t) => {
  const cwd = workspace(t);
  const external = workspace(t);
  const outside = path.join(external, 'sample file.pdf');
  fs.symlinkSync(outside, path.join(cwd, 'outside.pdf'));
  assert.throws(() => extractPdfText({ file: path.relative(cwd, outside) }, cwd), /inside/);
  assert.throws(() => extractPdfText({ file: outside }, cwd), /relative/);
  assert.throws(() => extractPdfText({ file: 'outside.pdf' }, cwd), /inside/);
  assert.throws(() => extractPdfText({ file: '.' }, cwd), /regular file/);
});

test('PDF CLI reports an actionable error if Poppler is missing', (t) => {
  const cwd = workspace(t);
  const run = spawnSync(process.execPath, [cli, 'pdf-text', 'sample file.pdf'], {
    cwd, env: { ...process.env, PATH: cwd }, encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /pdftotext is required \(Poppler\)/);
});
