#!/usr/bin/env python3
"""Check whether the server (CDN/WAF/firewall) treats AI crawler user agents differently.

Usage: python ua_access_check.py --urls https://example.com/ https://example.com/blog/ [--delay 2] > ua_access.json

robots.txt can allow a bot while a firewall still blocks it. This sends one request per
user agent per URL (max 3 URLs) and compares status and body size with a browser UA.
Caveat for the report: some CDNs verify real bots by IP address, so a spoofed UA can be
blocked even when the real bot is not, and the reverse. Use confidence "medium".
Only call it on URLs the audit crawl was allowed to fetch.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

UAS = {
    "browser": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "GPTBot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot",
    "OAI-SearchBot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot",
    "ClaudeBot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
    "PerplexityBot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
    "CCBot": "CCBot/2.0 (https://commoncrawl.org/faq/)",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--urls", nargs="+", required=True)
    ap.add_argument("--delay", type=float, default=2.0)
    args = ap.parse_args()
    lim = A.RateLimiter(args.delay)
    out = []
    for u in args.urls[:3]:
        rows = {}
        for name, ua in UAS.items():
            lim.wait()
            r = A.fetch(u, ua=ua)
            rows[name] = {"status": r["status"], "bytes": len(r["body"]), "final_url": r["final_url"], "error": r["error"]}
        base = rows["browser"]
        diffs = []
        for name, v in rows.items():
            if name == "browser":
                continue
            if v["status"] != base["status"]:
                diffs.append(f"{name}: status {v['status']} vs browser {base['status']}")
            elif base["bytes"] and v["bytes"] < base["bytes"] * 0.5:
                diffs.append(f"{name}: body {v['bytes']} bytes vs browser {base['bytes']}")
        out.append({"url": u, "responses": rows, "differences": diffs})
    print(json.dumps({"results": out, "caveat": "spoofed user agents; CDNs that verify bot IPs may treat real bots differently"}, indent=2))


if __name__ == "__main__":
    main()
