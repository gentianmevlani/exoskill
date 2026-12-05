---
name: text-character-animations
description: Build any of the 19 Codrops character-by-character text animations with custom copy, or reproduce the complete scroll gallery and its masked wordmark. Use for GSAP SplitText typography and the Filament, Photocopy, Photon, or Caustics WebGL text shaders.
---

# Text character animations

Match the requested name, demo number, or visual behavior to the table below. Use the actual variation module, scoped CSS, and shader from Codrops. Use the full gallery when the request is for the collection.

## Generate

Run `scripts/render.py` beside this SKILL.md with Python 3. In an ISLX checkout where only these instructions were injected, the local helper is under `${JARGONAUT_EXO_ROOT:-$HOME/dev/exoskill}/skills/text-character-animations/scripts/`. Resolve the script there or in the installed skill folder. Output goes into a new directory in the target project.

```sh
python3 "$skill_dir/scripts/render.py" all ./gallery
python3 "$skill_dir/scripts/render.py" caustics ./title --text "After the rain"
python3 "$skill_dir/scripts/render.py" overtype ./edit --from "First draft" --text "Final cut"
```

Repeat `--text` for separate lines. For Overtype, pair each final line with an old line using `--from`. The generator fetches and checks the pinned source archive. For offline generation, pass `--archive /path/to/pinned.tar.gz`. All output assets load locally. Serve the output over HTTP to load ES modules, e.g. `python3 -m http.server --bind 127.0.0.1 --directory ./gallery 8000`.

`all` reproduces the original intro, the small and display text for each effect, scroll triggers and replay controls. Edit its `[data-line]` elements to change copy. The intro sits outside the numbered set. Its shared-prefix word swap lives in `js/hero.js` (`WORDS`) and the `.hero` rules in `css/base.css`.

| Demo | Selector | Motion to match |
| --- | --- | --- |
| 01 | cursor-scramble | Block cursor resolves dim random glyphs ahead of each settled letter. |
| 02 | proofread | Type mistakes, then move a caret back to repair individual glyphs. Use several words of four or more letters so mistakes can form. |
| 03 | telegram | Content words appear first. Short connecting words slide into the gaps, then punctuation arrives. |
| 04 | loupe | A moving lens enlarges, spreads and tints nearby letters. |
| 05 | overtype | An underscore overwrites an old line. Replaced glyphs tip and fall. |
| 06 | autocomplete | Ghost word predictions revise themselves, then the matching word completes. |
| 07 | multi-cursor | One caret per word types all words on synchronized keystrokes. |
| 08 | swipe | Draw a keyboard-row-shaped trail across each word before revealing it. |
| 09 | t9 | Phone keypad predictions cycle inside an inverse highlight. |
| 10 | find-all | Reveal all instances of each character together in frequency order. |
| 11 | collaborators | Three color-coded writers move between lines. Give them multiple lines. |
| 12 | live-captions | Caption bursts arrive on the bottom row while completed rows roll up. |
| 13 | voice-note | A recording waveform advances along the line and its bars turn into glyphs. |
| 14 | speed-reader | Flash words at a shared reading point, then fly them into place. |
| 15 | screen-reader | A visual focus rectangle moves and resizes to the next word. |
| 16 | filament | Heat each glyph from red to white, bloom, then cool to the text color. |
| 17 | photocopy | Broken, heavily inked copies resolve into crisp strokes. |
| 18 | photon | Sensor noise accumulates until it resolves into each glyph. |
| 19 | caustics | Moving refracted light gathers into the final letterforms. |

## Embed one effect

Use the generated single-effect page as a runnable integration example. In the host, copy its `js/variations/` module and `css/variations/` stylesheet. Keep `glText.js` beside modules 16–19. The CSS selector is the slug. JS filenames use lower camel case and the named exports use PascalCase (e.g. `liveCaptions.js` exports `LiveCaptions`).

Expose GSAP and SplitText as browser globals and register SplitText before construction. Proofread also requires Flip. The gallery uses ScrollTrigger and ScrollSmoother for page navigation. A single effect can use the host's existing scroll trigger. Keep the output's license and upstream credits alongside any reused assets.

Put each line inside its own `[data-line]` element. Mount once after fonts are ready. Keep static text visible until enhancement and expose the final copy once to assistive technology. With reduced motion, show the final text. The generated example handles live changes to that preference. Call `play()` to replay, `reset()` to rearm, `refresh()` after layout changes, and `show()` to finish immediately. For component cleanup, release host listeners and observers and discard the split subtree. Tune the module's `settings` and the host's accent and contrast against its actual background.

Check a replay mid-animation, narrow-width wrapping, reduced motion and the final copy. For 16–19, check both a visible WebGL2 canvas during playback and legible DOM text when WebGL2 is unavailable.

[Source snapshot](https://github.com/codrops/TextCharacterAnimations/tree/ac0fe97a4e4f786ef5d514d7030b6eb5855da05b) · [Pinned offline archive](https://codeload.github.com/codrops/TextCharacterAnimations/tar.gz/ac0fe97a4e4f786ef5d514d7030b6eb5855da05b) · [Live demo](https://tympanus.net/Demos/TextCharacterAnimations/)
