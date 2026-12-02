import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
const fixtures = fileURLToPath(new URL('../bench/skill-to-ability/fixtures.py', import.meta.url));
const dependencies = spawnSync('python3', ['-c', 'import pypdf, reportlab, PIL']).status === 0;
const ocrAvailable = ['pdfinfo', 'pdftoppm', 'tesseract'].every((tool) => !spawnSync(tool, ['-v']).error);
let cwd;

before(() => {
  if (!dependencies) return;
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'abilities-pdf-workflows-'));
  const result = spawnSync('python3', [fixtures, 'generate', cwd], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
after(() => {
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
});

function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...process.env, OMP_THREAD_LIMIT: '1' } });
}

function json(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function verify(input, filled, expected) {
  const result = spawnSync('python3', [fixtures, 'verify', input, filled, JSON.stringify(expected)], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

test('PDF OCR recognizes raster text and preserves the selected original page number', { skip: !dependencies || !ocrAvailable }, () => {
  const result = json(run('pdf-ocr', 'scan-mixed.pdf', '--first', '2', '--last', '2'));
  assert.deepEqual(result.pages.map(({ page, text }) => [page, text.replace(/\s+/g, ' ')]),
    [[2, 'Archive record Reference number 702']]);
  assert.match(run('pdf-ocr', 'scan-mixed.pdf', '--first', '3').stderr, /page range/);
  assert.match(run('pdf-ocr', 'scan-mixed.pdf', '--language', '../eng').stderr, /Tesseract language codes/);
});

test('PDF OCR handles standard and oversized pages in the same request', { skip: !dependencies || !ocrAvailable }, () => {
  const result = json(run('pdf-ocr', 'scan-mixed-size.pdf'));
  assert.deepEqual(result.pages.map(({ page, text }) => [page, text.replace(/\s+/g, ' ')]), [
    [1, 'Standard page Reference number 12'],
    [2, 'Oversize page Reference number 34'],
  ]);
});

test('form inspection and fill support text, checkbox, choice, and radio widgets', { skip: !dependencies }, () => {
  const source = 'form-delivery.pdf';
  const { fields } = json(run('pdf-form-inspect', source));
  assert.deepEqual(fields.map(({ name, type, pages }) => ({ name, type, pages })), [
    { name: 'reference', type: 'text', pages: [1] },
    { name: 'delivery', type: 'choice', pages: [2] },
    { name: 'schedule', type: 'radio', pages: [2] },
  ]);
  const values = { reference: 'TX-804', delivery: 'Courier', schedule: '/Evening' };
  assert.deepEqual(json(run('pdf-form-fill', source, 'delivery.pdf', '--values', JSON.stringify(values))),
    { output: 'delivery.pdf' });
  verify(source, 'delivery.pdf', { values, states: ['/Evening', '/Off'] });
  const intake = { full_name: 'Noor Patel', opt_in: '/Yes' };
  json(run('pdf-form-fill', 'form-intake.pdf', 'intake.pdf', '--values', JSON.stringify(intake)));
  verify('form-intake.pdf', 'intake.pdf', { values: intake, states: ['/Yes'] });
});

test('form placements are visible on rendering and invalid or existing outputs are preserved', { skip: !dependencies }, () => {
  const source = 'form-static.pdf';
  const placements = [{ page: 1, box: [145, 98, 390, 121], text: 'Mara Chen' }];
  const args = ['pdf-form-fill', source, 'placed.pdf', '--placements', JSON.stringify(placements)];
  json(run(...args));
  verify(source, 'placed.pdf', { placements });
  if (ocrAvailable) assert.match(json(run('pdf-ocr', 'placed.pdf')).pages[0].text, /Mara Chen/);

  const bytes = fs.readFileSync(path.join(cwd, 'placed.pdf'));
  assert.match(run(...args).stderr, /already exists/);
  assert.deepEqual(fs.readFileSync(path.join(cwd, 'placed.pdf')), bytes);
  const badPlacement = JSON.stringify([{ ...placements[0], box: [0, 0, 620, 40] }]);
  assert.match(run('pdf-form-fill', source, 'invalid.pdf', '--placements', badPlacement).stderr, /fit inside/);
  assert.match(run('pdf-form-fill', 'form-intake.pdf', 'invalid.pdf', '--values', '{"opt_in":"/Invalid"}').stderr, /invalid option/);
  assert.ok(!fs.existsSync(path.join(cwd, 'invalid.pdf')));
  fs.symlinkSync(os.tmpdir(), path.join(cwd, 'outside'));
  assert.match(run('pdf-form-fill', source, 'outside/external.pdf', '--placements', args.at(-1)).stderr, /inside/);
});
