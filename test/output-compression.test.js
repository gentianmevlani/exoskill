import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compressOutput, expandOutput } from '../src/abilities/output-compression.js';

test('tool output table round-trips nested records and exact non-whitespace JSON tokens', () => {
  const records = Array.from({ length: 35 }, (_, index) => ({
    'qualified-record-path': '/reports/' + index,
    'cache-policy-label': 'never',
    'has-original-value': index % 2 === 0,
  }));
  const text = JSON.stringify({ report: { records, mode: 'reduce' } }, null, 2);
  const compressed = compressOutput({ text });
  assert.equal(compressed.format, 'json-tables');
  assert.ok(compressed.outputBytes < compressed.inputBytes);
  assert.equal(JSON.parse(compressed.text).report.records.$rowCount, records.length);
  assert.equal(expandOutput(compressed).text, JSON.stringify(JSON.parse(text)));
});

test('table expansion accepts older views and checks the row count of newer views', () => {
  const legacy = { $columns: ['id'], $rows: [[1], [2]] };
  const decode = (metadata) => expandOutput({ format: 'json-tables', text: JSON.stringify(metadata) }).text;
  assert.equal(decode(legacy), '[{"id":1},{"id":2}]');
  assert.equal(decode({ ...legacy, $rowCount: 2 }), '[{"id":1},{"id":2}]');
  assert.throws(() => decode({ ...legacy, $rowCount: 3 }), /invalid JSON table/);
});

test('lexical fallback preserves duplicate keys, numeric spelling, string escapes and reserved table keys', () => {
  const text = String.raw`{ "fact": 9007199254740993, "fact": -0, "path": "x\/y", "$rows": 17 }`;
  const compressed = compressOutput({ text });
  assert.equal(compressed.format, 'json');
  assert.equal(expandOutput(compressed).text, String.raw`{"fact":9007199254740993,"fact":-0,"path":"x\/y","$rows":17}`);
});

test('line dictionary preserves every repeated line, blank line and line ending', () => {
  const text = Array.from({ length: 60 }, (_, index) => [
    '# Event detail: job ' + index,
    'payload received successfully',
    '',
  ].join('\r\n')).join('\r\n') + '\r\n';
  const compressed = compressOutput({ text });
  assert.equal(compressed.format, 'line-dictionary');
  assert.equal(expandOutput(compressed).text, text);
  assert.deepEqual(compressOutput({ text }), compressed);
});

test('output expansion rejects invalid references and oversized materialization', () => {
  assert.throws(() => expandOutput({
    format: 'line-dictionary', text: '{"dictionary":[],"lines":[0]}',
  }), /invalid dictionary reference/);
  assert.throws(() => expandOutput({
    format: 'line-dictionary', text: JSON.stringify({ dictionary: ['x'.repeat(3072)], lines: Array(400).fill(0) }),
  }), /expanded output exceeds/);
});
