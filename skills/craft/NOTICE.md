# NOTICE: craft

`SKILL.md` in this folder is adapted from the three skills below: condensed and merged; wording changed throughout. For each topic the most specific rule was kept; restatements, examples, marketing and anything that needs a source's own scripts or browser tooling were removed. Where the sources disagree, the choice is noted in an HTML comment in `SKILL.md`.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| high-end-visual-design | Leonxlnx/taste-skill, Copyright (c) 2026 Leonxlnx | MIT, see `licenses/taste-skill-MIT.txt` | concentric radii, mobile collapse, blur, grain and z-index limits, the custom easing curve, IntersectionObserver over scroll listeners |
| design-taste-frontend, "tasteskill v2" (`SKILL.md`; `references/app-screens.md`), from the WholeStack plugin 0.1.6 | the owner's product | owner's own work; ships under this repository's license | default tokens, spacing, type and colour numbers, surfaces, phone layouts, loading, empty and error states, house rules |
| frontend-ui-engineering | addyosmani/agent-skills 0.6.12, Copyright (c) 2025 Addy Osmani | MIT, see `licenses/agent-skills-MIT.txt` | component architecture, the state ladder, token discipline, WCAG 2.1 AA rules, breakpoints, the review checklist |

Corrections made while merging: dialogs use `showModal()` so focus is actually trapped (the source example set the `open` attribute, which does not trap focus).
