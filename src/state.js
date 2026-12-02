// Paths, per-session state, and the event log.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function reflexHome() {
  return process.env.REFLEX_HOME || path.join(os.homedir(), '.reflex');
}
export const indexPath = () => path.join(reflexHome(), 'index.json');
export const logPath = () => path.join(reflexHome(), 'log.jsonl');
const sessionPath = (id) => path.join(reflexHome(), 'sessions', `${String(id).replace(/[^\w.-]/g, '_')}.json`);

export function loadIndex() {
  try { return JSON.parse(fs.readFileSync(indexPath(), 'utf8')); } catch { return null; }
}
export function saveIndex(index) {
  fs.mkdirSync(reflexHome(), { recursive: true });
  fs.writeFileSync(indexPath(), JSON.stringify(index));
}

export function loadSession(id) {
  try { return JSON.parse(fs.readFileSync(sessionPath(id), 'utf8')); }
  catch { return { id, turn: 0, surfaced: {}, used: {}, candidates: [] }; }
}
export function saveSession(s) {
  const p = sessionPath(s.id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(s));
}

export function log(event) {
  try {
    fs.mkdirSync(reflexHome(), { recursive: true });
    fs.appendFileSync(logPath(), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
  } catch { /* logging must never break the agent */ }
}

export function readLog() {
  try {
    return fs.readFileSync(logPath(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}
