// Structured cross-attempt memory and deterministic format normalization.
// Preserves bounded discovery, check outcomes, rejections, and required changes
// across attempts without passing raw conversation transcripts.
import fs from 'node:fs';
import path from 'node:path';
import { isNodeScript } from './proposal.js';

const LINE_PREFIX = /^(\d+): /;

function stripLinePrefixes(quote, fileText) {
  const lines = quote.split('\n');
  if (!lines.length || !lines.every((line) => LINE_PREFIX.test(line))) return null;
  const nums = lines.map((line) => Number(LINE_PREFIX.exec(line)[1]));
  for (let i = 1; i < nums.length; i++) if (nums[i] !== nums[i - 1] + 1) return null;
  const stripped = lines.map((line) => line.replace(LINE_PREFIX, '')).join('\n');
  if (stripped.length < 4 || !fileText.includes(stripped)) return null;
  return { stripped, lineStart: nums[0], lineEnd: nums[nums.length - 1] };
}

function findUniqueLocalSpan(fileLines, quote, hintStart, hintEnd, radius = 5) {
  const span = quote.split('\n').length;
  const lo = Math.max(1, hintStart - radius);
  const hi = Math.min(fileLines.length - span + 1, Math.max(hintStart, hintEnd) + radius);
  const hits = [];
  for (let start = lo; start <= hi; start++) {
    const end = start + span - 1;
    if (fileLines.slice(start - 1, end).join('\n').includes(quote)) hits.push([start, end]);
  }
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Deterministic, format-only normalization. Never modifies semantic fields
 * (entrypoint, argv, binaries, steps, sourceFinding) or invents source quotes.
 * Every adjustment is recorded in `repairs` for auditability.
 */
export function normalizeProposalFormat(draft, files = {}) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return { normalized: draft, repairs: [] };
  const normalized = JSON.parse(JSON.stringify(draft));
  const repairs = [];

  if (normalized.unknowns === undefined) {
    normalized.unknowns = [];
    repairs.push('Defaulted omitted unknowns field to []');
  }

  if (Array.isArray(normalized.evidence)) {
    normalized.evidence = normalized.evidence.map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const file = Object.hasOwn(files, item.path) ? files[item.path] : null;
      if (!file || typeof item.quote !== 'string') return item;
      const copy = { ...item };
      const fileLines = file.text.split('\n');

      const unprefixed = stripLinePrefixes(copy.quote, file.text);
      if (unprefixed) {
        copy.quote = unprefixed.stripped;
        repairs.push(`Stripped read_source line-number prefixes from evidence[${idx}].quote`);
        if (copy.lineStart !== unprefixed.lineStart || copy.lineEnd !== unprefixed.lineEnd) {
          copy.lineStart = unprefixed.lineStart;
          copy.lineEnd = unprefixed.lineEnd;
          repairs.push(`Aligned evidence[${idx}] line range to ${unprefixed.lineStart}..${unprefixed.lineEnd} from stripped prefixes`);
        }
      }

      if (Number.isInteger(copy.lineStart) && Number.isInteger(copy.lineEnd) &&
          copy.lineStart >= 1 && copy.lineEnd >= copy.lineStart && copy.lineEnd - copy.lineStart <= 80 &&
          copy.quote.length >= 4 && copy.quote.length <= 4000) {
        const inRange = copy.lineEnd <= fileLines.length &&
          fileLines.slice(copy.lineStart - 1, copy.lineEnd).join('\n').includes(copy.quote);
        if (!inRange) {
          const found = findUniqueLocalSpan(fileLines, copy.quote, copy.lineStart, copy.lineEnd);
          if (found) {
            repairs.push(`Adjusted evidence[${idx}] lineStart..lineEnd from ${copy.lineStart}..${copy.lineEnd} to ${found[0]}..${found[1]} to match exact verbatim quote`);
            copy.lineStart = found[0];
            copy.lineEnd = found[1];
          }
        }
      }
      return copy;
    });
  }

  return { normalized, repairs };
}

/** Granular check breakdown for a JS proposal draft so retries know what passed vs failed. */
export function inspectJavaScriptDraft(draft, files = {}, findings = undefined) {
  const checks = {
    jsonSyntax: draft && typeof draft === 'object' && !Array.isArray(draft) ? 'pass' : 'fail',
    entrypoint: 'not-run',
    sourceFinding: findings ? 'not-run' : 'not-applicable',
    argv: 'not-run',
    citations: 'not-run',
    unknowns: 'not-run',
  };
  const verifiedCitations = [];
  if (checks.jsonSyntax !== 'pass') return { checks, verifiedCitations };

  const ep = draft.entrypoint;
  const epOk = typeof ep === 'string' && Object.hasOwn(files, ep) &&
    (/\.(?:c|m)?js$/.test(ep) || isNodeScript(files[ep].text));
  checks.entrypoint = epOk ? 'pass' : 'fail';

  if (findings) {
    const match = findings.find((item) => item.id === draft.sourceFinding && item.from === ep);
    checks.sourceFinding = match ? 'pass' : 'fail';
  }

  const argvOk = Array.isArray(draft.argv) && draft.argv.length > 0 && draft.argv.length <= 24 &&
    draft.argv.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 512 && !/[\x00-\x1f]/.test(a)) &&
    draft.argv.some((a) => a.includes('{input}')) &&
    draft.argv.every((a) => !/[{}]/.test(a.replaceAll('{input}', '')));
  checks.argv = argvOk ? 'pass' : 'fail';

  let citationsOk = Array.isArray(draft.evidence) && draft.evidence.length > 0 && draft.evidence.length <= 32 &&
    draft.evidence.some((item) => item?.path === ep && item?.for === 'tool');
  if (Array.isArray(draft.evidence)) {
    for (const item of draft.evidence) {
      const file = item && Object.hasOwn(files, item.path) ? files[item.path] : null;
      if (!file || !Number.isInteger(item.lineStart) || !Number.isInteger(item.lineEnd) ||
          item.lineStart < 1 || item.lineEnd < item.lineStart || typeof item.quote !== 'string' || item.quote.length < 4) {
        citationsOk = false;
        continue;
      }
      const lines = file.text.split('\n');
      if (item.lineEnd <= lines.length && lines.slice(item.lineStart - 1, item.lineEnd).join('\n').includes(item.quote)) {
        verifiedCitations.push({ path: item.path, lineStart: item.lineStart, lineEnd: item.lineEnd });
      } else {
        citationsOk = false;
      }
    }
  }
  checks.citations = citationsOk ? 'pass' : 'fail';

  checks.unknowns = Array.isArray(draft.unknowns) && draft.unknowns.length <= 16 &&
    draft.unknowns.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\x00-\x1f]/.test(v))
    ? 'pass' : 'fail';

  return { checks, verifiedCitations };
}

export function deriveMustChange({ stage, error, checks, attempted, hasFindings }) {
  const actions = [];
  const msg = String(error || '');
  if (stage === 'contract') {
    if (checks.entrypoint === 'pass' && attempted?.entrypoint) {
      const keep = checks.sourceFinding === 'pass' && attempted.sourceFinding
        ? `Keep entrypoint "${attempted.entrypoint}" and sourceFinding "${attempted.sourceFinding}" (already verified).`
        : `Keep entrypoint "${attempted.entrypoint}" unless source disproves it.`;
      actions.push(keep);
    }
    if (checks.jsonSyntax === 'fail') actions.push('Submit valid JSON string in recipeJson.');
    if (checks.entrypoint === 'fail') actions.push('Choose an existing relative .js/.cjs/.mjs file or Node shebang script from list_source.');
    if (hasFindings && checks.sourceFinding === 'fail') actions.push('Call get_source_findings and set sourceFinding to an id whose "from" equals your entrypoint.');
    if (checks.argv === 'fail') actions.push('Provide non-empty argv array of strings containing "{input}" with no other "{...}" templates.');
    if (checks.citations === 'fail') actions.push('Cite exact raw lines from your entrypoint (without "N: " line-number prefixes) with accurate lineStart and lineEnd.');
    if (checks.unknowns === 'fail') actions.push('Set "unknowns" to an array of bounded strings (use [] if none).');
    if (/Unknown proposal field/.test(msg)) actions.push('Only include allowed fields: id, entrypoint, argv, evidence, unknowns' + (hasFindings ? ', sourceFinding.' : '.'));
  } else if (stage === 'validation' || stage === 'build') {
    if (attempted?.entrypoint) {
      actions.push(`Contract passed for entrypoint "${attempted.entrypoint}" with argv ${JSON.stringify(attempted.argv)}. Keep the verified entrypoint unless CLI source points elsewhere.`);
    }
    if (/Overwrite was not denied/.test(msg)) {
      actions.push('Ensure the CLI writes only to stdout and does not overwrite staged workspace files.');
    } else if (/Invalid input produced an output artifact/.test(msg)) {
      actions.push('CLI exited 0 on invalid input; check flags or entrypoint so invalid input fails non-zero.');
    } else {
      actions.push(`Runtime acceptance failed (${msg.slice(0, 220)}). Re-read CLI flag handling in the entrypoint and revise argv so stdout outputs strict JSON for the input file.`);
    }
  } else if (stage === 'agent') {
    if (/did not read source analysis findings/i.test(msg)) actions.push('Call get_source_findings before calling submit_recipe.');
    else actions.push('Ensure submit_recipe is called with a complete recipe before ending the turn.');
  }
  if (!actions.length && msg) actions.push(`Resolve failure: ${msg.slice(0, 240)}`);
  return actions.slice(0, 6);
}

export function createAttemptMemory({ source, profile, condition }) {
  return {
    schema: 'exo-skeleton.attempt-memory/v1',
    repository: source.repository,
    commit: source.commit,
    profile,
    condition,
    discovered: {
      filesRead: [],
      sourceFindingsRead: false,
      entrypointsTried: [],
      sourceFindingsCited: [],
      verifiedCitations: [],
    },
    attempts: [],
  };
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

function readSubmissions(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory)
    .filter((name) => /^submission-\d+\.json$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map((name) => {
      try { return JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')); } catch { return null; }
    })
    .filter(Boolean);
}

function summarizeAttempted(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null;
  return {
    id: typeof draft.id === 'string' ? draft.id : null,
    entrypoint: typeof draft.entrypoint === 'string' ? draft.entrypoint : null,
    argv: Array.isArray(draft.argv) ? draft.argv.slice(0, 24) : null,
    ...(draft.sourceFinding !== undefined ? { sourceFinding: draft.sourceFinding } : {}),
  };
}

function pushUnique(list, value, max) {
  if (value === undefined || value === null || list.length >= max) return;
  const key = typeof value === 'string' ? value : JSON.stringify(value);
  if (!list.some((item) => (typeof item === 'string' ? item : JSON.stringify(item)) === key)) list.push(value);
}

/**
 * Record one completed or failed attempt into structured Attempt Memory.
 * Inspects mcp-trace.jsonl and submission-*.json from the attempt directory
 * so rejected drafts and exact errors are never lost between attempts.
 */
export function recordAttemptOutcome(memory, { number, directory, draft, stage, error, diagnostics, sourceFindingsRead, files, findings }) {
  const trace = readJsonl(path.join(directory, 'mcp-trace.jsonl'));
  for (const event of trace) {
    if (event.tool === 'read_source' && event.path) {
      pushUnique(memory.discovered.filesRead, { path: event.path, start: event.start, count: event.count }, 24);
    }
    if (event.tool === 'get_source_findings' && event.ok) memory.discovered.sourceFindingsRead = true;
  }
  if (sourceFindingsRead) memory.discovered.sourceFindingsRead = true;

  const submissions = readSubmissions(directory);
  const lastSub = submissions.at(-1) || null;
  let effectiveDraft = draft;
  if (!effectiveDraft && lastSub) {
    if (lastSub.normalized && typeof lastSub.normalized === 'object') effectiveDraft = lastSub.normalized;
    else if (typeof lastSub.raw === 'string') {
      try { effectiveDraft = JSON.parse(lastSub.raw); } catch { effectiveDraft = null; }
    }
  }

  const effectiveStage = stage || (lastSub && lastSub.result === 'rejected' ? 'contract' : 'agent');
  const effectiveError = (effectiveStage === 'contract' && lastSub?.error) ? lastSub.error : (error || null);
  const formatRepairs = submissions.flatMap((s) => Array.isArray(s.formatRepairs) ? s.formatRepairs : []).slice(-10);

  const inspected = effectiveDraft ? inspectJavaScriptDraft(effectiveDraft, files, findings) : {
    checks: { jsonSyntax: 'not-run', entrypoint: 'not-run', sourceFinding: findings ? 'not-run' : 'not-applicable', argv: 'not-run', citations: 'not-run', unknowns: 'not-run' },
    verifiedCitations: [],
  };

  const attempted = summarizeAttempted(effectiveDraft);
  if (attempted?.entrypoint) pushUnique(memory.discovered.entrypointsTried, attempted.entrypoint, 8);
  if (attempted?.sourceFinding) pushUnique(memory.discovered.sourceFindingsCited, attempted.sourceFinding, 8);
  for (const c of inspected.verifiedCitations) pushUnique(memory.discovered.verifiedCitations, c, 12);

  const passedContract = Boolean(draft) && effectiveStage !== 'contract';
  const checks = {
    sourceFindingsRead: findings ? (sourceFindingsRead ? 'pass' : 'fail') : 'not-applicable',
    ...inspected.checks,
    contract: passedContract ? 'pass' : (submissions.length ? 'fail' : 'not-run'),
    buildAndPackage: effectiveStage === 'pass' || effectiveStage === 'validation' ? 'pass' : (effectiveStage === 'build' ? 'fail' : 'not-run'),
    acceptance: effectiveStage === 'pass' ? 'pass' : (effectiveStage === 'validation' ? 'fail' : 'not-run'),
  };

  const entry = {
    attempt: number,
    outcome: effectiveStage === 'pass' ? 'pass' : 'fail',
    stage: effectiveStage,
    submissions: submissions.length,
    attempted,
    formatRepairs,
    checks,
    rejection: effectiveStage === 'pass' ? null : {
      stage: effectiveStage,
      error: effectiveError,
      diagnostics: diagnostics ? String(diagnostics).slice(-1200) : null,
    },
    mustChange: effectiveStage === 'pass' ? [] : deriveMustChange({
      stage: effectiveStage,
      error: effectiveError,
      checks,
      attempted,
      hasFindings: Boolean(findings),
    }),
  };

  memory.attempts.push(entry);
  return entry;
}

/** Compact, bounded JSON representation of Attempt Memory for the next attempt prompt. */
export function formatMemoryForPrompt(memory) {
  if (!memory || !memory.attempts.length) return '';
  const payload = {
    discovered: memory.discovered,
    priorAttempts: memory.attempts.map((a) => ({
      attempt: a.attempt,
      stage: a.stage,
      attempted: a.attempted,
      checks: a.checks,
      rejection: a.rejection,
      mustChange: a.mustChange,
    })),
  };
  return JSON.stringify(payload).slice(0, 3500);
}
