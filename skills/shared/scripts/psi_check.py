#!/usr/bin/env python3
"""Core Web Vitals and rendered accessibility checks via the PageSpeed Insights API v5 (field data from CrUX + Lighthouse lab data).

Usage: python psi_check.py --urls https://example.com/ https://example.com/pricing [--strategy mobile] > cwv.json
Set PSI_API_KEY in the environment for reliable quota (free key from Google Cloud).
Without a key Google often answers 429; the script records that, and the skill marks
the check "not assessed" instead of guessing.

Thresholds (web.dev, "good" at the 75th percentile): LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1.
Field data is what Google uses; lab data is a diagnostic only.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

API = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"
FIELD = {"LARGEST_CONTENTFUL_PAINT_MS": "LCP_ms", "INTERACTION_TO_NEXT_PAINT": "INP_ms", "CUMULATIVE_LAYOUT_SHIFT_SCORE": "CLS_x100"}
LAB = ["largest-contentful-paint", "cumulative-layout-shift", "total-blocking-time", "total-byte-weight",
       "render-blocking-resources", "uses-responsive-images", "server-response-time"]


def run(url: str, strategy: str, key: str | None) -> dict:
    q = [("url", url), ("strategy", strategy), ("category", "performance"), ("category", "accessibility")]
    if key:
        q.append(("key", key))
    r = A.fetch_once(API + "?" + urllib.parse.urlencode(q), timeout=90)
    if r["status"] != 200:
        body = A.decode_body(r)[:300] if r["body"] else ""
        return {"url": url, "assessed": False, "reason": f"PSI API status {r['status']} {r['error'] or ''} {body}".strip()}
    data = json.loads(A.decode_body(r))
    out = {"url": url, "assessed": True, "strategy": strategy}
    for scope in ("loadingExperience", "originLoadingExperience"):
        le = data.get(scope) or {}
        m = le.get("metrics") or {}
        out[scope] = {"overall": le.get("overall_category"),
                      **{FIELD[k]: {"p75": v.get("percentile"), "category": v.get("category")} for k, v in m.items() if k in FIELD}}
    audits = data.get("lighthouseResult", {}).get("audits", {})
    out["lab"] = {k: {"display": audits.get(k, {}).get("displayValue"), "score": audits.get(k, {}).get("score")} for k in LAB}
    out["lab"]["performance_score"] = data.get("lighthouseResult", {}).get("categories", {}).get("performance", {}).get("score")
    acc = data.get("lighthouseResult", {}).get("categories", {}).get("accessibility") or {}
    refs = [x["id"] for x in acc.get("auditRefs", []) if x.get("weight")]
    out["accessibility"] = {"score": acc.get("score"), "failed": [
        {"id": i, "title": audits[i].get("title"), "items": len((audits[i].get("details") or {}).get("items") or []),
         "example": (((audits[i].get("details") or {}).get("items") or [{}])[0].get("node") or {}).get("snippet", "")[:200]}
        for i in refs if audits.get(i, {}).get("score") == 0]}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--urls", nargs="+", required=True)
    ap.add_argument("--strategy", default="mobile", choices=["mobile", "desktop"])
    args = ap.parse_args()
    key = os.environ.get("PSI_API_KEY")
    res = []
    for u in args.urls[:10]:
        res.append(run(u, args.strategy, key))
        time.sleep(2)
    print(json.dumps({"api_key_used": bool(key), "results": res}, indent=2))


if __name__ == "__main__":
    main()
