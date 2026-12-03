---
name: craft
description: Production UI engineering with a high-end finish. Component architecture, state, design-system tokens, spacing, type and colour rules with numbers, WCAG 2.1 AA accessibility, responsive layouts and full state coverage (loading, empty, error), plus a review checklist.
---

# Craft

Keep the project's stack, components and design system; check the dependency file before importing anything and never migrate frameworks or styling libraries unasked.

## 1. Component architecture

- Colocate: `Thing.tsx`, `Thing.test.tsx`, `use-thing.ts`, `types.ts` in one folder.
- Composition over configuration: `<Card><CardHeader/><CardBody/></Card>`, not a dozen layout props.
- One job per component; split anything over about 200 lines.
- Separate data from presentation: a container fetches and branches loading → error → empty → content; the presentational part only renders props.
- No inline styles or arbitrary pixel values; everything reads tokens.

## 2. State

Choose the simplest that works:

- `useState`: one component's UI state. Lift it when 2–3 siblings share it.
- Context: theme, auth, locale (read-heavy, write-rare).
- URL params: filters, pagination, anything shareable.
- Server state (React Query, SWR): remote data with caching.
- Global store (Zustand, Redux): complex client state used app-wide only.

No prop drilling past 3 levels. Optimistic updates snapshot the old data and roll back on error. Counts and totals are computed from the rows in the current view and recomputed on every filter change. One save model per view: each control autosaves with a quiet "Saved" stamp, or one Save per panel; never both.

## 3. Design-system tokens

Use the project's tokens with semantic names (`--text`, `--surface`, `--border`), never raw hex in components; a theme switch remaps roles. If none exist, start here and change one hue to give the product its face:

```css
:root { --ground:#f9fafb; --surface:#fff; --border:#e8e8e8; --rule:#f2f2f2; --control:#d1d5db;
  --text:#111; --muted:#5f6368; --faint:#6b6b6b; /* lightest grey at 4.5:1 on white */
  --primary:#1d1f20; --accent:/* one hue, on data and at most one control */;
  --positive:#247b50; --negative:#c4242a; --ok-bg:#dcfae5; --ok-ink:#04250e;
  --bad-bg:#ffedea; --bad-ink:#831c1e;
  --radius-card:8px; --radius-control:6px; --gap:16px; --card-pad:20px; --control-h:32px; --row-h:48px; }
[data-theme=dark] { --ground:#000; --surface:#111; --border:#1a1a1a; --rule:#161616; --control:#444;
  --text:#fff; --muted:#b4b4b4; --faint:#949494; --primary:#fff; --positive:#3fc07a; --negative:#e5566f;
  --ok-bg:#172a1d; --ok-ink:#3fc07a; --bad-bg:#2c1a20; --bad-ink:#e5566f; }
.num { font-variant-numeric: tabular-nums; text-align: right; }
```

## 4. Spacing, type and colour

**Spacing.** A 4px scale and nothing off it (no 13px, no 2.3rem). App screens: card gap 16, padding 12–32 (20 typical), section gap 24–64. Marketing pages: 120–240px between sections on desktop, always more than any gap inside one. <!-- high-end-visual-design's py-24 floor is replaced by these measured ranges. --> Density moves row height, padding and type size together: sparse rows 56–92px, medium 44–56, dense 28–42 with a 13px body.

**Type.** App titles 18–32px (24 typical); no figure at 48px or more; KPI values 24–30; body and cells 13–16 (14); labels 12; nothing under 11. A scale like 12/14/16/24, at most three weights. Pages: body 16–20px, leading 1.45–1.6, 45–75ch; display tracking -0.02 to -0.05em, leading 0.85–1.05; at most five sizes and two families. One `h1` per page, no skipped heading levels, sentence case. Numbers: tabular, right-aligned, fixed decimals (money 2, percent 1–2), thousands separators, a sign on every change, a real zero printed, missing values as a grey dash.

**Colour.** One accent at about 3% of pixels, on data and at most one control; the primary button is near-black. Text in three tiers, each at 4.5:1. Status as a pale tint with dark text of its hue; the sign carries meaning, not red on every negative. At most four hues on a screen, one per chart. No violet or indigo by default, no cream-and-terracotta, no gradients (except a faint area fill under one line chart), no glow, no glass on resting surfaces.

**Surfaces.** A border or a shadow, never both. Shadows only on what floats (menu, popover, dialog). Radius chosen once: tight 4–8px or soft 16–24px; nested radii are concentric (inner = outer − padding). Icons from one outline set, 14–20px at 1.5px stroke, grey, never in a tinted tile; no emoji. No eyebrow labels above headings. <!-- high-end-visual-design's eyebrows and double-bezel shells lose to WholeStack's rules (no eyebrows; border or shadow, not both). Its concentric radii stay. --> Blur and grain only on fixed, `pointer-events: none` layers; `z-index` only for nav, modals, overlays and tooltips.

**Motion.** `transform` and `opacity` only; a custom curve such as `cubic-bezier(0.32,0.72,0,1)`, never `linear` for state changes; entrances once, stagger 60–90ms, rise 16–32px, never hiding content if the script fails. Use IntersectionObserver, never a scroll listener. Reduced motion keeps content and drops travel.

## 5. Accessibility (WCAG 2.1 AA)

- Native elements first: `<button>`, `<a href>`, `<label for>`. A clickable `div` needs `role="button"`, `tabindex="0"`, Enter on keydown and Space on keyup; prefer a button.
- Every control has an accessible name: `aria-label` on icon-only buttons. Labels sit above fields (8–10px gap); never a placeholder as the label.
- Visible `:focus-visible` at 3:1, never hidden under sticky layers. DOM and focus order match the visual order.
- Dialogs: native `<dialog>` with `showModal()` (focus trap, Esc, inert page). Focus the first control on open and return focus to the trigger on close.
- Contrast: text 4.5:1 (placeholders too), large text, controls and focus indicators 3:1. Colour is never the only signal.
- Status messages use `role="status"`; loading regions `aria-busy`. Disabled controls stay legible and say why.
- Content reflows at 320px and survives 200% zoom. Touch targets at least 44px.

## 6. Responsive and state coverage

- Mobile first. Full-height sections use `min-height: 100dvh`. Below 768px asymmetric layouts become one column with 16px padding; drop rotations and overlaps (they collide with touch).
- Phone: the sidebar becomes a 48px top bar with a full-screen sheet, or a bottom bar of 4–5 destinations. Tables become two-line rows below about 640px (identity and key number on line 1, other fields 13px grey on line 2, none dropped) or scroll inside their own frame with the first column fixed. KPIs become a 2-column grid; filters one chip row or a sheet. The page never scrolls sideways.
- **Loading:** the final layout with each value as a flat grey bar at its real size, labels shown at once, no spinner for content, no layout shift when data lands. A refresh keeps old values and updates a freshness stamp.
- **Empty:** keep the frame and header; one sentence naming the next step and its action. First run puts the first action where the data will appear.
- **Error:** inside the failing block, never full-screen: what failed, when data was last good, and Retry.
- Also success, disabled, permission and stale states. Destructive actions go last, state the consequence and confirm by naming the object.
- Test with real-length content, never lorem ipsum: truncate to one line with an ellipsis, never break inside a word.

## 7. Review checklist

- [ ] No console errors; production build passes.
- [ ] Tab reaches every control with visible focus; dialogs trap and return focus.
- [ ] A screen reader conveys headings, landmarks and names; axe reports nothing.
- [ ] 320, 390, 768, 1024 and 1440px: no overflow, clipping or sideways scroll.
- [ ] Loading, empty, error, success, disabled and permission states exist.
- [ ] Only tokens; spacing on the scale; no inline styles.
- [ ] Numbers tabular and right-aligned; totals add up from the rows.
- [ ] Components under 200 lines; no prop drilling past 3 levels.
- [ ] Report only checks you actually ran.
