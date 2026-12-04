---
name: spatial-web
description: Art-direct and build original Awwwards-inspired 3D websites with Three.js or React Three Fiber. Use for WebGL heroes, product reveals, interactive model viewers, immersive portfolios, and scroll-driven 3D worlds.
---

# Spatial web

Make depth, viewpoint, or interaction reveal something about the subject. Start with the shot the visitor will remember and an HTML route to the primary action.

## Choose what 3D does

- **Hero or reveal.** One focal subject and one authored transition. Use a still or video if nothing needs to respond in real time. Keep the headline and CTA readable over the first and last frames.
- **Inspect or configure.** Let the visitor rotate, zoom, or change the object and see what changed. Define a useful starting view, camera limits, a reset, and HTML controls for the actions that matter. Keep settings, price, and product details in the DOM.
- **Scroll story or destination.** Give each chapter a new thing to understand. Pair a camera change with a content beat. For a freely explored space, provide an ordinary navigation path to the same destinations.

Name the audience, primary action, subject, camera behavior, and fallback in a short brief. If studying references, record one transferable decision from each, such as how the site introduces scale or teaches an interaction. Change the subject, composition, camera path, and interaction to suit the project. Use original or licensed assets and record their source.

## Art-direct the first frame

1. Compose desktop and phone separately. Set lens, subject scale, crop, negative space for HTML, and the intended reading order. Check the smallest composition before designing a long timeline.
2. Block the scene with proxy geometry. Choose clear foreground, subject and background separation. Verify the silhouette and light direction before detailed geometry or material work.
3. Establish the subject's material response with one deliberate key light, fill or environment, and contact shadow as needed. Use physically meaningful roughness and correct texture color spaces. Use tone mapping to check that highlights retain detail. Spend geometry and texture resolution on what the camera can actually show.
4. Capture or create a poster in the approved composition and reserve its layout dimensions. Keep final navigation, copy, and primary action available before the scene loads. Transition to the canvas only after a frame is ready. Test this before adding fog, particles, bloom, or custom shaders.

## Build the scene around its driver

- Use the project's existing stack. Prefer Three.js for a small standalone scene and React Three Fiber when the app already uses its React scene architecture or needs declarative composition. Add a renderer, renderer feature, or animation dependency only when the chosen scene needs it. Keep browser-only GPU code out of server rendering.
- Keep one canvas across continuous chapter beats. Separate scene ownership, input, and camera state. Give each animated property a single driver. Avoid per-frame React state updates and hot-loop allocations. Render on demand for an idle inspector or static scene. Use a continuous loop only while visible motion or simulation needs it.
- For scroll stories, keep native document scroll as the source of truth. Map chapter ranges to clamped progress with explicit start, midpoint, and end camera poses or targets. Derive object and camera state from the same progress so reverse scroll, resize, reload, and chapter links land correctly. Pin only while it clarifies a beat. Keep important controls outside pinned canvas layers. Reuse a smooth-scroll engine only if the experience needs it, with one clock and a native reduced-motion path.
- For inspection, use input appropriate to the surface. Keep touch scroll available outside the actual gesture area. Match drag or pointer affordances with click or keyboard controls for essential actions. Keep an interactive canvas accessible via named DOM controls and status text. An ornamental canvas can be hidden from assistive technology.
- Load below-fold and optional effects after essential media. Prefer glTF/GLB for authored models. Measure whether mesh compression, GPU-compressed textures, instancing, or baked lighting improves the target device. Include decoder transfer and decode work when evaluating compression. Preserve appearance and interaction hit areas when reducing geometry.
- Cap render resolution and budget draw calls, texture memory, and post-processing deliberately. Measure frame times on a representative device. At 60 Hz, 16.7 ms is the entire frame budget. Prefer less post-processing, lower resolution and lighter assets before discarding the scene's focal detail. Pause offscreen or in hidden tabs and handle re-entry. On unmount, release owned listeners, observers, animation drivers, render targets, textures, materials, geometry and renderer resources. Preserve assets still shared by other mounted scenes.

## Make the fallback part of the site

With no JavaScript, disabled or lost graphics context, a slow or failed asset fetch, or reduced motion, keep usable HTML and an intentional static view. Use a poster and labeled stills for details that the canvas would have revealed. Handle context loss without blocking navigation and show the static view until restoration succeeds. Under reduced motion, skip automatic camera travel, parallax and scrub. If inspection needs controls, keep deliberate, user-triggered view changes available with instant transitions.

## Verify the experience

- Run the production build. Inspect the poster and the live first frame on desktop and phone. Walk every chapter boundary or inspect state. Check focal crops, readable contrast over the brightest frame, visible focus, and touch scroll.
- Try slow media, a failed model request, blocked graphics, reduced motion, and leaving and returning to the route. Check chapter deep links, reverse scroll, and keyboard-only use where applicable. Keep forms and primary actions reachable in all states.
- Check transfer size and frame times on a representative device or report the scope actually measured. If rendering remains costly, improve the scene or ship the lighter variant. In handoff, name the 3D interaction, asset provenance, fallbacks, checks run, and any device limits still unverified.

## Reference studies

- [Lusion v3](https://www.awwwards.com/sites/lusion-v3) for a studio site organized around 3D storytelling and project discovery.
- [Resn's VanMoof case study](https://assets.awwwards.com/awards/gallery/2020/10/resn-vanmoof.pdf#page=8) for separating a directed product reveal from visitor-controlled inspection.
- [Bruno Simon's portfolio](https://www.bruno-simon.com/) for exploration as the interaction itself, with controls for multiple input types.
- [React Three Fiber performance guide](https://r3f.docs.pmnd.rs/advanced/scaling-performance) for render-on-demand, reuse, and adaptive quality in an R3F project.
