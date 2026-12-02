import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/compile.js';
import { route, globToRegExp } from '../src/route.js';
import { run } from '../src/adapters/claude-code.js';
import { report } from '../src/report.js';
import { parseFrontmatter } from '../src/scan.js';

process.env.REFLEX_HOME = '/tmp/reflex-test-' + process.pid; // log writes go here

const sk = (id, description, extra = {}) => ({ id, name: id.split(':').pop(), plugin: id.includes(':') ? id.split(':')[0] : null, description, file: '/nonexistent', bodyChars: 100, reflex: null, ...extra });
const SKILLS = [
  sk('gsap', 'Use when adding web animations with GSAP timelines and ScrollTrigger.'),
  sk('remotion-video', 'Create videos programmatically in React with Remotion.'),
  sk('debugging-and-error-recovery', 'Use when tests fail or a build breaks; systematic debugging.'),
  sk('django-patterns', 'Django models, views and ORM patterns for Python web apps.'),
  sk('verify', 'Verification before completion.'),
  sk('email-ops', 'Write and send transactional email.'),
];
const RULES = [{ skill: 'verify', level: 'require', require_before: ['^git commit', '@stop'], source: 'x' }];
const index = compile(SKILLS, RULES);
const fresh = (id = 's') => ({ id, turn: 0, surfaced: {}, used: {}, candidates: [] });
const ev = (s, hook, extra) => run(index, s, { session_id: s.id, hook_event_name: hook, ...extra });

test('frontmatter parses block scalars and nested reflex blocks', () => {
  const fm = parseFrontmatter('---\nname: x\ndescription: >\n  multi\n  line\nreflex:\n  level: nudge\n  when:\n    prompt: [a, b]\n---\nbody');
  assert.equal(fm.data.description.trim(), 'multi line');
  assert.deepEqual(fm.data.reflex.when.prompt, ['a', 'b']);
  assert.equal(fm.body, 'body');
});

test('router surfaces the matching skill and nothing for unrelated prompts', () => {
  assert.equal(route(index, 'add a gsap scroll animation', { minScore: 1 })[0].id, 'gsap');
  assert.equal(route(index, "what's 2+2").length, 0);
});

test('prompt surfaces once, then respects cooldown', () => {
  const s = fresh();
  const out = ev(s, 'UserPromptSubmit', { prompt: 'gsap scrolltrigger timeline animation' });
  assert.match(out.hookSpecificOutput.additionalContext, /`gsap`/);
  assert.equal(ev(s, 'UserPromptSubmit', { prompt: 'gsap scrolltrigger timeline animation' }), null);
});

test('require gate blocks commit until the skill is used', () => {
  const s = fresh();
  const deny = ev(s, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } });
  assert.equal(deny.hookSpecificOutput.permissionDecision, 'deny');
  ev(s, 'PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'verify' } });
  assert.equal(ev(s, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }), null);
});

test('stop gate fires only after edits and never loops', () => {
  const s = fresh();
  assert.equal(ev(s, 'Stop', { stop_hook_active: false }), null); // no edits yet
  ev(s, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/a/b.ts' } });
  assert.equal(ev(s, 'Stop', { stop_hook_active: false }).decision, 'block');
  assert.equal(ev(s, 'Stop', { stop_hook_active: true }), null);
});

test('failed command surfaces the debugging skill ranked by the last prompt', () => {
  const s = fresh();
  ev(s, 'UserPromptSubmit', { prompt: 'fix the failing django test' });
  const out = ev(s, 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'pytest' }, tool_response: { stdout: '1 failed', stderr: '' } });
  assert.match(out.hookSpecificOutput.additionalContext, /debugging-and-error-recovery/);
});

test('glob matching', () => {
  assert.ok(globToRegExp('**/remotion/**').test('/x/src/remotion/Promo.tsx'));
  assert.ok(globToRegExp('**/*.{tsx,jsx}').test('a/b/c.jsx'));
  assert.ok(!globToRegExp('**/*.py').test('a/b.pyc'));
});

test('report counts surfaced-then-used vs forgotten', () => {
  const r = report([
    { type: 'surfaced', session: 'a', turn: 1, ids: ['x', 'y'] },
    { type: 'used', session: 'a', turn: 2, id: 'x' },
    { type: 'used', session: 'a', turn: 9, id: 'z' },
  ]);
  const by = Object.fromEntries(r.rows.map((x) => [x.id, x]));
  assert.equal(by.x.usedAfterSurface, 1);
  assert.equal(by.y.forgotten, 1);
  assert.equal(by.z.usedOrganic, 1);
});
