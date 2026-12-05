import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';

// Each super skill: [source, license] pairs its NOTICE.md must state on one line, and the upstream license texts it ships.
const SUPER = {
  'reconcile-records': {
    sources: [['reconciliation', 'Apache-2.0'], ['validate-data', 'Apache-2.0']],
    licenses: ['knowledge-work-Apache-2.0.txt'],
  },
  'reproduce-result': {
    sources: [['statistical-analysis', 'Apache-2.0'], ['verification-before-completion', 'MIT']],
    licenses: ['knowledge-work-Apache-2.0.txt', 'superpowers-MIT.txt'],
  },
  taste: {
    sources: [['no-ai-design-slop', 'owner'], ['impeccable', 'Apache-2.0'], ['design-taste-frontend', 'MIT']],
    licenses: ['taste-skill-MIT.txt', 'impeccable-Apache-2.0.txt'],
  },
  motion: {
    sources: [['build-awwwards-quality-sites', 'owner'], ['cinematic-gsap-lenis-motion-system', 'owner'], ['gsap-god', 'owner']],
    licenses: [],
  },
  craft: {
    sources: [['high-end-visual-design', 'MIT'], ['design-taste-frontend', 'owner'], ['frontend-ui-engineering', 'MIT']],
    licenses: ['taste-skill-MIT.txt', 'agent-skills-MIT.txt'],
  },
  a11y: {
    sources: [['a11y-debugging', 'owner'], ['wcag-2.2-aa-checklist', 'owner']],
    licenses: [],
  },
  copy: {
    sources: [['humanizer', 'owner'], ['product-ui-copy', 'owner']],
    licenses: [],
  },
  'root-cause': {
    sources: [['systematic-debugging', 'owner'], ['root-cause-tracing', 'owner']],
    licenses: [],
  },
  'security-audit': {
    sources: [['trust-boundary-audit', 'owner'], ['launch-security-checklist', 'owner']],
    licenses: [],
  },
  'safe-migrations': {
    sources: [['expand-contract-migrations', 'owner'], ['zero-downtime-ddl', 'owner']],
    licenses: [],
  },
  'test-design': {
    sources: [['anti-mock-testing', 'owner'], ['boundary-test-design', 'owner']],
    licenses: [],
  },
  perf: {
    sources: [['web-vitals-profiling', 'owner'], ['query-bundle-optimization', 'owner']],
    licenses: [],
  },
};
const skillDir = (name) => path.join(PKG_ROOT, 'skills', name);

for (const [name, { sources, licenses }] of Object.entries(SUPER)) {
  test(`${name}: SKILL.md is a self-contained Exo skill (<= 8192 bytes, UTF-8, frontmatter)`, () => {
    const file = path.join(skillDir(name), 'SKILL.md');
    assert.ok(fs.lstatSync(file).isFile(), `${file} must be a regular file, not a symlink`);
    assert.ok(fs.statSync(file).size <= 8192, `${name}/SKILL.md is ${fs.statSync(file).size} bytes`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
    const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(m, 'frontmatter');
    const fm = YAML.parse(m[1]);
    assert.equal(fm.name, name);
    assert.equal(typeof fm.description, 'string');
    assert.ok(fm.description.trim().length > 0 && fm.description.length <= 300, `description is ${fm.description.length} chars`);
  });

  test(`${name}: NOTICE.md names every source with its license and states the changes`, () => {
    const notice = fs.readFileSync(path.join(skillDir(name), 'NOTICE.md'), 'utf8');
    const lines = notice.split('\n');
    for (const [source, license] of sources) {
      assert.ok(lines.some((l) => l.includes(source) && l.includes(license)), `no line names ${source} with ${license}`);
    }
    assert.match(notice, /condensed and merged/i);
    assert.match(notice, /wording changed/i);
  });

  if (licenses.length) test(`${name}: ships the upstream license texts`, () => {
    for (const f of licenses) {
      const text = fs.readFileSync(path.join(skillDir(name), 'licenses', f), 'utf8');
      assert.match(text, f.includes('Apache') ? /Apache License\s+Version 2\.0/ : /MIT License/, f);
    }
  });
}

test('catalog lists every super skill as agent tools installed from ExoSkill', () => {
  const c = loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]);
  for (const id of Object.keys(SUPER)) {
    const e = c.find((x) => x.id === id);
    assert.ok(e, `catalog entry ${id}`);
    assert.equal(e.kind, 'agent');
    assert.equal(e.source, 'https://github.com/Ship-gate/exoskill');
    assert.ok(e.doc.install.any.includes(`npx -y skills add https://github.com/Ship-gate/exoskill --skill ${id}`), id);
    assert.ok(e.doc.detect.claude.some((d) => d.skill === id) && e.doc.detect.codex.some((d) => d.skill === id), `${id} detect`);
  }
});
