import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newPdfOutput, withPdfInput } from './pdf-io.js';

const worker = fileURLToPath(new URL('./pdf-forms.py', import.meta.url));
const file = { type: 'string', description: 'PDF path relative to the server working directory' };

export const pdfFormInspectTool = {
  name: 'abilities_pdf_form_inspect',
  description: 'Inspect PDF form pages and list named AcroForm fields, their types, current values, and allowed option values.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { type: 'object', additionalProperties: false, required: ['file'], properties: { file } },
};

export const pdfFormFillTool = {
  name: 'abilities_pdf_form_fill',
  description: 'Fill named AcroForm fields or add text to a static PDF at supplied positions. Creates a new PDF and refuses overwrite. Supply either values or placements.',
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['file', 'output'],
    properties: {
      file,
      output: file,
      values: { type: 'object', additionalProperties: { type: 'string' }, description: 'Map inspected field names to text or exact option values' },
      placements: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['page', 'box', 'text'],
          properties: {
            page: { type: 'integer', minimum: 1 },
            box: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[left, top, right, bottom] in PDF points from the top-left of the crop box' },
            text: { type: 'string' },
            fontSize: { type: 'number', minimum: 4, maximum: 72 },
          },
        },
      },
    },
  },
};

function run(file, request, cwd) {
  const input = JSON.stringify(request);
  if (Buffer.byteLength(input) > 128 * 1024) throw new Error('PDF form request exceeds 128 KiB');
  return withPdfInput(file, cwd, (fd) => {
    const result = spawnSync('python3', ['-I', '-B', worker], {
      input,
      stdio: ['pipe', 'pipe', 'pipe', fd],
      timeout: 30_000,
      maxBuffer: 40 * 1024 * 1024,
      killSignal: 'SIGKILL',
    });
    if (result.error?.code === 'ENOENT') throw new Error('python3 with pypdf is required for PDF forms');
    if (result.error || result.signal) throw new Error('PDF form worker failed or exceeded its time or output limit');
    if (result.status !== 0) throw new Error(result.stderr.toString().trim().split('\n').at(-1)?.slice(0, 400) || 'PDF form operation failed');
    return result.stdout;
  });
}

export function inspectPdfForm({ file }, cwd = process.cwd()) {
  return JSON.parse(run(file, { operation: 'inspect' }, cwd).toString());
}

export function fillPdfForm({ file, output, values, placements }, cwd = process.cwd()) {
  if ((values === undefined) === (placements === undefined)) throw new Error('supply either values or placements');
  const publish = newPdfOutput(output, cwd);
  const pdf = run(file, { operation: 'fill', values, placements }, cwd);
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('PDF form worker produced invalid output');
  publish(pdf);
  return { output };
}
