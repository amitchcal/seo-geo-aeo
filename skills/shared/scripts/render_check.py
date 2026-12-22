#!/usr/bin/env python3
"""Compare raw HTML text with JavaScript-rendered text (optional; needs Playwright).

Usage: python render_check.py --crawl ./crawl --urls URL [URL ...] > render.json
Install once:  pip install playwright && python -m playwright install chromium
If Playwright is missing, prints {"assessed": false, ...} and exits 0 so the skill can
mark the check "not assessed" rather than guess.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    ap.add_argument("--urls", nargs="+", required=True)
    ap.add_argument("--delay", type=float, default=1.0)
    args = ap.parse_args()
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print(json.dumps({"assessed": False, "reason": "Playwright not installed; raw-HTML word counts only"}))
        return
    raw = {p["url"]: p for p in A.load_jsonl(os.path.join(args.crawl, "pages.jsonl"))}
    out = []
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        pg = b.new_page(user_agent=A.AUDIT_UA)
        for u in args.urls[:20]:
            try:
                pg.goto(u, wait_until="networkidle", timeout=45000)
                txt = pg.inner_text("body")
                rendered = len(re.findall(r"\w+", txt))
            except Exception as e:
                out.append({"url": u, "error": str(e)[:200]})
                continue
            rw = (raw.get(u) or {}).get("word_count")
            out.append({"url": u, "raw_words": rw, "rendered_words": rendered,
                        "share_visible_without_js": round(rw / rendered, 2) if rw and rendered else None})
            time.sleep(args.delay)
        b.close()
    print(json.dumps({"assessed": True, "results": out}, indent=2))


if __name__ == "__main__":
    main()
