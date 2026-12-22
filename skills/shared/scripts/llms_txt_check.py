#!/usr/bin/env python3
"""Fetch and check /llms.txt (and /llms-full.txt) against the llmstxt.org proposal.

Usage: python llms_txt_check.py --url https://example.com [--check-links 20] [--delay 1.0] > llms.json

llms.txt is a community proposal, not a standard that AI vendors have committed to read.
The SKILL must report it as a low-cost signal, never as a requirement for citation.
Format expected: '# Name' (required), '> summary' blockquote, optional prose,
'## Section' headings each with '- [title](url): note' link lists, optional '## Optional'.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

LINK = re.compile(r"^\s*[-*]\s*\[([^\]]+)\]\(([^)\s]+)\)(?::\s*(.*))?$")


def check(text: str) -> dict:
    lines = text.splitlines()
    nonblank = [ln for ln in lines if ln.strip()]
    issues = []
    h1 = nonblank[0] if nonblank else ""
    if not re.match(r"^#\s+\S", h1):
        issues.append("first non-blank line is not an H1 ('# Name')")
    if len([ln for ln in lines if re.match(r"^#\s", ln)]) > 1:
        issues.append("more than one H1")
    summary = next((ln for ln in nonblank[1:4] if ln.startswith(">")), None)
    if not summary:
        issues.append("no '>' blockquote summary right after the H1")
    sections = [ln[3:].strip() for ln in lines if ln.startswith("## ")]
    links = [m.groups() for m in (LINK.match(ln) for ln in lines) if m]
    if not sections:
        issues.append("no '## ' sections")
    if not links:
        issues.append("no markdown link lists ('- [title](url): note')")
    bare = [ln for ln in lines if re.match(r"^\s*[-*]\s+https?://", ln)]
    if bare:
        issues.append(f"{len(bare)} bare URLs not in [title](url) form")
    no_note = sum(1 for t, u, n in links if not n)
    return {"h1": h1[:120], "summary": (summary or "")[:300], "sections": sections, "link_count": len(links),
            "links_without_note": no_note, "chars": len(text), "issues": issues, "links": [u for _, u, _ in links]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--check-links", type=int, default=20)
    ap.add_argument("--delay", type=float, default=1.0)
    args = ap.parse_args()
    origin = "/".join(A.normalize_url(args.url).split("/")[:3])
    lim = A.RateLimiter(args.delay)
    out = {"spec": "https://llmstxt.org (community proposal)"}
    for name in ("llms.txt", "llms-full.txt"):
        lim.wait()
        r = A.fetch(f"{origin}/{name}")
        ctype = A.header(r, "content-type")
        rec = {"url": f"{origin}/{name}", "status": r["status"], "final_url": r["final_url"], "content_type": ctype,
               "error": r["error"]}
        body = A.decode_body(r) if r["status"] == 200 else ""
        if r["status"] == 200 and "<html" in body[:500].lower():
            rec["note"] = "returned HTML (likely a soft 404 or SPA fallback), not a text file"
            body = ""
        if body and name == "llms.txt":
            rec["check"] = check(body)
            res = []
            for u in rec["check"]["links"][:args.check_links]:
                lim.wait()
                lr = A.fetch(A.normalize_url(u, origin) or u, method="GET")
                res.append({"url": u, "status": lr["status"], "final_url": lr["final_url"]})
            rec["link_status"] = res
            rec["check"].pop("links")
        elif body:
            rec["chars"] = len(body)
        out[name] = rec
    print(json.dumps(out, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
