import { spawnSync } from 'node:child_process';
import { pageRange, withPdfInput } from './pdf-io.js';

const pageLimit = 12;
const timeLimit = 60_000;
const rasterDpi = 300;
const maxRasterEdge = 3500;
const maxPageNumber = 2_147_483_647;

export const pdfOcrTool = {
  name: 'abilities_pdf_ocr',
  description: 'Read scanned PDF pages with OCR. Returns JSON pages with 1-based page numbers and recognized text. Choose an inclusive range of at most 12 pages.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['file'],
    properties: {
      file: { type: 'string' },
      first: { type: 'integer', minimum: 1 },
      last: { type: 'integer', minimum: 1 },
      language: { type: 'string', description: 'Installed Tesseract language code, such as eng (default)' },
    },
  },
};

export function ocrPdf({ file, first: start, last: end, language = 'eng' }, cwd = process.cwd()) {
  const { first, last } = pageRange(start, end);
  if (typeof language !== 'string' || language.length > 64 || !/^\w+(?:\+\w+)*$/.test(language)) {
    throw new Error('language must contain installed Tesseract language codes separated by +');
  }
  const deadline = Date.now() + timeLimit;
  const run = (command, argv, options) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('PDF OCR exceeded its time limit');
    const result = spawnSync(command, argv, {
      env: { ...process.env, LC_ALL: 'C' },
      timeout: Math.min(15_000, remaining),
      maxBuffer: 16 * 1024 * 1024,
      killSignal: 'SIGKILL',
      ...options,
    });
    if (result.error?.code === 'ENOENT') throw new Error(`${command} is required for PDF OCR`);
    if (result.error || result.signal) throw new Error(`${command} failed or exceeded its time or output limit`);
    if (result.status !== 0) throw new Error(`${command} could not process the PDF: ${result.stderr.toString().trim().slice(0, 400)}`);
    return result.stdout;
  };
  const fromPdf = (command, argv) =>
    withPdfInput(file, cwd, (fd) => run(command, argv, { stdio: [fd, 'pipe', 'pipe'] }));
  const probeLast = Math.min(last ?? maxPageNumber, first + pageLimit - 1, maxPageNumber);
  const details = fromPdf('pdfinfo', ['-f', String(first), '-l', String(probeLast), '-']).toString();
  const pageCount = Number(details.match(/^Pages:\s+(\d+)$/m)?.[1]);
  const stop = last ?? pageCount;
  if (!pageCount || first > pageCount || stop > pageCount) {
    throw new Error('requested OCR page range extends past the end of the PDF');
  }
  if (stop - first + 1 > pageLimit) throw new Error(`request at most ${pageLimit} pages per OCR call`);
  const dimensions = new Map(Array.from(
    details.matchAll(/^Page[ \t]+(\d+) size:[ \t]+([\d.]+) x ([\d.]+) pts\b/gm),
    ([, number, width, height]) => [Number(number), Math.max(Number(width), Number(height))],
  ));
  const pages = [];
  for (let page = first; page <= stop; page++) {
    const number = String(page);
    const points = dimensions.get(page);
    if (!Number.isFinite(points) || points <= 0) throw new Error(`could not determine dimensions of PDF page ${page}`);
    // Poppler's scale-to overrides DPI. Only use it when the fixed-DPI page would exceed the cap.
    const resolution = Math.ceil(points * rasterDpi / 72) > maxRasterEdge
      ? ['-scale-to', String(maxRasterEdge)]
      : ['-r', String(rasterDpi)];
    const image = fromPdf('pdftoppm', ['-f', number, '-l', number, '-singlefile', ...resolution, '-gray', '-']);
    const text = run('tesseract', ['stdin', 'stdout', '-l', language], { input: image, maxBuffer: 128 * 1024 });
    pages.push({ page, text: text.toString('utf8').trimEnd() });
  }
  return { pages };
}
