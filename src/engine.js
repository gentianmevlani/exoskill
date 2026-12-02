// Harness-neutral reflex engine. Adapters translate harness hook payloads into
// these events and translate the result back into the harness's output format.
import fs from 'node:fs';
import { route, scoreAll, matchFile, matchCommand } from './route.js';
import { parseFrontmatter } from './scan.js';
import { log } from './state.js';
import { checkFile, formatFindings } from './checks.js';

const FULL_INJECT_MAX = 6000; // chars; larger skills are surfaced, not inlined

function onCooldown(session, e) {
  if (session.used[e.id] !== undefined) return true; // already loaded this session
  const last = session.surfaced[e.id];
  return last !== undefined && session.turn - last < e.cooldown;
}

function body(e) {
  try {
    const text = fs.readFileSync(e.file, 'utf8');
    return (parseFrontmatter(text)?.body ?? text).trim();
  } catch { return null; }
}

function short(s, n = 220) {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

export function formatSurface(entries, why) {
  if (!entries.length) return null;
  const parts = [];
  const listed = entries.filter((e) => !(e.inject === 'full' && e.bodyChars <= FULL_INJECT_MAX));
  const inlined = entries.filter((e) => e.inject === 'full' && e.bodyChars <= FULL_INJECT_MAX);
  if (listed.length) {
    parts.push(
      `[reflex] Installed skills that match ${why}. If one applies, load it with the Skill tool before continuing; ignore any that do not fit:\n` +
        listed.map((e) => `- \`${e.id}\` — ${short(e.message || e.description || '(no description)')}`).join('\n'),
    );
  }
  for (const e of inlined) {
    const b = body(e);
    if (b) parts.push(`[reflex] Active skill \`${e.id}\`:\n${b}`);
  }
  return parts.join('\n\n') || null;
}

function surface(session, entries, trigger) {
  const fresh = entries.filter((e) => !onCooldown(session, e));
  for (const e of fresh) session.surfaced[e.id] = session.turn;
  if (fresh.length) log({ type: 'surfaced', session: session.id, turn: session.turn, trigger, ids: fresh.map((e) => e.id) });
  return fresh;
}

const WHY = {
  prompt: 'this request',
  session_start: 'this workspace (always-on)',
  after_edit: 'the file you just edited',
  after_command: 'the command you just ran',
  command_failed: 'the failure you just hit',
};

/**
 * @param {string} event  session_start | prompt | skill_used | before_command | after_command | command_failed | after_edit | stop
 * @param {object} p      { prompt?, skill?, command?, file?, source?, stopHookActive? }
 * @returns {{ context: string|null, deny: string|null, blockStop: string|null }}
 */
export function handle(index, session, event, p = {}) {
  const res = { context: null, deny: null, blockStop: null };
  const entries = index.entries;

  switch (event) {
    case 'session_start': {
      if (p.source === 'compact' || p.source === 'clear') session.used = {}; // context is gone; allow resurfacing
      const always = entries.filter((e) => e.level === 'always');
      for (const e of always) delete session.surfaced[e.id];
      res.context = formatSurface(surface(session, always, 'session_start'), WHY.session_start);
      break;
    }
    case 'prompt': {
      session.turn += 1;
      session.candidates = scoreAll(index, p.prompt || '').slice(0, 10).map((r) => r.id);
      const picked = route(index, p.prompt || '').map((r) => r.entry);
      res.context = formatSurface(surface(session, picked, 'prompt'), WHY.prompt);
      break;
    }
    case 'skill_used': {
      const id = resolveSkillId(index, p.skill);
      if (!id) break;
      const attributed = session.surfaced[id] !== undefined;
      session.used[id] = session.turn;
      log({ type: 'used', session: session.id, turn: session.turn, id, attributed });
      break;
    }
    case 'before_command': {
      const cmd = p.command || '';
      for (const e of entries) {
        if (e.level !== 'require' || !e.require_before.length) continue;
        if (session.used[e.id] !== undefined) continue;
        const pats = e.require_before.filter((x) => x !== '@stop');
        if (pats.length && matchCommand(pats, cmd)) {
          session.surfaced[e.id] = session.turn;
          log({ type: 'gated', session: session.id, turn: session.turn, id: e.id, command: cmd.slice(0, 200) });
          res.deny = `[reflex gate] This command is blocked until the skill \`${e.id}\` has been used in this session. ` +
            `Load it with the Skill tool, follow it, then retry.${e.message ? ' ' + e.message : ''}`;
          return res;
        }
      }
      break;
    }
    case 'after_command':
    case 'command_failed': {
      const cmd = p.command || '';
      const rank = new Map((session.candidates || []).map((id, i) => [id, i]));
      const cands = new Set(rank.keys());
      const hits = entries.filter((e) =>
        e.level !== 'off' && (
          ((e.level === 'nudge' || e.level === 'require') && matchCommand(e.when.commands, cmd)) ||
          (event === 'command_failed' && (e.when.events.includes('command_failed') ||
            (cands.has(e.id) && e.hints.events.includes('command_failed'))))
        ));
      // Explicit author triggers first, then by how well the skill matched the user's last prompt.
      hits.sort((a, b) => (a.level === 'route') - (b.level === 'route') || (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99));
      // Author triggers: up to 2. Inferred (route-level) guesses: only the single best one.
      const pick = [...hits.filter((e) => e.level !== 'route').slice(0, 2), ...hits.filter((e) => e.level === 'route').slice(0, 1)].slice(0, 2);
      res.context = formatSurface(surface(session, pick, event), WHY[event]);
      break;
    }
    case 'after_edit': {
      const file = p.file || '';
      session.edited = true;
      const cands = new Set(session.candidates || []);
      const hits = entries.filter((e) =>
        e.level !== 'off' && (
          ((e.level === 'nudge' || e.level === 'require') && matchFile(e, file)) ||
          (cands.has(e.id) && matchFile({ when: { files: e.hints.files } }, file))
        ));
      const surfaced = formatSurface(surface(session, hits.slice(0, 2), 'after_edit'), WHY.after_edit);
      // Run skill checks on the edited file; report each finding once per session.
      let found = null;
      if (index.checks?.length && file) {
        session.reported ||= {};
        const fresh = checkFile(index.checks, file).filter((f) => {
          const key = `${f.file}|${f.check}|${f.text}`;
          if (session.reported[key]) return false;
          session.reported[key] = session.turn;
          return true;
        });
        if (fresh.length) log({ type: 'check', session: session.id, turn: session.turn, file, ids: fresh.map((f) => f.check) });
        found = formatFindings(fresh);
      }
      res.context = [surfaced, found].filter(Boolean).join('\n\n') || null;
      break;
    }
    case 'stop': {
      if (p.stopHookActive || !session.edited) break; // never loop; only gate sessions that changed files
      const missing = entries.filter((e) => e.level === 'require' && e.require_before.includes('@stop') && session.used[e.id] === undefined);
      if (missing.length) {
        for (const e of missing) session.surfaced[e.id] = session.turn;
        log({ type: 'gated', session: session.id, turn: session.turn, id: missing.map((e) => e.id).join(','), command: '@stop' });
        res.blockStop = `[reflex gate] Before finishing, use: ${missing.map((e) => `\`${e.id}\``).join(', ')} (Skill tool). ` +
          missing.map((e) => e.message).filter(Boolean).join(' ');
      }
      break;
    }
  }
  return res;
}

export function resolveSkillId(index, name) {
  if (!name) return null;
  const n = String(name).replace(/^\//, '');
  if (index.entries.some((e) => e.id === n)) return n;
  const byName = index.entries.filter((e) => e.name === n || e.id.endsWith(':' + n));
  return byName.length ? byName[0].id : n;
}
