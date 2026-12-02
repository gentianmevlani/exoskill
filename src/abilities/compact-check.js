const maxText = 64 * 1024;
const strings = { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 256 } };

export const compactCheckTool = {
  name: 'abilities_compact_check',
  description: 'Verify a concise draft against a prose word budget, exact required and forbidden literals, and unchanged Markdown code blocks. Returns actionable violations.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['source', 'draft', 'maxWords'],
    properties: {
      source: { type: 'string', maxLength: maxText }, draft: { type: 'string', maxLength: maxText },
      maxWords: { type: 'integer', minimum: 1, maximum: 10000 }, required: strings, forbidden: strings,
      caseInsensitiveRequired: { ...strings, description: 'Required literals explicitly approved for case-insensitive matching.' },
    },
  },
};

export function markdownParts(text, rewrite) {
  const code = [];
  const prose = [];
  let fence;
  let block;
  const lines = (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((line) => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n?$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        block.push(line.replace(/\r?\n$/, ''));
        code.push(block.join(''));
        fence = undefined;
      } else {
        block.push(line);
      }
    } else if (marker) {
      fence = marker[1];
      block = [line];
    } else {
      const updated = rewrite ? rewrite(line) : line;
      prose.push(updated);
      return updated;
    }
    return line;
  });
  return { code, prose: prose.join(''), unclosed: Boolean(fence), text: rewrite ? lines.join('') : text };
}

export function checkCompactReply({ source, draft, maxWords, required = [], caseInsensitiveRequired = [], forbidden = [] }) {
  if ([source, draft].some((item) => typeof item !== 'string' || Buffer.byteLength(item) > maxText)) {
    throw new Error('source and draft must be strings up to 64 KiB');
  }
  if (!Number.isInteger(maxWords) || maxWords < 1 || maxWords > 10_000) {
    throw new Error('maxWords must be an integer from 1 to 10000');
  }
  for (const [name, values] of Object.entries({ required, caseInsensitiveRequired, forbidden })) {
    if (!Array.isArray(values) || values.length > 50 ||
        values.some((item) => typeof item !== 'string' || !item.trim() || item.length > 256)) {
      throw new Error(`${name} must contain at most 50 nonempty strings of up to 256 characters`);
    }
  }
  const original = markdownParts(source);
  if (original.unclosed) throw new Error('source contains an unclosed Markdown code block');
  const candidate = markdownParts(draft);
  const words = candidate.prose.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  const violations = [];
  if (!draft.trim()) violations.push({ code: 'empty-draft' });
  if (words > maxWords) violations.push({ code: 'word-budget', words, maxWords });
  const missing = [...new Set(required)].filter((literal) => !draft.includes(literal));
  const folded = draft.toLowerCase();
  const missingInsensitive = [...new Set(caseInsensitiveRequired)].filter((literal) => !folded.includes(literal.toLowerCase()));
  const present = [...new Set(forbidden)].filter((literal) => draft.includes(literal));
  if (missing.length) violations.push({ code: 'missing-literals', literals: missing });
  if (missingInsensitive.length) violations.push({ code: 'missing-case-insensitive-literals', literals: missingInsensitive });
  if (present.length) violations.push({ code: 'forbidden-literals', literals: present });
  if (candidate.unclosed) violations.push({ code: 'unclosed-code' });
  if (original.code.length !== candidate.code.length ||
      original.code.some((value, index) => candidate.code[index] !== value)) {
    violations.push({ code: 'changed-code' });
  }
  return { pass: violations.length === 0, words, maxWords, violations };
}

const protectedLine = /^(?: {4}| {0,3}\t| *>)/;

function trimProseLead(line) {
  if (protectedLine.test(line)) return line;
  return line
    .replace(/^( {0,3})(?:Please note that|It is worth noting that|It is important to note that) (?=[A-Za-z])/, '$1')
    .replace(/^( {0,3})(?:For clarity,|To be clear,) (?=[A-Za-z])/, '$1')
    .replace(/^( {0,3})In order to (?=[A-Za-z])/, '$1To ');
}

// Built-in edits target sentence openers. Other wording changes require
// caller-approved equivalents. Failed changes leave the original draft intact.
export function shortenCompactReply({ rewrites = [], ...contract }) {
  if (!Array.isArray(rewrites) || rewrites.length > 50 || rewrites.some((rule) =>
    !rule || typeof rule.from !== 'string' || !rule.from.trim() || typeof rule.to !== 'string' ||
    rule.from.length > 256 || rule.to.length >= rule.from.length || /[\r\n]/.test(rule.from + rule.to))) {
    throw new Error('supply up to 50 single-line rewrites with shorter replacements');
  }
  const overBudgetOnly = ({ violations }) => violations.length === 1 && violations[0].code === 'word-budget';
  let verdict = checkCompactReply(contract);
  if (!overBudgetOnly(verdict) || /`{3,}|~{3,}|<(?:pre|code)\b/i.test(markdownParts(contract.draft).prose)) return contract.draft;
  let draft = contract.draft;
  const trimmed = markdownParts(draft, (line) => trimProseLead(line)).text;
  if (trimmed !== draft) {
    const checked = checkCompactReply({ ...contract, draft: trimmed });
    if (checked.pass) return trimmed;
    if (overBudgetOnly(checked) && checked.words < verdict.words) {
      draft = trimmed;
      verdict = checked;
    }
  }
  for (const { from, to } of rewrites) {
    const candidate = markdownParts(draft, (line) => {
      if (protectedLine.test(line) || line.includes('`')) return line;
      // Match whole words when a literal starts or ends with a word character.
      const word = /[\p{L}\p{N}_]/u;
      let cursor = 0;
      let edited = '';
      for (let index = line.indexOf(from); index !== -1; index = line.indexOf(from, cursor)) {
        const end = index + from.length;
        const touchesWord = (word.test(from[0]) && word.test(line[index - 1] ?? '')) ||
          (word.test(from.at(-1)) && word.test(line[end] ?? ''));
        edited += line.slice(cursor, index) + (touchesWord ? from : to);
        cursor = end;
      }
      return edited + line.slice(cursor);
    }).text;
    if (candidate === draft) continue;
    const checked = checkCompactReply({ ...contract, draft: candidate });
    if (checked.pass) return candidate;
    if (overBudgetOnly(checked) && checked.words < verdict.words) {
      draft = candidate;
      verdict = checked;
    }
  }
  return contract.draft;
}
