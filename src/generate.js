// Turn a skill's prose rules into validated code checks, using a model once at
// compile time (never inside hooks). Only checks that fire on their bad example
// and stay silent on their good example are kept.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { parseFrontmatter } from './scan.js';
import { normalizeCheck, validateCheck } from './checks.js';

const FORMAT = `Output ONLY one fenced \`\`\`yaml block with this shape:

skill: <skill id>
checks:
  - id: <kebab-case rule id>
    language: <tsx | typescript | javascript | python | go | rust | ...>
    severity: <info | warn | error>
    message: <one sentence: what is wrong and what to do instead>
    rule: <ast-grep rule object>
    examples:
      bad: |
        <small code snippet that MUST match>
      good: |
        <the corrected snippet that must NOT match>

ast-grep rule object notes:
- "pattern" must be ONE syntax node (an expression or one statement), e.g. "useEffect($$$)" or "import $X from 'lodash'".
  Never put two statements in one pattern.
- Use "kind" (tree-sitter node kinds such as call_expression, lexical_declaration, await_expression,
  import_statement, jsx_element) with relational keys "has", "inside", "precedes", "follows",
  and "stopBy: end" to search descendants. Combine with "all", "any", "not".
- Metavariables: $X matches one node, $$$ matches many.
- Prefer precise rules with few false positives over broad ones.`;

function prompt(skillId, body) {
  return `You convert an agent skill's written rules into automated code checks (ast-grep rules).

Pick only rules that can be detected mechanically from the code's syntax. Skip judgment calls.
Use the skill's own INCORRECT / CORRECT examples as examples.bad / examples.good when it has them.
Aim for 5 to 12 high-precision checks.

${FORMAT}

Skill id: ${skillId}
Skill text:
<<<SKILL
${body.slice(0, 40000)}
SKILL>>>`;
}

function repairPrompt(skillId, failures) {
  return `These ast-grep checks for skill ${skillId} failed validation (each must match its bad example and not its good example).
Fix the rule (or the examples if they are wrong) for each. Drop a check entirely if it cannot be made precise.

${FORMAT}

Failed checks with reasons:
${YAML.stringify(failures)}`;
}

function callModel(text, { model } = {}) {
  const args = ['-p', '--output-format', 'text'];
  if (model) args.push('--model', model);
  const r = spawnSync('claude', args, { input: text, encoding: 'utf8', timeout: 300_000, maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`claude -p failed: ${(r.stderr || r.error || '').toString().slice(0, 400)}`);
  return r.stdout;
}

export function extractYaml(out) {
  const m = /```ya?ml\s*\n([\s\S]*?)```/.exec(out);
  return YAML.parse(m ? m[1] : out);
}

/**
 * @returns {{ kept: object[], dropped: {id, reason}[] }}
 * `model` is injectable for tests: (promptText) => string
 */
export function generateChecks(skill, { call = callModel, rounds = 2, model } = {}) {
  const text = fs.readFileSync(skill.file, 'utf8');
  const body = parseFrontmatter(text)?.body ?? text;
  let doc = extractYaml(call(prompt(skill.id, body), { model }));
  const kept = [];
  let dropped = [];
  for (let round = 0; round <= rounds; round++) {
    const failures = [];
    for (const raw of [].concat(doc?.checks || [])) {
      const c = normalizeCheck(raw, skill.id, 'generated');
      const v = validateCheck(c);
      if (v.ok) kept.push(raw);
      else failures.push({ ...raw, _failure: v.reason });
    }
    dropped = failures.map((f) => ({ id: f.id, reason: f._failure }));
    if (!failures.length || round === rounds) break;
    doc = extractYaml(call(repairPrompt(skill.id, failures), { model }));
  }
  // De-duplicate ids (repairs can resend ones already kept).
  const seen = new Set();
  return { kept: kept.filter((c) => !seen.has(c.id) && seen.add(c.id)), dropped };
}

export function writeCheckFile(file, skillId, checks, meta = {}) {
  const doc = { skill: skillId, generated: { by: 'reflex checks generate', at: new Date().toISOString(), ...meta }, checks };
  fs.writeFileSync(file, YAML.stringify(doc, { lineWidth: 0 }));
}
