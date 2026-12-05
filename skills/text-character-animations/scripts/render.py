#!/usr/bin/env python3
"""Materialize a Codrops gallery or a standalone effect from the pinned upstream source."""
import argparse
import hashlib
import io
import os
import sys
import tarfile
import tempfile
from html import escape
from pathlib import Path
from urllib.request import urlopen

REV = "ac0fe97a4e4f786ef5d514d7030b6eb5855da05b"
URL = f"https://codeload.github.com/codrops/TextCharacterAnimations/tar.gz/{REV}"
# Hash the named runtime files, so GitHub can recompress the archive without changing the pin.
SOURCE_HASH = "6f3afe44a60510c5f89d424ebac9c0bb6c726101f47e7628de0a9fb7c02b7b4f"
EFFECTS = (
    "cursor-scramble proofread telegram loupe overtype autocomplete multi-cursor swipe t9 "
    "find-all collaborators live-captions voice-note speed-reader screen-reader "
    "filament photocopy photon caustics"
).split()
SHADERS = {"filament", "photocopy", "photon", "caustics"}


def load_source(archive):
    if archive:
        data = archive.read_bytes()
    else:
        with urlopen(URL, timeout=30) as response:
            data = response.read()
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for member in tar:
            name = member.name.partition("/")[2]
            if member.isfile() and name.split("/")[0] in {
                "js", "css", "fonts", "img", "LICENSE", "README.md", "index.html", "og-image.jpg"
            }:
                files[name] = tar.extractfile(member).read()
    digest = hashlib.sha256()
    for name in sorted(files):
        digest.update(name.encode() + b"\0" + hashlib.sha256(files[name]).digest())
    if digest.hexdigest() != SOURCE_HASH:
        raise ValueError(f"runtime files differ from Codrops commit {REV}")
    return files


def single(files, effect, lines, previous):
    cls = "".join(word.capitalize() for word in effect.split("-"))
    module = f"js/variations/{cls[:1].lower()}{cls[1:]}.js"
    css = f"css/variations/{effect}.css"
    libs = ["gsap", "SplitText"]
    if effect == "proofread":
        libs.append("Flip")
    scripts = [f"js/{lib}.min.js" for lib in libs]
    paths = ["LICENSE", "README.md", module, css, *scripts]
    if effect in SHADERS:
        paths.append("js/variations/glText.js")
    output = {p: files[p] for p in paths}
    markup = []
    for index, line in enumerate(lines):
        attr = f' data-from="{escape(previous[index])}"' if previous else ""
        markup.append(f"<p data-line{attr}>{escape(line)}</p>")
    title = effect.replace("-", " ").title()
    output["index.html"] = f"""<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<link rel="stylesheet" href="{css}">
<style>
  :root {{ color-scheme: dark }}
  body {{ margin: 0; background: #0b0b0b; color: #eee; font: 1rem/1.4 system-ui, sans-serif }}
  main {{ padding: 12vh 6vw; overflow-x: clip }}
  h1 {{ font: inherit }}
  .message {{ font-size: clamp(1.5rem, 4vw, 4rem); line-height: 1.25 }}
  [data-line] {{ margin: 0 }}
  .sr-only {{ position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap }}
</style>
<main>
  <h1>{title}</h1>
  <div class="message">{chr(10).join(markup)}</div>
  <button type="button" hidden>Replay</button>
</main>
{chr(10).join(f'<script src="{src}"></script>' for src in scripts)}
<script type="module">
  import {{{cls}}} from './{module}';
  gsap.registerPlugin({", ".join(libs[1:])});
  await document.fonts.ready;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const text = document.querySelector('.message');
  const replay = document.querySelector('button');
  let effect;
  function update() {{
    replay.hidden = motion.matches;
    if (motion.matches) {{
      effect?.show();
      return;
    }}
    if (!effect) {{
      const copy = document.createElement('p');
      copy.textContent = [...text.children].map(line => line.textContent).join(' ');
      copy.className = 'sr-only';
      text.before(copy);
      text.setAttribute('aria-hidden', 'true');
      effect = new {cls}(text);
    }}
    effect.play();
  }}
  update();
  motion.addEventListener('change', update);
  window.addEventListener('resize', () => effect?.refresh());
  replay.addEventListener('click', () => effect.play());
</script>
</html>
""".encode()
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("effect", choices=["all", *EFFECTS])
    parser.add_argument("output", type=Path, help="new folder to create")
    parser.add_argument("--text", action="append", help="final text, repeat for multiple lines")
    parser.add_argument("--from", dest="previous", action="append", help="one old line per Overtype line")
    parser.add_argument("--archive", type=Path, help="pinned Codrops tar.gz for offline generation")
    args = parser.parse_args()
    if os.path.lexists(args.output):
        parser.error(f"output already exists: {args.output}")
    if args.effect == "all" and args.text:
        parser.error("--text applies to a single effect; edit the gallery's [data-line] elements")
    lines = args.text or ["The tide turns.", "The boats come home."]
    if any(not line.strip() for line in lines):
        parser.error("each --text line needs visible text")
    if args.previous and (args.effect != "overtype" or len(args.previous) != len(lines)):
        parser.error("--from applies to Overtype and needs one value per final line")
    previous = args.previous or (["Previous draft."] * len(lines) if args.effect == "overtype" else [])
    files = load_source(args.archive)
    if args.effect != "all":
        files = single(files, args.effect, lines, previous)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    # Write beside the destination first, so a failed write leaves no partial demo.
    with tempfile.TemporaryDirectory(dir=args.output.parent) as stage:
        root = Path(stage) / "site"
        for name, data in files.items():
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        root.rename(args.output)
    print(args.output / "index.html")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, tarfile.TarError) as error:
        sys.exit(str(error))
