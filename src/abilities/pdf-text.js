import { spawnSync } from 'node:child_process';
import { pageRange, withPdfInput } from './pdf-io.js';

export const pdfTextTool = {
  name: 'abilities_pdf_text',
  description: 'Extract embedded PDF text as JSON pages with 1-based page numbers and text. Use first and last for an inclusive range and layout to preserve columns. Pages without embedded text return an empty string.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['file'],
    properties: {
      file: { type: 'string', description: 'PDF path relative to the server working directory' },
      first: { type: 'integer', minimum: 1 },
      last: { type: 'integer', minimum: 1 },
      layout: { type: 'boolean' },
    },
  },
};

export function extractPdfText(args, cwd = process.cwd()) {
  const { file, layout = false } = args;
  const { first, last } = pageRange(args.first, args.last);
  if (typeof layout !== 'boolean') throw new Error('layout must be a boolean');

  return withPdfInput(file, cwd, (fd) => {
    const argv = ['-enc', 'UTF-8', '-eol', 'unix', '-f', String(first)];
    if (last !== undefined) argv.push('-l', String(last));
    if (layout) argv.push('-layout');
    const result = spawnSync('pdftotext', [...argv, '-', '-'], {
      stdio: [fd, 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
      killSignal: 'SIGKILL',
    });
    if (result.error?.code === 'ENOENT') throw new Error('pdftotext is required (Poppler)');
    if (result.error || result.signal) throw new Error('pdftotext failed or exceeded its time or output limit');
    if (result.status !== 0 || !result.stdout.endsWith('\f')) {
      throw new Error('PDF could not be read for the requested pages');
    }
    const pages = result.stdout.slice(0, -1).split('\f');
    if (last !== undefined && pages.length !== last - first + 1) {
      throw new Error('requested page range extends past the end of the PDF');
    }
    return { pages: pages.map((text, index) => ({ page: first + index, text: text.trimEnd() })) };
  });
}
