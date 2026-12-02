import { inspectPdfForm } from './pdf-forms.js';
import { checkCompactReply, markdownParts } from './compact-check.js';

export function preparePdfGeometry({ file, layout }, cwd) {
  const { pages, fields } = inspectPdfForm({ file }, cwd);
  const lines = layout.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) \| (.+)$/);
    return match ? [[...match.slice(1, 5).map(Number), match[5]]] : [];
  });
  if (!pages.length || lines.some(([, , right, bottom]) => !Number.isFinite(right + bottom))) throw new Error('invalid PDF layout');
  return { units: 'PDF points from top-left', pages, fields, labelBounds: lines };
}

export function measureAudit(report, query) {
  return Object.fromEntries(Object.entries(query).map(([key, spec]) => {
    const viewport = report.viewports.find(({ width }) => width === spec.width);
    if (!viewport) throw new Error(`missing viewport ${spec.width}`);
    const rows = viewport.findings.filter((row) => (!spec.code || row.code === spec.code) && (!spec.kind || row.kind === spec.kind));
    let value;
    switch (spec.metric) {
      case 'count': value = rows.length; break;
      case 'distinct-selectors': value = new Set(rows.map((row) => row.selector)).size; break;
      case 'minimum-width-selector':
      case 'minimum-area-selector': {
        const size = (row) => spec.metric === 'minimum-width-selector' ? row.width : row.width * row.height;
        const best = rows.reduce((a, b) => !a || size(b) < size(a) ? b : a, null);
        value = best?.selector ?? null;
        break;
      }
      case 'both-dimensions-under-reference': value = rows.filter((row) => row.width < row.referenceSize && row.height < row.referenceSize).length; break;
      case 'blocked-requests': value = viewport.blockedRequests; break;
      case 'overflow-pixels': value = Math.max(0, viewport.scrollWidth - viewport.width); break;
      default: throw new Error(`unknown audit metric ${spec.metric}`);
    }
    return [key, value];
  }));
}

export function prepareWriting({ source, ...contract }) {
  const baseline = checkCompactReply({ source, draft: source, ...contract });
  const { prose, code } = markdownParts(source);
  return { prose: prose.trim(), code, contract, sourceWords: baseline.words };
}
