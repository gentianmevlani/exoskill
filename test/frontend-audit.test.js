import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { auditFrontend } from '../src/abilities/frontend-audit.js';
import { serveFixtures } from '../bench/frontend-ability/fixtures.mjs';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

test('frontend audit refuses remote and credentialed URLs before opening Chrome', async () => {
  await assert.rejects(auditFrontend({ url: 'https://example.com' }), /local HTTP/);
  await assert.rejects(auditFrontend({ url: 'http://me:secret@localhost:3000' }), /credential-free/);
});

test('frontend audit measures seeded issues and leaves single-gradient control clean', async (t) => {
  let browser;
  try {
    const startup = process.env.EXOSKILL_CHROME_PATH
      ? { executablePath: process.env.EXOSKILL_CHROME_PATH } : { channel: 'chrome' };
    browser = await chromium.launch({ ...startup, chromiumSandbox: true, timeout: 10_000 });
  } catch (error) {
    if (/distribution.*not found|Executable doesn't exist/i.test(error.message)) return t.skip('Google Chrome unavailable');
    throw error;
  }
  await browser.close();
  const server = await serveFixtures();
  t.after(server.close);
  const real = await auditFrontend({ url: server.origin + '/defects', widths: [360, 1280] });
  const [mobile, desktop] = real.viewports;
  assert.equal(mobile.scrollWidth, 564);
  assert.deepEqual(mobile.findings.map(({ code }) => code), [
    'horizontal-overflow', 'small-target', 'persistent-reduced-motion', 'stacked-decoration',
  ]);
  assert.deepEqual(mobile.findings[1], {
    code: 'small-target', kind: 'review', selector: '#refresh', width: 32, height: 30, referenceSize: 44,
  });
  assert.ok(!desktop.findings.some(({ code }) => code === 'horizontal-overflow'));

  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'abilities_frontend_audit', arguments: { url: server.origin + '/control', widths: [360] } } };
  const cliRun = spawn(process.execPath, [cli, 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 20_000 });
  let stdout = '';
  cliRun.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const result = new Promise((resolve, reject) => {
    cliRun.once('error', reject);
    cliRun.once('close', resolve);
  });
  cliRun.stdin.end(JSON.stringify(request) + '\n');
  assert.equal(await result, 0);
  const control = JSON.parse(stdout).result;
  assert.equal(control.isError, undefined, JSON.stringify(control));
  assert.deepEqual(control.structuredContent.viewports[0].findings, []);
});
