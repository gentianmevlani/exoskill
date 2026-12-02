import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAttemptMemory,
  formatMemoryForPrompt,
  normalizeProposalFormat,
  recordAttemptOutcome,
} from '../src/capability/attempt-memory.js';
import { validateJavaScriptProposal } from '../src/capability/proposal.js';

function makeJson5FixtureFiles() {
  const cliLines = Array.from({ length: 72 }, (_, i) => `// line ${i + 1}`);
  cliLines[0] = '#!/usr/bin/env node';
  cliLines[1] = "import { parse } from './index.js'";
  cliLines[13] = '} else {';
  cliLines[14] = '    const inFilename = argv.defaults[0]';
  cliLines[15] = '';
  cliLines[16] = '    let readStream';
  cliLines[17] = '    if (inFilename) {';
  cliLines[18] = '        readStream = fs.createReadStream(inFilename)';
  cliLines[19] = '    } else {';
  cliLines[20] = '        readStream = process.stdin';
  cliLines[21] = '    }';
  cliLines[61] = '                } else if (argv.outFile) {';
  cliLines[62] = '                    writeStream = fs.createWriteStream(argv.outFile)';
  cliLines[63] = '                } else {';
  cliLines[64] = '                    writeStream = process.stdout';
  cliLines[65] = '                }';
  cliLines[66] = '';
  cliLines[67] = '                writeStream.write(json)';
  const cliText = cliLines.join('\n') + '\n';
  const cliSha = crypto.createHash('sha256').update(cliText).digest('hex');
  const files = {
    'lib/cli.js': { text: cliText, sha256: cliSha },
    'lib/index.js': { text: 'export function parse() {}\n', sha256: 'b'.repeat(64) },
  };
  const findings = [{
    id: '8a97cee833c3377fd0a7', from: 'lib/cli.js', to: 'lib/index.js',
    specifier: './index.js', line: 2, evidenceId: 'ev_1', sourceSha256: cliSha,
  }];
  return { files, findings };
}

test('deterministic format normalization fixes historical JSON5 formatting errors without touching semantics', () => {
  const { files, findings } = makeJson5FixtureFiles();
  const source = { repository: 'https://github.com/json5/json5', commit: 'a'.repeat(40), archiveSha256: 'c'.repeat(64) };

  // Historical Attempt 1 Submission 1 pattern: off-by-one lineStart (65..68 instead of 64..68) + omitted unknowns
  const sub1 = {
    id: 'json5-to-json',
    entrypoint: 'lib/cli.js',
    argv: ['{input}'],
    evidence: [
      { for: 'tool', path: 'lib/cli.js', lineStart: 15, lineEnd: 21, quote: 'const inFilename = argv.defaults[0]\n\n    let readStream\n    if (inFilename) {\n        readStream = fs.createReadStream(inFilename)\n    } else {\n        readStream = process.stdin' },
      { for: 'tool', path: 'lib/cli.js', lineStart: 65, lineEnd: 68, quote: '} else {\n                    writeStream = process.stdout\n                }\n\n                writeStream.write(json)' },
    ],
    sourceFinding: '8a97cee833c3377fd0a7',
  };
  const norm1 = normalizeProposalFormat(sub1, files);
  assert.equal(norm1.normalized.evidence[1].lineStart, 64);
  assert.equal(norm1.normalized.evidence[1].lineEnd, 68);
  assert.deepEqual(norm1.normalized.unknowns, []);
  assert.ok(norm1.repairs.length >= 2);
  const validated1 = validateJavaScriptProposal(norm1.normalized, source, files, findings, 'json5-to-json');
  assert.equal(validated1.entrypoint, 'lib/cli.js');
  assert.deepEqual(validated1.tools[0].argv, ['{input}']);

  // Historical Attempt 2 Submission 1 pattern: read_source "N: " line-number prefixes copied into quote + omitted unknowns
  const sub2 = {
    id: 'json5-to-json',
    entrypoint: 'lib/cli.js',
    argv: ['{input}'],
    evidence: [
      { for: 'tool', path: 'lib/cli.js', lineStart: 15, lineEnd: 15, quote: '15:     const inFilename = argv.defaults[0]' },
      { for: 'tool', path: 'lib/cli.js', lineStart: 65, lineEnd: 68, quote: '65:                     writeStream = process.stdout\n66:                 }\n67: \n68:                 writeStream.write(json)' },
    ],
    sourceFinding: '8a97cee833c3377fd0a7',
  };
  const norm2 = normalizeProposalFormat(sub2, files);
  assert.equal(norm2.normalized.evidence[0].quote, '    const inFilename = argv.defaults[0]');
  assert.ok(norm2.repairs.some((r) => /line-number prefixes/.test(r)));
  const validated2 = validateJavaScriptProposal(norm2.normalized, source, files, findings, 'json5-to-json');
  assert.equal(validated2.provenance.sourceFinding.id, '8a97cee833c3377fd0a7');
});

test('format normalization never approves invented quotes, invalid unknowns, or wrong sourceFinding', () => {
  const { files, findings } = makeJson5FixtureFiles();
  const source = { repository: 'https://github.com/json5/json5', commit: 'a'.repeat(40) };

  const invented = {
    id: 'json5-to-json', entrypoint: 'lib/cli.js', argv: ['{input}'],
    evidence: [{ for: 'tool', path: 'lib/cli.js', lineStart: 15, lineEnd: 15, quote: '15: totally fabricated line' }],
    sourceFinding: '8a97cee833c3377fd0a7',
  };
  const normInv = normalizeProposalFormat(invented, files);
  assert.throws(() => validateJavaScriptProposal(normInv.normalized, source, files, findings), /Citation does not match/);

  const badUnknowns = {
    id: 'json5-to-json', entrypoint: 'lib/cli.js', argv: ['{input}'],
    evidence: [{ for: 'tool', path: 'lib/cli.js', lineStart: 15, lineEnd: 15, quote: 'const inFilename = argv.defaults[0]' }],
    unknowns: 'none',
    sourceFinding: '8a97cee833c3377fd0a7',
  };
  const normBad = normalizeProposalFormat(badUnknowns, files);
  assert.throws(() => validateJavaScriptProposal(normBad.normalized, source, files, findings), /Unknowns must be bounded strings/);
});

test('Attempt Memory preserves rejected contract submissions and runtime validation failures cleanly', (t) => {
  const { files, findings } = makeJson5FixtureFiles();
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'attempt-mem-1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'attempt-mem-2-'));
  t.after(() => { fs.rmSync(dir1, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true }); });

  // Attempt 1: contract rejection (missing sourceFinding) with MCP read trace
  fs.writeFileSync(path.join(dir1, 'mcp-trace.jsonl'), [
    JSON.stringify({ tool: 'get_source_findings', ok: true, count: 1 }),
    JSON.stringify({ tool: 'read_source', ok: true, path: 'lib/cli.js', start: 1, count: 72 }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(dir1, 'submission-1.json'), JSON.stringify({
    result: 'rejected',
    error: 'Cite a source import finding from the selected CLI entrypoint',
    normalized: {
      id: 'json5-to-json', entrypoint: 'lib/cli.js', argv: ['{input}'], unknowns: [],
      evidence: [{ for: 'tool', path: 'lib/cli.js', lineStart: 15, lineEnd: 15, quote: 'const inFilename = argv.defaults[0]' }],
    },
    formatRepairs: ['Defaulted omitted unknowns field to []'],
  }));

  const memory = createAttemptMemory({
    source: { repository: 'https://github.com/json5/json5', commit: 'a'.repeat(40) },
    profile: 'json5-to-json',
    condition: 'source-analysis',
  });
  const e1 = recordAttemptOutcome(memory, {
    number: 1, directory: dir1, draft: null, stage: 'contract',
    error: 'Agent did not submit a valid recipe', sourceFindingsRead: true, files, findings,
  });
  assert.equal(e1.checks.entrypoint, 'pass');
  assert.equal(e1.checks.citations, 'pass');
  assert.equal(e1.checks.sourceFinding, 'fail');
  assert.match(e1.rejection.error, /source import finding/);
  assert.ok(e1.mustChange.some((m) => /Keep entrypoint "lib\/cli\.js"/.test(m)));
  assert.ok(e1.mustChange.some((m) => /get_source_findings/.test(m)));
  assert.equal(memory.discovered.filesRead.length, 1);

  // Attempt 2: semantic runtime validation failure (contract passed, wrong CLI flag)
  const badFlagDraft = {
    id: 'json5-to-json', entrypoint: 'lib/cli.js', argv: ['--wrong', '{input}'], unknowns: [],
    evidence: [{ for: 'tool', path: 'lib/cli.js', lineStart: 15, lineEnd: 15, quote: 'const inFilename = argv.defaults[0]' }],
    sourceFinding: '8a97cee833c3377fd0a7',
  };
  const e2 = recordAttemptOutcome(memory, {
    number: 2, directory: dir2, draft: badFlagDraft, stage: 'validation',
    error: 'Independent JSON value check failed on fixture 1', diagnostics: 'Unknown option --wrong',
    sourceFindingsRead: true, files, findings,
  });
  assert.equal(e2.checks.contract, 'pass');
  assert.equal(e2.checks.buildAndPackage, 'pass');
  assert.equal(e2.checks.acceptance, 'fail');
  assert.ok(e2.mustChange.some((m) => /revise argv/i.test(m)));

  const promptSlice = formatMemoryForPrompt(memory);
  assert.ok(promptSlice.length > 0 && promptSlice.length <= 3500);
  const parsed = JSON.parse(promptSlice);
  assert.equal(parsed.priorAttempts.length, 2);
  assert.equal(parsed.discovered.filesRead[0].path, 'lib/cli.js');
});
