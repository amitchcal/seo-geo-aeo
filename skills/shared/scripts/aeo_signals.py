#!/usr/bin/env python3
"""Deterministic answer-engine (AEO) signals from a crawl directory.

Usage: python aeo_signals.py --crawl ./crawl > aeo_signals.json

Measures, per indexable HTML page:
  - question-style headings and the length of the first block that follows each one
  - extractable formats: lists, tables, definition lists, summary/TL;DR/key-takeaway headings
  - FAQPage / QAPage / HowTo / speakable markup and whether it matches visible Q&A
  - visible business facts (phones, emails, postal-code-like strings) for consistency checks
  - readability of answer blocks (sentence length; Flesch reading ease, English only)
The model judges quality (is the answer actually direct and correct?) from the evidence.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

Q_START = re.compile(r"^(what|how|why|when|where|who|whom|which|can|could|does|do|did|is|are|was|should|will|would|"
                     r"kya|kaise|kyun|kab|kahan)\b", re.I)
SUMMARY_HEAD = re.compile(r"\b(tl;?dr|summary|key takeaways?|in short|at a glance|quick answer|overview)\b", re.I)
FILLER_OPEN = re.compile(r"^(great question|in this (article|post|section|guide)|before we|let'?s|we will|have you ever|"
                         r"welcome|as we all know)", re.I)
DEFINITION = re.compile(r"\b([A-Z][\w\s\-]{1,40}?) (is|are|refers to|means) (a|an|the)\b")
PHONE = re.compile(r"(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)\d{3,5}[\s.-]?\d{3,5}")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


def syllables(word: str) -> int:
    word = word.lower()
    groups = re.findall(r"[aeiouy]+", word)
    n = len(groups) - (1 if word.endswith("e") and len(groups) > 1 else 0)
    return max(1, n)


def flesch(text: str) -> float | None:
    sents = [s for s in re.split(r"[.!?]+", text) if s.strip()]
    words = re.findall(r"[A-Za-z']+", text)
    if len(words) < 20 or not sents:
        return None
    return round(206.835 - 1.015 * (len(words) / len(sents)) - 84.6 * (sum(syllables(w) for w in words) / len(words)), 1)


def is_question(text: str) -> bool:
    t = text.strip()
    return t.endswith("?") or bool(Q_START.match(t))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    args = ap.parse_args()
    C = args.crawl
    pages = A.load_jsonl(os.path.join(C, "pages.jsonl"))
    out_pages = []
    phones, emails = defaultdict(set), defaultdict(set)
    for p in pages:
        if p["status"] != 200 or "html" not in (p.get("content_type") or "") or p.get("wall") or p["redirect_chain"]:
            continue  # redirected URLs are analysed once, at their final URL
        if "noindex" in (p.get("meta_robots") or "") + (p.get("x_robots_tag") or ""):
            continue
        fp = os.path.join(C, "parsed", p["id"] + ".json")
        if not os.path.exists(fp):
            continue
        d = json.load(open(fp, encoding="utf-8"))
        blocks = d["blocks"]
        qa = []
        for i, b in enumerate(blocks):
            # fold-out questions: <summary> with a heading inside gives two blocks with the same text
            fold = b["tag"] == "summary" and not (i and blocks[i - 1]["text"] == b["text"])
            if not (b["tag"].startswith("h") or fold) or not is_question(b["text"]):
                continue
            ans = None
            for nb in blocks[i + 1:i + 4]:
                if nb["text"] == b["text"]:
                    continue
                if nb["tag"].startswith("h") and nb["tag"] != "h":
                    break
                ans = nb
                break
            words = len(ans["text"].split()) if ans else 0
            flags = []
            if not ans:
                flags.append("no_text_block_after_heading")
            else:
                if words > 60:
                    flags.append("first_answer_block_over_60_words")
                if words < 15:
                    flags.append("first_answer_block_under_15_words")
                if FILLER_OPEN.match(ans["text"]):
                    flags.append("opens_with_filler")
                if ans["tag"] == "li":
                    flags.append("answer_is_list (fine for steps; check a one-line answer precedes it)")
            qa.append({"heading": b["text"][:150], "level": b["tag"], "answer_tag": ans["tag"] if ans else None,
                       "answer_words": words, "answer_start": ans["text"][:300] if ans else None, "flags": flags,
                       "flesch": flesch(ans["text"]) if ans else None})
        types = set()
        speakable = False
        for it in d.get("jsonld_items", []):
            stack = [it]
            while stack:
                x = stack.pop()
                if isinstance(x, dict):
                    types.update(A.schema_types(x)) if "@type" in x else None
                    if "speakable" in x:
                        speakable = True
                    stack.extend(x.values())
                elif isinstance(x, list):
                    stack.extend(x)
        heads = [h["text"] for h in d["headings"]]
        intro = " ".join(b["text"] for b in blocks if b["tag"] == "p")[:600]
        out_pages.append({
            "url": p["url"], "title": p.get("title"), "word_count": d["word_count"],
            "question_headings": len(qa), "qa": qa[:30],
            "lists": d["lists"], "tables": d["tables"], "definition_lists": d["dl"],
            "summary_headings": [h for h in heads if SUMMARY_HEAD.search(h)][:5],
            "definition_sentences": [m.group(0) for m in DEFINITION.finditer(intro)][:3],
            "intro_first_60_words": " ".join(intro.split()[:60]),
            "schema_types": sorted(types), "has_faq_schema": "FAQPage" in types, "has_qapage_schema": "QAPage" in types,
            "has_howto_schema": "HowTo" in types, "has_speakable": speakable,
            "visible_faq_without_schema": len(qa) >= 3 and not ({"FAQPage", "QAPage"} & types),
            "faq_schema_without_visible_questions": ("FAQPage" in types) and len(qa) == 0,
        })
        text = d.get("text", "")
        for m in PHONE.findall(text):
            digits = re.sub(r"\D", "", m)
            if 10 <= len(digits) <= 13:
                phones[digits[-10:]].add(p["url"])
        for m in EMAIL.findall(text):
            if not m.lower().endswith((".png", ".jpg", ".webp")):
                emails[m.lower()].add(p["url"])
    biz = {
        "phones_seen": {k: sorted(v)[:5] for k, v in phones.items()},
        "phone_variants": len(phones),
        "emails_seen": {k: sorted(v)[:5] for k, v in emails.items()},
        "local_business_schema_pages": [x["url"] for x in out_pages if any("LocalBusiness" in t or t.endswith(("Store", "Restaurant")) for t in x["schema_types"])],
    }
    summary = {
        "pages_analysed": len(out_pages),
        "pages_with_question_headings": sum(1 for x in out_pages if x["question_headings"]),
        "question_headings_total": sum(x["question_headings"] for x in out_pages),
        "answers_over_60_words": sum(1 for x in out_pages for q in x["qa"] if "first_answer_block_over_60_words" in q["flags"]),
        "answers_missing": sum(1 for x in out_pages for q in x["qa"] if "no_text_block_after_heading" in q["flags"]),
        "pages_with_lists_or_tables": sum(1 for x in out_pages if x["lists"] or x["tables"]),
        "pages_with_summary_heading": sum(1 for x in out_pages if x["summary_headings"]),
        "visible_faq_without_schema": [x["url"] for x in out_pages if x["visible_faq_without_schema"]],
        "faq_schema_without_visible_questions": [x["url"] for x in out_pages if x["faq_schema_without_visible_questions"]],
        "speakable_pages": [x["url"] for x in out_pages if x["has_speakable"]],
    }
    print(json.dumps({"summary": summary, "business_data": biz, "pages": out_pages}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
