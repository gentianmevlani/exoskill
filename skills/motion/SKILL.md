---
name: motion
description: Award-level motion for marketing, editorial and portfolio sites. Art direction and hero, motion tokens, GSAP + ScrollTrigger + Lenis setup with React cleanup, reveal, parallax and pin recipes, reduced motion, a 60fps budget and a pre-handoff check.
---

# Motion

Motion tells the page's story; it is never there to prove the page is interactive. Smooth, slightly delayed, intentional. Subtlety over intensity.

## 1. Art direction and hero

- Before code, write the direction: visual thesis, hero focal asset, type hierarchy, colour system, section sequence, motion narrative, the one smooth-scroll engine, the WebGL decision, and where every asset comes from.
- Take principles from references (pacing, contrast, image treatment), never their assets, code, identity or copy.
- Honest assets: original or licensed imagery, provenance kept in the source. No model-drawn SVG/CSS illustration (use licensed or generated raster cut-outs). Photos for avatars; never initials or generated people shown as real customers. Real logos only in truthful contexts; no logo wall without real proof. Set aspect ratios, crops, alt text, lazy loading and missing-media fallbacks.
- The first viewport is the strongest authored moment: a clear message and CTA with original imagery, video, pointer response or a justified WebGL scene. Intro order: media, headline lines, supporting copy, CTA. Navigation, message and CTA are readable and usable before the intro ends.
- A complete static first frame exists without JS, video, WebGL or motion. Pointer effects are additive and survive touch, keyboard, window blur and tab hiding.
- WebGL only when depth, texture transition or pointer response serves the idea; one job per canvas, below the content. Cap DPR at 2, pause offscreen and when hidden, throttle pointer input, allocate nothing per frame, handle context loss, dispose everything, and show a static poster under reduced motion or WebGL failure.
- Never call the result award-winning.

## 2. Motion tokens

- Eases: `power3.out` for UI and pointer, `power4.out` or `expo.out` for reveals, `none` for anything welded to scroll. Never bounce, elastic or spring; no abrupt cuts, no large scale jumps.
- Durations: reveals 0.75–1.1s, hover 0.35–0.6s, pointer and cursor follow 0.25–0.45s.
- Stagger: words 0.035–0.07s, lines 0.08–0.14s, cards 0.06–0.1s.
- Scroll: reveals start at `top 82%` and play `once`; scrub 0.8–1.4; pins use `anticipatePin: 1`.
- Hover: scale at most 1.03, tilt under 4deg, directional travel under 16px, image zoom 1 → 1.06 over 0.7s, arrow nudge x 0 → 6px.

## 3. GSAP, ScrollTrigger and Lenis

One scroll clock: GSAP's ticker drives Lenis. Exactly one smooth-scroll engine is installed and started; a page already on ScrollSmoother keeps it. <!-- build-awwwards also allows Locomotive; Lenis wins because the other two sources build on it. -->

```js
// npm i gsap lenis @gsap/react
import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
gsap.registerPlugin(ScrollTrigger);
gsap.defaults({ ease: 'power3.out', duration: 0.85 });

export function startSmoothScroll() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  const lenis = new Lenis({ lerp: 0.08, wheelMultiplier: 0.9, anchors: true });
  const tick = (t) => lenis.raf(t * 1000);
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add(tick);
  gsap.ticker.lagSmoothing(0);
  return () => { gsap.ticker.remove(tick); lenis.destroy(); };
}
```

React and Next: every tween lives in `useGSAP` (it reverts tweens, triggers and pins on unmount); `'use client'`; register plugins once at module scope.

```tsx
'use client';
import { useRef } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
gsap.registerPlugin(useGSAP, ScrollTrigger);

export function Reveal({ children }) {
  const root = useRef(null);
  useGSAP(() => {
    gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
      gsap.from('[data-reveal]', { y: 32, autoAlpha: 0, duration: 0.95, ease: 'power4.out', stagger: 0.075,
        scrollTrigger: { trigger: root.current, start: 'top 82%', once: true } });
    });
  }, { scope: root });
  return <section ref={root}>{children}</section>;
}
// Root layout: useGSAP(() => startSmoothScroll()); the returned function runs on revert.
```

- Handlers created outside the hook go through `contextSafe`. Vanilla and SPA routes: `gsap.context()` and `ctx.revert()` before the next route starts.
- `ScrollTrigger.refresh()` after fonts, images and dynamic DOM settle; stale start/end is the top cause of jumpy scroll. Use `invalidateOnRefresh: true` on any value computed from the viewport.
- `scrub` or `toggleActions`, never both. `markers` in development only.

## 4. Recipes

- **Choreography:** in each section heading, copy, media, details. One idea per pinned viewport. Background slower, foreground slightly faster, text nearly still.
- **Text:** split into words (fluid text) or lines (fixed breaks) inside `overflow: hidden` masks. Words: `yPercent` 110 → 0, blur 8px → 0, 0.9s, stagger 0.055. Lines: `yPercent` 100 → 0, 1s, stagger 0.11. Keep an unsplit visually hidden copy for assistive tech and `aria-hidden` the split spans (`aria-label` on a `p` or `div` is not announced). Never split links or inline markup; unsplit text stays visible without JS.
- **Groups:** items `y` 36 → 0 with `autoAlpha`, 0.95s, stagger 0.075. Many items: one `ScrollTrigger.batch()`, not one trigger each.
- **Images:** `clipPath: inset(0 0 100% 0)` → `inset(0 0 0% 0)` over 1.1s while the image scales 1.08 → 1 over 1.2s.
- **Parallax:** image 115% tall in an `overflow: hidden` frame; `y` to `-innerHeight * speed` (speed about 0.18), `ease: 'none'`, `start: 'top bottom'`, `end: 'bottom top'`, scrub 1.2.
- **Pins and horizontal galleries:** `x` to `-(track.scrollWidth - innerWidth)`, `end: () => '+=' + track.scrollWidth`, scrub 1, `pin: true`. Story moments only; the pin never overlaps the next section and never traps the reader.
- **Layout changes:** Flip, never animated width, height, top or left.
- **Pointer:** `gsap.quickTo` per axis, never a new tween per event; magnetic strength about 0.18 over 0.45s; depth layers about 0.04 over 0.8s; one listener per section. Off on `(pointer: coarse)` and reduced motion. Simple hover, focus and tap states stay in CSS; one system per property.

## 5. Reduced motion and performance budget

- `prefers-reduced-motion: reduce`: no Lenis, no scrubbed or pinned timelines, no parallax, autoplay or large travel. Render final states at once; shortening durations is not enough. Gate every branch with `gsap.matchMedia()`.
- Loops and auto-advancing content get a pause control; never more than 3 flashes a second; never convey essential information by motion alone.
- 60fps means 16.6ms a frame (8.3ms at 120Hz). Animate `transform` and `opacity`, plus short-lived `clip-path`; blur only text or small elements. Never animate top, left, width, height, margin, padding or font-size.
- `will-change` only while animating. Pause loops, video and WebGL offscreen. `ScrollTrigger.config({ ignoreMobileResize: true })`. One render loop: a WebGL uniform is driven by GSAP or the frame loop, not both.

## 6. Validate before handoff

- The production build passes.
- At desktop and phone: keyboard order and visible focus survive pinned sections; touch works; content is complete with JS disabled; static fallbacks for media and WebGL; reduced motion shows final states with no smooth scroll.
- Exactly one smooth-scroll engine; every tween, trigger, pin, listener and WebGL resource is cleaned up on unmount and route change; no FOUC, no layout thrash in a performance profile.
- Search source and render for placeholders, leftover `markers`, copied reference identity, unsupported claims, misleading logos, uncredited media and inaccessible split text.
- Report the motion stack, scroll engine, WebGL decision, asset sources, what you validated and what remains.
