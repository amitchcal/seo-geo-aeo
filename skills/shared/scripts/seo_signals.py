#!/usr/bin/env python3
"""Deterministic SEO signals from a crawl directory. The model turns these into findings.

Usage: python seo_signals.py --crawl ./crawl [--keywords "kw one" "kw two"] > seo_signals.json

Every list item carries the URL and the raw value seen, so it can be quoted as evidence.
Thresholds are conventions, not search-engine rules; the SKILL says how to word them.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import urllib.parse
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

TITLE_MIN, TITLE_MAX = 30, 60
DESC_MIN, DESC_MAX = 70, 160
THIN_WORDS = 200
HTML_HEAVY_BYTES = 500_000
GENERIC_ANCHORS = {"click here", "here", "read more", "more", "learn more", "this", "link", "details"}
SOFT404 = re.compile(r"(page not found|404|not be found|doesn.t exist)", re.I)


def shingles(text: str, k: int = 5) -> set:
    w = re.findall(r"\w+", text.lower())
    return {hashlib.md5(" ".join(w[i:i + k]).encode()).hexdigest()[:12] for i in range(max(0, len(w) - k + 1))}


def is_noindex(rec: dict) -> bool:
    return "noindex" in (rec.get("meta_robots") or "").lower() or "noindex" in (rec.get("x_robots_tag") or "").lower()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    ap.add_argument("--keywords", nargs="*", default=[])
    args = ap.parse_args()
    C = args.crawl
    meta = json.load(open(os.path.join(C, "meta.json"), encoding="utf-8"))
    pages = A.load_jsonl(os.path.join(C, "pages.jsonl"))
    inlinks = json.load(open(os.path.join(C, "inlinks.json"), encoding="utf-8")) if os.path.exists(os.path.join(C, "inlinks.json")) else {}
    sm_urls = json.load(open(os.path.join(C, "sitemap_urls.json"), encoding="utf-8")) if os.path.exists(os.path.join(C, "sitemap_urls.json")) else {}
    parsed = {}
    for p in pages:
        fp = os.path.join(C, "parsed", p["id"] + ".json")
        if os.path.exists(fp):
            parsed[p["url"]] = json.load(open(fp, encoding="utf-8"))
    by_url = {p["url"]: p for p in pages}
    by_final = {p["final_url"]: p for p in pages}
    start = meta["start_url"]
    html_ok = [p for p in pages if p["status"] == 200 and "html" in (p.get("content_type") or "") and not p.get("wall")]
    indexable = [p for p in html_ok if not is_noindex(p) and p["final_url"] == p["url"]]
    S: dict = {"crawl": {k: meta.get(k) for k in ("start_url", "pages_fetched", "max_pages", "stopped_reason",
                                                    "not_crawled_due_to_cap")},
               "counts": {"pages": len(pages), "html_200": len(html_ok), "indexable": len(indexable)}}
    S["crawl"]["blocked_by_robots"] = meta.get("blocked_by_robots", [])[:50]
    S["crawl"]["walls"] = meta.get("walls", [])
    S["crawl"]["rate_limited"] = meta.get("rate_limited", [])
    S["crawl"]["fetch_errors"] = meta.get("errors", [])

    # --- status codes and redirects
    S["status_non_200"] = [{"url": p["url"], "status": p["status"], "inlinks_sample": inlinks.get(p["url"], [])[:3]}
                           for p in pages if p["status"] != 200 and not p["redirect_chain"]]
    S["redirect_chains"] = [{"url": p["url"], "hops": len(p["redirect_chain"]),
                             "chain": [f'{h["status"]} {h["url"]}' for h in p["redirect_chain"]] + [f'{p["status"]} {p["final_url"]}']}
                            for p in pages if len(p["redirect_chain"]) >= 2]
    S["temporary_redirects"] = [{"url": p["url"], "status": p["redirect_chain"][0]["status"], "to": p["final_url"]}
                                for p in pages if p["redirect_chain"] and p["redirect_chain"][0]["status"] in (302, 307)]
    S["internal_links_to_redirects"] = [{"target": p["url"], "final": p["final_url"], "linked_from": inlinks.get(p["url"], [])[:5]}
                                        for p in pages if p["redirect_chain"] and inlinks.get(p["url"])]
    S["broken_internal_links"] = [{"target": p["url"], "status": p["status"] or p.get("error"), "linked_from": inlinks.get(p["url"], [])[:5]}
                                  for p in pages if (p["status"] is None or p["status"] >= 400) and inlinks.get(p["url"])]
    S["meta_refresh"] = [{"url": u, "content": d["meta"].get("http-equiv-refresh")} for u, d in parsed.items()
                         if d["meta"].get("http-equiv-refresh")]
    S["soft_404_suspects"] = [{"url": p["url"], "title": p.get("title")} for p in html_ok
                              if SOFT404.search(p.get("title") or "") and p["url"] != start]

    # --- canonicals
    can = []
    for p in html_ok:
        c = p.get("canonical") or []
        issue = None
        if not c:
            issue = "missing"
        elif len(set(c)) > 1:
            issue = "multiple_conflicting"
        else:
            tgt = c[0]
            if tgt and not A.same_site(tgt, start):
                issue = "cross_domain"
            elif tgt and tgt in by_url and (by_url[tgt]["status"] != 200 or by_url[tgt]["redirect_chain"]):
                issue = f"points_to_non_200 ({by_url[tgt]['status']}, redirects={len(by_url[tgt]['redirect_chain'])})"
            elif tgt and tgt in by_url and is_noindex(by_url[tgt]):
                issue = "points_to_noindex"
            elif tgt and tgt != p["final_url"]:
                issue = "canonicalised_elsewhere"
        if issue:
            can.append({"url": p["url"], "issue": issue, "canonical": c})
    S["canonical_issues"] = can

    # --- noindex
    S["noindex_pages"] = [{"url": p["url"], "meta_robots": p.get("meta_robots"), "x_robots_tag": p.get("x_robots_tag"),
                           "inlinks": len(inlinks.get(p["url"], [])), "in_sitemap": p.get("in_sitemap")}
                          for p in html_ok if is_noindex(p)]

    # --- sitemap
    sm_meta = meta.get("sitemaps", {})
    sm_issues = []
    for u in sm_urls:
        nu = A.normalize_url(u)
        p = by_url.get(nu)
        if not p:
            continue
        if p["status"] != 200 or p["redirect_chain"]:
            sm_issues.append({"url": u, "issue": f"status {p['status']} / {len(p['redirect_chain'])} redirects"})
        elif is_noindex(p):
            sm_issues.append({"url": u, "issue": "noindex page listed in sitemap"})
        elif p.get("canonical") and p["canonical"][0] and p["canonical"][0] != p["final_url"]:
            sm_issues.append({"url": u, "issue": f"non-canonical URL listed (canonical {p['canonical'][0]})"})
    sm_norm = {A.normalize_url(u) for u in sm_urls}
    S["sitemap"] = {"declared_in_robots": sm_meta.get("declared_in_robots"), "fetched": sm_meta.get("fetched"),
                    "url_count": sm_meta.get("url_count"), "not_fetched": sm_meta.get("not_fetched"),
                    "listed_url_issues": sm_issues,
                    "indexable_not_in_sitemap": [p["url"] for p in indexable if p["url"] not in sm_norm][:100],
                    "lastmod_missing": sum(1 for v in sm_urls.values() if not v.get("lastmod")),
                    "sitemap_urls_not_crawled": len([u for u in sm_norm if u not in by_url])}

    # --- orphans (in sitemap, crawled, no internal links found)
    S["orphan_pages"] = [p["url"] for p in html_ok if p["url"] in sm_norm and not inlinks.get(p["url"]) and p["url"] != start]

    # --- duplicates
    groups = defaultdict(list)
    sh = {}
    for p in indexable:
        d = parsed.get(p["url"])
        if not d:
            continue
        groups[hashlib.md5(d["text"].encode()).hexdigest()].append(p["url"])
        if d["word_count"] >= 50:
            sh[p["url"]] = shingles(d["text"])
    S["duplicate_exact"] = [g for g in groups.values() if len(g) > 1]
    near, urls = [], list(sh)
    for i in range(len(urls)):
        for j in range(i + 1, len(urls)):
            a, b = sh[urls[i]], sh[urls[j]]
            if a and b:
                jac = len(a & b) / len(a | b)
                if jac >= 0.85:
                    near.append({"a": urls[i], "b": urls[j], "similarity": round(jac, 2)})
    S["duplicate_near"] = [n for n in near if not any(n["a"] in g and n["b"] in g for g in S["duplicate_exact"])][:100]

    # --- titles and descriptions
    t_groups, d_groups = defaultdict(list), defaultdict(list)
    t_issues, d_issues = [], []
    for p in indexable:
        t, d = (p.get("title") or "").strip(), (p.get("meta_description") or "").strip()
        if not t:
            t_issues.append({"url": p["url"], "issue": "missing"})
        else:
            t_groups[t].append(p["url"])
            if len(t) < TITLE_MIN or len(t) > TITLE_MAX:
                t_issues.append({"url": p["url"], "issue": "length", "chars": len(t), "title": t})
        if not d:
            d_issues.append({"url": p["url"], "issue": "missing"})
        else:
            d_groups[d].append(p["url"])
            if len(d) < DESC_MIN or len(d) > DESC_MAX:
                d_issues.append({"url": p["url"], "issue": "length", "chars": len(d), "description": d})
    S["titles"] = {"issues": t_issues, "duplicates": [{"title": k, "urls": v} for k, v in t_groups.items() if len(v) > 1]}
    S["meta_descriptions"] = {"issues": d_issues, "duplicates": [{"description": k[:160], "urls": v} for k, v in d_groups.items() if len(v) > 1]}

    # --- headings, alt text, lang, viewport, OG/Twitter, render-blocking, mixed content, links
    head_issues, alt_issues, lang_missing, vp_issues, og_issues, rb, mixed, anchors, weight, js_suspects = ([] for _ in range(10))
    for p in indexable:
        d = parsed.get(p["url"])
        if not d:
            continue
        hs = d["headings"]
        h1 = [h for h in hs if h["level"] == 1]
        prob = []
        if not h1:
            prob.append("no_h1")
        if len(h1) > 1:
            prob.append(f"multiple_h1 ({len(h1)})")
        prev = 0
        for h in hs:
            if prev and h["level"] > prev + 1:
                prob.append(f"skipped_level h{prev}->h{h['level']} at '{h['text'][:60]}'")
                break
            prev = h["level"]
        if any(not h["text"] for h in hs):
            prob.append("empty_heading")
        if prob:
            head_issues.append({"url": p["url"], "issues": prob, "outline": [f"h{h['level']}: {h['text'][:70]}" for h in hs[:15]]})
        miss = [i["src"] for i in d["images"] if i["alt"] is None]
        if miss:
            alt_issues.append({"url": p["url"], "missing_alt": len(miss), "of": len(d["images"]), "examples": miss[:5]})
        if not d.get("lang"):
            lang_missing.append(p["url"])
        vp = d.get("viewport") or ""
        if "width=device-width" not in vp.replace(" ", "") or re.search(r"user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b", vp):
            vp_issues.append({"url": p["url"], "viewport": vp or None})
        props = d["meta_props"]
        names = d["meta"]
        missing = [k for k in ("og:title", "og:description", "og:image", "og:url", "og:type") if k not in props]
        if "twitter:card" not in names and "twitter:card" not in props:
            missing.append("twitter:card")
        if missing:
            og_issues.append({"url": p["url"], "missing": missing})
        blocking_js = [s["src"] or "(inline)" for s in d["head_scripts"] if not (s["async"] or s["defer"] or s["module"])]
        blocking_css = [s["href"] for s in d["head_styles"] if s["media"] not in ("print",)]
        if blocking_js or len(blocking_css) > 3:
            rb.append({"url": p["url"], "sync_head_scripts": blocking_js[:10], "head_stylesheets": len(blocking_css)})
        if p["final_url"].startswith("https://"):
            insecure = sorted({r["url"] for r in d["resources"] if r["url"].startswith("http://") and r["tag"] != "link"})
            if insecure:
                mixed.append({"url": p["url"], "insecure_resources": insecure[:10]})
        gen = [ln for ln in d["links"] if ln["href"] and A.same_site(ln["href"], start) and ln["text"].lower().strip() in GENERIC_ANCHORS]
        empty = [ln["href"] for ln in d["links"] if ln["href"] and A.same_site(ln["href"], start) and not ln["text"].strip()]
        if gen or len(empty) > 5:
            anchors.append({"url": p["url"], "generic_anchor_examples": [f'"{g["text"]}" -> {g["href"]}' for g in gen[:5]],
                            "empty_anchor_links": len(empty)})
        if (p.get("html_bytes") or 0) > HTML_HEAVY_BYTES:
            weight.append({"url": p["url"], "html_bytes": p["html_bytes"], "resources": len(d["resources"])})
        html_path = os.path.join(C, "html", p["id"] + ".html")
        raw = open(html_path, encoding="utf-8").read() if os.path.exists(html_path) else ""
        if d["word_count"] < 80 and (d["body_scripts"] + len(d["head_scripts"])) >= 3 or re.search(
                r'<div id="(root|app|__next|__nuxt)"[^>]*>\s*</div>', raw):
            js_suspects.append({"url": p["url"], "raw_html_words": d["word_count"], "scripts": d["body_scripts"] + len(d["head_scripts"])})
    S["headings"] = head_issues
    S["image_alt"] = alt_issues
    S["html_lang_missing"] = lang_missing
    S["viewport_issues"] = vp_issues
    S["social_tags_missing"] = og_issues
    S["render_blocking"] = rb
    S["mixed_content"] = mixed
    S["anchor_text"] = anchors
    S["heavy_html"] = weight
    S["js_dependent_suspects"] = js_suspects
    S["http_pages"] = [p["url"] for p in html_ok if p["final_url"].startswith("http://")]
    home = by_url.get(start) or {}
    S["hsts"] = {"url": start, "header": home.get("hsts") or None}
    S["low_inlink_pages"] = [{"url": p["url"], "inlinks": len(inlinks.get(p["url"], []))} for p in indexable
                             if 0 < len(inlinks.get(p["url"], [])) < 2 and p["url"] != start][:100]
    S["thin_pages"] = [{"url": p["url"], "words": p.get("word_count")} for p in indexable if (p.get("word_count") or 0) < THIN_WORDS]

    # --- URL structure
    u_issues = []
    for p in indexable:
        path = urllib.parse.urlsplit(p["url"]).path
        q = urllib.parse.urlsplit(p["url"]).query
        prob = []
        if re.search(r"[A-Z]", path):
            prob.append("uppercase")
        if "_" in path:
            prob.append("underscores")
        if len(p["url"]) > 115:
            prob.append(f"long ({len(p['url'])} chars)")
        if q and len(urllib.parse.parse_qs(q)) >= 3:
            prob.append("3+ query parameters")
        if re.search(r"(sessionid|sid=|phpsessid|jsessionid)", p["url"], re.I):
            prob.append("session id in URL")
        if prob:
            u_issues.append({"url": p["url"], "issues": prob})
    slash = [u for u in by_url if u.endswith("/") and u.rstrip("/") in by_url and by_url[u.rstrip("/")]["status"] == 200
             and not by_url[u.rstrip("/")]["redirect_chain"] and u.count("/") > 3]
    S["url_structure"] = {"issues": u_issues, "trailing_slash_duplicates": slash}

    # --- hreflang
    hl = {u: d["hreflang"] for u, d in parsed.items() if d["hreflang"]}
    h_issues = []
    for u, alts in hl.items():
        codes = [a["hreflang"].lower() for a in alts]
        if "x-default" not in codes:
            h_issues.append({"url": u, "issue": "no x-default"})
        if u not in [a["href"] for a in alts] and by_url.get(u, {}).get("final_url") not in [a["href"] for a in alts]:
            h_issues.append({"url": u, "issue": "no self-reference"})
        for a in alts:
            if a["hreflang"].lower() != "x-default" and not re.match(r"^[a-z]{2,3}(-[a-z0-9]{2,4})?$", a["hreflang"].lower()):
                h_issues.append({"url": u, "issue": f"invalid code '{a['hreflang']}'"})
            tgt = a["href"]
            if tgt in hl and u not in [x["href"] for x in hl[tgt]]:
                h_issues.append({"url": u, "issue": f"not reciprocated by {tgt}"})
    S["hreflang"] = {"pages_with_hreflang": len(hl), "issues": h_issues[:200]}

    # --- keyword alignment (only when keywords supplied)
    if args.keywords:
        ka = []
        for kw in args.keywords:
            k = kw.lower()
            hits = []
            for p in indexable:
                d = parsed.get(p["url"])
                if not d:
                    continue
                in_title = k in (p.get("title") or "").lower()
                in_h1 = any(k in h.lower() for h in p.get("h1") or [])
                n = d["text"].lower().count(k)
                if in_title or in_h1 or n:
                    hits.append({"url": p["url"], "in_title": in_title, "in_h1": in_h1, "body_mentions": n})
            hits.sort(key=lambda h: (h["in_title"], h["in_h1"], h["body_mentions"]), reverse=True)
            ka.append({"keyword": kw, "pages_mentioning": len(hits), "top": hits[:5],
                       "pages_targeting_in_title": sum(1 for h in hits if h["in_title"])})
        S["keyword_alignment"] = ka
    else:
        S["keyword_alignment"] = None
    print(json.dumps(S, indent=2, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
