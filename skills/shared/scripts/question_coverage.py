#!/usr/bin/env python3
"""Which buyer questions does the site answer? Compares each question with every section
of every indexable page (heading plus the text under it).

Usage: python question_coverage.py --crawl ./crawl --questions "How much does X cost?" ... > question_coverage.json

Each question gets "answered", "partly" or "missing" from the share of its meaningful words found
together in one section; words that are rare on the site count more. This is a wording match only: a
passage can share the words without answering. So the three best passages are kept, and a reader
(the app's model, or you) sets each status from them and adds "judged": true at the top level.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

STOP = set("""a an and any are as at be been by can could did do does for from get give had has have how i if in into is it
its me my of on or our should so some than that the their them then there these they this to too us was we were what when
where which who whom whose why will with would you your much many best good need want kya kaise kab kahan hai ka ki ke""".split())
SECTION_WORDS = 180  # an answer sits close to its heading; long sections are read in overlapping parts
PASSAGES = 3
ANSWERED, PARTLY = 0.75, 0.5


def stem(w: str) -> str:
    for s in ("ations", "ation", "ings", "ing", "ies", "ers", "er", "es", "ed", "s", "e", "y"):
        if w.endswith(s) and len(w) - len(s) >= 4:
            return w[: -len(s)]
    return w


def terms(text: str) -> set[str]:
    return {stem(w) for w in re.findall(r"[^\W_]+", text.lower()) if w not in STOP and (len(w) > 1 or not w.isascii())}


def sections(blocks: list[dict]):
    head, body = "", []
    for b in blocks:
        if b["tag"].startswith("h"):
            if body:
                yield head, " ".join(body)
            head, body = b["text"], []
        else:
            body.append(b["text"])
    if body:
        yield head, " ".join(body)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    ap.add_argument("--questions", nargs="+", required=True)
    a = ap.parse_args()
    secs = []
    for p in A.load_jsonl(os.path.join(a.crawl, "pages.jsonl")):
        if p["status"] != 200 or "html" not in (p.get("content_type") or "") or p.get("wall") or p["redirect_chain"]:
            continue
        if "noindex" in (p.get("meta_robots") or "") + (p.get("x_robots_tag") or ""):
            continue
        fp = os.path.join(a.crawl, "parsed", p["id"] + ".json")
        if not os.path.exists(fp):
            continue
        for head, body in sections(json.load(open(fp, encoding="utf-8"))["blocks"]):
            words = body.split()
            for i in range(0, max(1, len(words) - SECTION_WORDS // 2), SECTION_WORDS // 2):
                text = " ".join(words[i:i + SECTION_WORDS])
                secs.append({"url": p["url"], "heading": head, "text": text, "terms": terms(f"{p.get('title') or ''} {head} {text}")})
    n = len(secs) or 1
    out = []
    for q in dict.fromkeys(q.strip() for q in a.questions if q.strip()):
        want = terms(q)
        weight = {t: math.log(1 + n / (1 + sum(t in s["terms"] for s in secs))) for t in want}
        total = sum(weight.values()) or 1
        ranked = sorted(((sum(weight[t] for t in want & s["terms"]) / total, s) for s in secs), key=lambda x: -x[0])
        ranked = [x for x in ranked if x[0] > 0][:PASSAGES]
        score, best = ranked[0] if ranked else (0.0, None)
        out.append({"question": q, "status": "answered" if score >= ANSWERED else "partly" if score >= PARTLY else "missing",
                    "match": round(score, 2), "url": best["url"] if best else None, "passages": [{"url": s["url"], "heading": s["heading"][:150], "text": s["text"][:1200]} for _, s in ranked],
                    "words_not_found": sorted(want - best["terms"]) if best else sorted(want)})
    c = {k: sum(1 for x in out if x["status"] == k) for k in ("answered", "partly", "missing")}
    print(json.dumps({"judged": False, "summary": {"questions": len(out), **c}, "questions": out}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
