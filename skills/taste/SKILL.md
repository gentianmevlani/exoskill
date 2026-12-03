---
name: taste
description: Anti-slop art direction for any UI. Commit to one idea drawn from the product, refuse generic AI design defaults, apply type, colour and spacing rules with numbers, run quality gates and a removal test. Use when designing, restyling or reviewing a page, app screen or component.
---

<!-- Adapted from the sources in NOTICE.md. -->

# Taste

Slop is not a colour, font, gradient or card. It is a choice made by reflex instead of for this product. Judge the rendered result, never whether a model made it.

## 1. Core judgment: one coherent idea

1. Read what exists first: tokens, `DESIGN.md`, components, screenshots, real copy and assets. Never plan around pictures you do not have. References give principles (hierarchy, pacing, contrast), never identity, layout, assets or copy.
2. Name the audience, the primary task, the one primary action and the mode of the surface (not of the company): **Persuade** (landing, pricing: design is the product), **Operate** (app, dashboard: scanability and convention outrank expression), **Read** (docs: comprehension first), **Experience** (portfolio: the work leads, the interface recedes).
3. Write one visual thesis that type, colour, imagery, material and motion all serve. One authored moment beats five unrelated effects; each viewport has one focal point.
4. **The brief wins**: honour pinned fonts, palettes and materials even when they trip a rule below. **Refinement preserves** identity, behaviour, copy and everything out of scope. **Redesign replaces** the look but keeps product truth and function; never polish the look being replaced.
5. No system yet? Define one first: type roles, a spacing scale, palette roles, one radius family, one icon set, motion tokens.

## 2. Banned AI defaults

Refuse these when the axis is free; only the brief's own words earn one back. Fix a cluster's root cause once.

- **Generic AI SaaS:** an eyebrow or pill badge above a heading (banned outright); a sentence-long headline filling the first screen; purple-to-blue or violet gradients; floating radial lights; glass cards; icon tiles; an ornamental bento grid.
- **Card apocalypse:** every block boxed; nested cards (always wrong); rows of identical icon + heading + text cards as page structure (use a zig-zag, an asymmetric grid or a list); a coloured side border over 1px on cards or alerts; a border and a broad shadow on one edge; drifting radii.
- **Surfaces:** gradient text (emphasis comes from weight or size); glows and neon shadows; blur and glass as decoration; hard offset shadows (`4px 4px 0`) outside a truly neobrutalist world; decorative grids or noise over content.
- **Fake sophistication:** monospace as a "technical" costume (code, data and measurement only); 01/02/03 section numbers unless order is information; tiny tracked uppercase labels; sparklines, grey-bar dashboards and empty device mockups standing in for content.
- **Template structure:** a centred headline over a dark image; the big-number hero metric; hero, logos, three features, testimonials, pricing, FAQ, CTA whatever the journey. Choose sections from the product's story; delete any section without a claim.
- **Motion theater:** one entrance on every section; content hidden at rest that stays invisible if JS fails; perpetual pulses, fake typing cursors and marquees competing with reading; bounce or elastic on state changes; meaningless scale-on-hover; custom cursors. <!-- design-taste-frontend's perpetual loops dropped: the other sources call them slop. -->
- **Fake content:** invented customers, logos, metrics, ratings or quotes; "John Doe", "Acme"; 99.99%; "Elevate", "Seamless", "Unleash". Use specific sample data; list it for the owner to confirm.
- **Assets:** emoji or glyphs as icons; mixed icon families or strokes; abstract SVG scenery as product imagery; stock photos as product evidence; initial avatars implying real users.
- **Choices by category:** Inter, Roboto, Arial or the platform sans as the display voice of a free choice; light or dark picked by category instead of by the use scene (who, where, under what light). <!-- design-taste-frontend's Inter ban limited to free choices: the others forbid overriding a system. -->

## 3. Type, colour and spacing

**Type**
- Body at least 16px, measure 45–75ch, leading about 1.5–1.65; wider lines need more leading.
- Display at most 6rem, tracking -0.02 to -0.04em, leading about 1.0, balanced breaks.
- Clear size and weight steps between roles. One family is often right; a second only for a role it alone performs. No serif on software UI.
- Light text on dark: a little more leading and tracking, one weight step up.
- Tabular figures wherever numbers align or update. No long all-caps, no justified text, no long centred paragraphs.

**Colour**
- One accent, saturation under 80%, on the action and at most one other thing. One grey temperature.
- Contrast: body and placeholder 4.5:1, large text 3:1, controls, icons and focus rings 3:1, measured in every state and theme.
- On a coloured surface tint secondary text from that hue, never washed-out grey. Colour is never the only signal.
- New palettes in OKLCH, less chroma near white and black. Dark mode is its own tonal system, not an inversion.
- Shadows have an offset and a soft blur, tinted to the ground, only where elevation is real.

**Spacing**
- A documented scale on a 4px base; no one-off values.
- Tight within a group, generous between groups, more space above a heading than below. Vary section rhythm with content.
- Theme what the browser draws: selection, caret, scrollbars, focus rings, underline offset.

## 4. Layout and hierarchy

- Squint test: blurred, the primary element, the secondary element and the groups still read in order.
- Left-aligned by default; split or asymmetric heroes. Asymmetry lives inside the grid; outer margins stay equal.
- CSS Grid, not flexbox percentage math. Full-height sections use `min-height: 100dvh`.
- Below 768px each layout becomes its own single column with 16px side padding and no horizontal scroll; re-prioritise, do not just stack.
- Group with space, dividers or a tone step; a card only when elevation means something; a modal only when the task needs interruption. Neighbouring sections never share a layout.

## 5. Quality gates

Before keeping any section, component, effect or state, check:

- **System and hierarchy:** the established language at every viewport; the main content and the one primary action are obvious without labels.
- **Material and truth:** every gradient, border, shadow and accent has a role; imagery, copy, metrics and logos are specific and honest.
- **States:** hover, focus, active, loading (skeletons at real size), empty (how to fill it), error (inline, with the fix), disabled (says why), success.
- **Motion:** explains state, cause or space; transform and opacity; exponential ease-out from a visible default; reduced motion gets the static final state.
- **Copy:** controls name their action; errors name the problem and the recovery.

## 6. Removal test

For every suspect element:

1. Name it exactly: eyebrow, radial light, nested card, icon tile, marquee, fake proof, clipped popover.
2. State the job it does.
3. Remove it in your head. If meaning, state, action, hierarchy and character survive and clarity improves, delete it.
4. If deletion loses something real, make the smallest correction inside the existing system.
5. Add a replacement only when the interface needs one; never compensate with a new effect.

Never call a technique slop in isolation, trade a distinctive choice for a neutral template, or widen a narrow edit into an audit.

## 7. Verification

Bounded passes: build fully, inspect desktop and phone together (e.g. 1440 and 390), fix everything in one batch, confirm with at most one more round, stop. At every breakpoint and state: no clipped or overflowing text, no horizontal scroll, contrast held, controls labelled and keyboard-reachable. The result is more specific to this product, not just more fashionable.

Report the material removals and why each helped. Never give an AI-authorship guess or a numeric taste score.
