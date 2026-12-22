#!/usr/bin/env python3
"""Evaluate robots.txt for search and AI crawlers (RFC 9309 matching: longest rule wins, Allow wins ties).

Usage:
  python robots_check.py --crawl ./crawl [--paths / /blog/ /pricing] > robots.json
  python robots_check.py --robots-file robots.txt --site https://example.com

Reads robots.txt from crawl/meta.json (no extra request) unless --robots-file is given.
Output: per-bot verdict for each path, plus the matched group and rule as evidence.
The token list is dated; update it when vendors publish new agents.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

TOKENS_AS_OF = "2026-11"
# (token, operator, purpose). Purpose drives how a block is judged:
#   search = feeds a search or answer index (blocking removes eligibility for citation/links)
#   training = model training only (blocking is a business choice, not a defect)
#   user = fetches on a user's request
#   control = robots-only token, no crawler of its own
BOTS = [
    ("Googlebot", "Google", "search"), ("Bingbot", "Microsoft", "search"),
    ("Google-Extended", "Google", "control"), ("GPTBot", "OpenAI", "training"),
    ("OAI-SearchBot", "OpenAI", "search"), ("ChatGPT-User", "OpenAI", "user"),
    ("ClaudeBot", "Anthropic", "training"), ("Claude-SearchBot", "Anthropic", "search"),
    ("Claude-User", "Anthropic", "user"), ("PerplexityBot", "Perplexity", "search"),
    ("Perplexity-User", "Perplexity", "user"), ("Applebot", "Apple", "search"),
    ("Applebot-Extended", "Apple", "control"), ("CCBot", "Common Crawl", "training"),
    ("meta-externalagent", "Meta", "training"), ("meta-webindexer", "Meta", "search"),
    ("Amazonbot", "Amazon", "training"), ("Amzn-SearchBot", "Amazon", "search"),
    ("DuckAssistBot", "DuckDuckGo", "search"), ("MistralAI-User", "Mistral", "user"),
    ("Bytespider", "ByteDance", "training"),
]
SEO_BOTS = {"Googlebot", "Bingbot"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl")
    ap.add_argument("--robots-file")
    ap.add_argument("--site")
    ap.add_argument("--paths", nargs="*", default=None)
    args = ap.parse_args()

    if args.robots_file:
        text, status, url = open(args.robots_file, encoding="utf-8").read(), 200, args.robots_file
    else:
        meta = json.load(open(os.path.join(args.crawl, "meta.json"), encoding="utf-8"))
        text, status, url = meta["robots"]["text"], meta["robots"]["status"], meta["robots"]["url"]
    parsed = A.parse_robots(text)

    paths = args.paths
    if not paths:
        paths = ["/"]
        if args.crawl and os.path.exists(os.path.join(args.crawl, "pages.jsonl")):
            # add up to 9 distinct first-level sections from the crawl
            seen = set()
            for p in A.load_jsonl(os.path.join(args.crawl, "pages.jsonl")):
                seg = "/" + p["url"].split("/", 3)[3].split("/")[0] + "/" if p["url"].count("/") > 3 else "/"
                if seg not in seen and seg != "/" and len(seen) < 9:
                    seen.add(seg)
            paths += sorted(seen)

    out = {"robots_url": url, "robots_status": status, "tokens_as_of": TOKENS_AS_OF,
           "sitemaps_declared": parsed["sitemaps"],
           "groups": [{"agents": g["agents"], "rules": [("Allow" if a else "Disallow") + ": " + p for a, p in g["rules"]]}
                      for g in parsed["groups"]],
           "paths_tested": paths, "bots": []}
    if status is None or (status and status >= 500):
        out["note"] = "robots.txt unreachable; crawlers treat 5xx as full disallow (RFC 9309)"
    elif status and 400 <= status < 500:
        out["note"] = "robots.txt missing (4xx); crawlers treat this as allow-all"
    for token, operator, purpose in BOTS:
        verdicts = []
        for path in paths:
            v = A.robots_allowed(parsed, token, path)
            verdicts.append({"path": path, **v})
        out["bots"].append({"token": token, "operator": operator, "purpose": purpose, "seo_bot": token in SEO_BOTS,
                            "explicit_group": any(token.lower() in g["agents"] for g in parsed["groups"]),
                            "blocked_paths": [v["path"] for v in verdicts if not v["allowed"]],
                            "verdicts": verdicts})
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
