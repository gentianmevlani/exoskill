---
name: a11y
description: WCAG 2.2 AA accessibility review and implementation for web UIs. Semantic HTML before ARIA, landmarks and headings, keyboard and focus management, contrast and target-size numbers, form errors, live regions, reduced motion and a verification checklist.
---

# Accessibility (WCAG 2.2 AA)

Accessibility is structure and behaviour, never a bolt-on attribute pass. Use native HTML elements first; add ARIA only when HTML has no element for the pattern.

## 1. Semantics, landmarks and headings

- Interactive things use interactive elements: `<button type="button">` for actions, `<a href="...">` for navigation, `<input>` / `<select>` / `<textarea>` for values. Never put `onClick` on a `div`, `span` or `svg`.
- Every screen has landmarks (`<header>`, `<nav>`, `<main>`, `<aside>`, `<footer>`); when two `<nav>` or `<section>` landmarks appear, give each a distinct `aria-label` or `aria-labelledby`.
- Provide a visible-on-focus "Skip to main content" link as the first tabbable element on multi-section pages, targeting `<main id="main">`.
- Exactly one `<h1>` naming the current page or view; headings step by one level (`h1` → `h2` → `h3`) for document structure, never for font size.
- Tables are for tabular data only, with `<caption>` (or `aria-labelledby`) and `<th scope="col|row">`.

## 2. Keyboard and focus

- Every action reachable with a pointer is reachable with `Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape` and arrow keys alone. No keyboard traps.
- DOM order matches visual reading order; never use `tabindex` greater than `0`, and avoid CSS `order` or reverse flex directions that scramble tab sequence.
- Focus ring: always visible on `:focus-visible`, at least `2px` solid with an offset, and at least **3:1** contrast against adjacent surfaces. Never `outline: none` without a `:focus-visible` replacement, and never obscure the focused element under sticky headers or footers (WCAG 2.4.11; set `scroll-margin-top` / `scroll-padding-top`).
- **Dialogs and drawers:** `<dialog>` or `role="dialog" aria-modal="true"` with `aria-labelledby`, initial focus inside the dialog, Tab cycled within while open, `Escape` closes unless destructive/unsaved, and focus restored to the trigger on close.
- **Composite widgets** (tabs, menus, listboxes, toolbars, radio groups): one tab stop via roving `tabindex="0"` / `"-1"`, arrow keys move inside, `Home`/`End` jump to ends.
- **Pointer parity (WCAG 2.5.7):** any drag, slider or swipe interaction has a single-pointer click or button alternative (move up/down buttons, numeric input, stepper).

## 3. Contrast, colour and target size

- **Text contrast:** normal text (< 18pt, or < 14pt bold) at least **4.5:1** against its actual background — including placeholders, muted timestamps and text over images or translucent surfaces. Large text (≥ 24px regular or ≥ 18.66px bold) at least **3:1**.
- **Non-text contrast:** input borders, checkboxes, switches, active tab indicators, chart series and icons that carry meaning at least **3:1** against adjacent colours in both light and dark themes.
- **Never colour alone:** pair status, validation errors, required fields, selected states and chart series with text, an icon, a sign (`+` / `−`), a pattern or a border weight change.
- **Target size (WCAG 2.5.8 / touch):** pointer targets are at least **24×24 CSS px** (or have 24px spacing clearance), and **44×44 CSS px** on primary touch controls and mobile bars. Inline links inside prose are exempt.
- **Reflow and zoom:** layouts work cleanly at `320px` width and `200%` text zoom with no clipped text, overlapping controls or two-axis scrolling (except data tables, code blocks and maps).

## 4. Forms, errors and authentication

- Every control has a programmatic `<label for="...">` (placeholder text is never a label). Group related radios and checkboxes in `<fieldset><legend>`.
- Set `type`, `inputMode` and `autocomplete` accurately (`email`, `current-password`, `new-password`, `one-time-code`, `tel`, `postal-code`).
- Never block paste into password, code or email fields, and never require a cognitive puzzle when a link, passkey or password manager works (WCAG 3.3.8).
- Validation: mark invalid fields with `aria-invalid="true"` and connect inline error text via `aria-describedby`. On submit failure, summarize or focus the first invalid field and state how to fix it in plain words.
- Disabled primary buttons hide why the form cannot submit; prefer keeping submit enabled and validating clearly, or explain the missing prerequisite right beside the button.

## 5. Names, media, motion and live updates

- Icon-only buttons and links always carry a concise action name (`aria-label="Close settings"`, never `"icon"` or `"button"`). Decorative icons and SVGs get `aria-hidden="true"`.
- Informative `<img>` elements describe what the image shows in context; purely decorative images use `alt=""`; complex charts pair with a summary sentence or data table.
- Async changes (toast, filter result count, copy confirmation, background save) announce through a persistent `aria-live="polite"` container (`role="status"`), and urgent blocking errors use `role="alert"`. Keep live announcements short and never fire them on every keystroke.
- Honour `prefers-reduced-motion: reduce`: remove parallax, smooth-scroll hijacking, autoplay motion and large travel, rendering final states directly. Provide pause/mute controls on any auto-playing video or carousel.

## 6. Audit and verification pass

1. Inspect headings, landmarks, button/link names and form labels in the rendered accessibility tree.
2. Walk the entire flow by keyboard only (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, arrows): verify focus visibility, order, modal trapping, focus return and sticky-bar clearance.
3. Check computed contrast for body, muted/placeholder text, badges, borders and focus rings in every supported theme.
4. Test at `320px` viewport width, `200%` font scale and `prefers-reduced-motion: reduce`.
5. Report each defect with `file:line`, the WCAG criterion or concrete failure mode, and the exact HTML/CSS fix applied.
