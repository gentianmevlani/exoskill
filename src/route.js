// Rank skills for a prompt (BM25) and match file/command triggers.
import { tokenize } from './text.js';

const K1 = 1.2;
const B = 0.75;

export function scoreAll(index, prompt) {
  const q = [...new Set(tokenize(prompt))];
  if (!q.length) return [];
  const N = index.count;
  const out = [];
  for (const e of index.entries) {
    if (e.level === 'off') continue;
    const tf = {};
    for (const t of e.tokens) tf[t] = (tf[t] || 0) + 1;
    let score = 0;
    const matched = [];
    for (const t of q) {
      const f = tf[t];
      if (!f) continue;
      const n = index.df[t] || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * e.tokens.length) / index.avgLen)));
      matched.push(t);
    }
    // Author prompt keywords / phrases are explicit triggers: strong boost.
    const lowered = String(prompt).toLowerCase();
    let explicit = false;
    for (const p of e.when.prompt) {
      if (p && lowered.includes(String(p).toLowerCase())) { explicit = true; score += 4; }
    }
    if (score > 0) out.push({ id: e.id, score, matched, explicit, entry: e });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Pick skills to surface for a prompt.
 * A result must clear an absolute score floor AND match ≥2 distinct query terms
 * (or one explicit author trigger), and be within `ratio` of the best score.
 */
export function route(index, prompt, { top = 3, minScore = 6, ratio = 0.6 } = {}) {
  const ranked = scoreAll(index, prompt);
  if (!ranked.length) return [];
  const best = ranked[0].score;
  return ranked
    .filter((r) => r.explicit || (r.score >= minScore && r.matched.length >= 2 && r.score >= best * ratio))
    .slice(0, top);
}

// Minimal glob → RegExp: supports **, *, ?, {a,b}.
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      re += '(' + glob.slice(i + 1, end).split(',').map(escape).join('|') + ')';
      i = end;
    } else re += escape(c);
  }
  return new RegExp('(^|/)' + re + '$');
}
function escape(s) { return s.replace(/[.+^$()|[\]\\]/g, '\\$&'); }

export function matchFile(entry, filePath) {
  return entry.when.files.some((g) => globToRegExp(g).test(filePath));
}

export function matchCommand(patterns, command) {
  return patterns.some((p) => { try { return new RegExp(p).test(command); } catch { return false; } });
}
