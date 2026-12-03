# NOTICE: motion

`SKILL.md` in this folder is adapted from the three skills below: condensed and merged; wording changed throughout. For each topic the most specific rule was kept; restatements, long examples and anything that needs a source's own scripts, demos or corpus were removed. Where the sources disagree, the choice is noted in an HTML comment in `SKILL.md`.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| build-awwwards-quality-sites | the owner's own skill | owner's own work; ships under this repository's license | art direction, honest assets, the hero, WebGL rules, the quality bar, validation before handoff |
| cinematic-gsap-lenis-motion-system | the owner's own skill | owner's own work; ships under this repository's license | motion tokens, Lenis setup, reveal, image, parallax, pin and pointer recipes, choreography, performance rules |
| gsap-god (`SKILL.md`; `references/react-usegsap.md`, `scrolltrigger-mastery.md`, `performance-and-a11y.md`) | the owner's own skill | owner's own work; ships under this repository's license | operating doctrine, the `useGSAP` pattern, ScrollTrigger lifecycle, frame budget, reduced-motion and accessibility gates |

Corrections made while merging: the Lenis setup now removes its ticker callback on cleanup, and split text keeps a visually hidden copy for assistive technology instead of an `aria-label` on a generic element.
