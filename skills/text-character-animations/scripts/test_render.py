"""Run with python3 -B test_render.py [--archive pinned.tar.gz]."""
import argparse
import re
from pathlib import Path
from html.parser import HTMLParser

from render import EFFECTS, SHADERS, load_source, single


class Lines(HTMLParser):
    def __init__(self):
        super().__init__()
        self.lines = []
        self.old = []
        self.scripts = []
        self.in_line = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "p" and "data-line" in attrs:
            self.in_line = True
            self.lines.append("")
            self.old.append(attrs.get("data-from"))
        if tag == "script" and "src" in attrs:
            self.scripts.append(attrs["src"])

    def handle_data(self, data):
        if self.in_line:
            self.lines[-1] += data

    def handle_endtag(self, tag):
        if tag == "p":
            self.in_line = False


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path)
    files = load_source(parser.parse_args().archive)
    assert re.findall(r'data-variation="([^"]+)"', files["index.html"].decode()) == EFFECTS
    copy = ["Look <closer> & listen.", "Café tides."]
    old = ['Old "draft"', "First pass"]
    for name in EFFECTS:
        result = single(files, name, copy, old if name == "overtype" else [])
        page = result["index.html"].decode()
        markup = Lines()
        markup.feed(page)
        assert markup.lines == copy and markup.old == (old if name == "overtype" else [None, None]), name
        assert all(script in result for script in markup.scripts), name
        assert ("js/Flip.min.js" in result) == (name == "proofread"), name
        assert ("js/variations/glText.js" in result) == (name in SHADERS), name
        cls, module = re.search(r"import \{(\w+)\} from '\./([^']+)'", page).groups()
        assert f"export class {cls}".encode() in result[module], name
        assert f"css/variations/{name}.css" in result, name
    print(f"Verified all {len(EFFECTS)} effect exports, dependencies and custom lines.")
