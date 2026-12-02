#!/usr/bin/env python3
"""Re-add Pi's "Context window is full" overflow pattern after a vendor update.

Upstream dropped /context window is full/i from OVERFLOW_PATTERNS somewhere
after 0.49.12, which makes Magic Context treat Pi's real overflow error as a
generic failure: the emergency recovery path never arms and the session keeps
retrying instead of compacting. 0.49.87 / 0.49.93 / 0.49.100 all lack it.

Fails closed: if the anchor is missing (bundle layout changed) or the pattern is
already present, report and exit without guessing.
"""
import sys
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / "vendor/node_modules/@cortexkit/pi-magic-context/dist"
ANCHOR = "var OVERFLOW_PATTERNS = ["
PATTERN = "  /context window is full/i,"
MARKER = "/context window is full/i"


def main() -> int:
    candidates = sorted(DIST.glob("*.js"))
    if not candidates:
        print(f"no bundles under {DIST}", file=sys.stderr)
        return 1
    patched = 0
    for path in candidates:
        text = path.read_text()
        if ANCHOR not in text:
            continue
        if MARKER in text:
            print(f"{path.name}: pattern already present")
            patched += 1
            continue
        index = text.index(ANCHOR)
        end = text.index("\n", index) + 1
        path.write_text(text[:end] + PATTERN + "\n" + text[end:])
        print(f"{path.name}: inserted {PATTERN.strip()}")
        patched += 1
    if patched == 0:
        print("anchor not found in any bundle; review before adapting", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
