// Compile skills (+ author reflex blocks + rule files) into one index the hooks read.
import { tokenize } from './text.js';

const LEVELS = ['off', 'route', 'nudge', 'require', 'always'];

// Technology words → file globs. Only used when the word is in the skill's *name*,
// or appears in the description together with a "use when"-style phrase, to avoid
// every skill that mentions React claiming every .tsx edit.
const FILE_HINTS = {
  react: ['**/*.tsx', '**/*.jsx'],
  nextj: ['**/app/**/page.tsx', '**/next.config.*'],
  vue: ['**/*.vue'],
  svelte: ['**/*.svelte'],
  python: ['**/*.py'],
  django: ['**/models.py', '**/views.py', '**/settings.py'],
  fastapi: ['**/*.py'],
  rust: ['**/*.rs', '**/Cargo.toml'],
  golang: ['**/*.go'],
  go: ['**/*.go'],
  swift: ['**/*.swift'],
  swiftui: ['**/*.swift'],
  kotlin: ['**/*.kt', '**/*.kts'],
  java: ['**/*.java'],
  php: ['**/*.php'],
  laravel: ['**/*.php'],
  solidity: ['**/*.sol'],
  sql: ['**/*.sql'],
  postgre: ['**/*.sql', '**/migrations/**'],
  postgr: ['**/*.sql', '**/migrations/**'],
  docker: ['**/Dockerfile', '**/docker-compose*.yml', '**/compose*.yaml'],
  terraform: ['**/*.tf'],
  kubernete: ['**/k8s/**', '**/*.yaml'],
  tailwind: ['**/tailwind.config.*'],
  tailwindcss: ['**/tailwind.config.*'],
  remotion: ['**/remotion/**'],
  threej: ['**/*.glsl'],
  shader: ['**/*.glsl', '**/*.frag', '**/*.vert'],
  dart: ['**/*.dart'],
  flutter: ['**/*.dart'],
};

const COMMAND_HINTS = [
  [/\b(commit|commits)\b/, '^git commit'],
  [/\b(push|ship|shipping|release)\b/, '^git push'],
  [/\b(pull request|pr)\b/, '^gh pr'],
  [/\bdeploy/, '(vercel|railway|netlify|fly)\\s+(deploy|up)|\\bdeploy\\b'],
  [/\b(test|tests|testing|tdd)\b/, '\\b(npm|pnpm|yarn|bun)\\s+(run\\s+)?test|\\b(pytest|vitest|jest|go test|cargo test)\\b'],
  [/\bdocker/, '^docker '],
  [/\bmigration/, '\\bmigrat'],
];

const EVENT_HINTS = [
  [/\b(debug|debugging|bug|bugs|error|errors|failure|failing|failed|crash)/, 'command_failed'],
];

function normalizeLevel(l, fallback) {
  return LEVELS.includes(l) ? l : fallback;
}

function inferTriggers(skill) {
  const nameTokens = tokenize(skill.name.replace(/[:_]/g, ' '));
  const desc = skill.description.toLowerCase();
  const files = new Set();
  for (const t of nameTokens) for (const g of FILE_HINTS[t] || []) files.add(g);
  const commands = new Set();
  const nameText = skill.name.toLowerCase().replace(/[-_:]/g, ' ');
  for (const [re, cmd] of COMMAND_HINTS) if (re.test(nameText)) commands.add(cmd);
  const events = new Set();
  for (const [re, ev] of EVENT_HINTS) if (re.test(nameText) || re.test(desc.slice(0, 120))) events.add(ev);
  return { files: [...files], commands: [...commands], events: [...events] };
}

/** Build the routing document for one skill: name weighted ×3, description ×1, author prompt keywords ×2. */
function docTokens(skill, when) {
  const name = tokenize(skill.name.replace(/[:_]/g, ' '));
  const plugin = skill.plugin ? tokenize(skill.plugin) : [];
  const desc = tokenize(skill.description);
  const kw = tokenize((when?.prompt || []).join(' '));
  return [...name, ...name, ...name, ...plugin, ...desc, ...kw, ...kw];
}

export function compile(skills, rules = [], { overrides = {} } = {}) {
  const entries = [];
  const byId = new Map();
  for (const s of skills) {
    const author = s.reflex || {};
    const inferred = inferTriggers(s);
    const when = author.when || {};
    const entry = {
      id: s.id,
      name: s.name,
      plugin: s.plugin,
      description: s.description,
      file: s.file,
      bodyChars: s.bodyChars,
      level: normalizeLevel(author.level, 'route'),
      source: s.reflex ? 'author' : 'inferred',
      when: {
        prompt: [].concat(when.prompt || []),
        // Inferred file/command/event triggers only boost routing; they never
        // promote a skill above `route` on their own.
        files: [].concat(when.files || []),
        commands: [].concat(when.commands || []),
        events: [].concat(when.events || []),
      },
      hints: inferred,
      require_before: [].concat(author.require_before || []),
      inject: author.inject === 'full' ? 'full' : 'summary',
      cooldown: Number.isFinite(author.cooldown) ? author.cooldown : 8,
      message: author.message || null,
      tokens: null,
    };
    entry.tokens = docTokens(s, entry.when);
    entries.push(entry);
    byId.set(entry.id, entry);
  }

  // Standalone rules and user overrides patch entries by skill id.
  for (const r of [...rules, ...Object.entries(overrides).map(([skill, o]) => ({ skill, ...o }))]) {
    const e = byId.get(r.skill);
    if (!e) continue;
    if (r.level) e.level = normalizeLevel(r.level, e.level);
    if (r.when) for (const k of ['prompt', 'files', 'commands', 'events']) if (r.when[k]) e.when[k] = [...e.when[k], ...[].concat(r.when[k])];
    if (r.require_before) e.require_before = [...e.require_before, ...[].concat(r.require_before)];
    if (r.message) e.message = r.message;
    if (r.inject) e.inject = r.inject === 'full' ? 'full' : 'summary';
    if (Number.isFinite(r.cooldown)) e.cooldown = r.cooldown;
    e.source = r.source ? 'rule' : 'override';
  }

  // BM25 corpus stats.
  const df = {};
  let totalLen = 0;
  for (const e of entries) {
    totalLen += e.tokens.length;
    for (const t of new Set(e.tokens)) df[t] = (df[t] || 0) + 1;
  }
  return {
    version: 1,
    compiledAt: new Date().toISOString(),
    count: entries.length,
    avgLen: entries.length ? totalLen / entries.length : 0,
    df,
    entries,
  };
}
