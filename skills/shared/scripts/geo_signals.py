#!/usr/bin/env python3
"""Deterministic generative-engine (GEO) signals from a crawl directory.

Usage: python geo_signals.py --crawl ./crawl > geo_signals.json

Measures:
  - server-rendered text: words present in raw HTML (AI crawlers mostly do not run JavaScript)
  - semantic HTML: main/article/nav/header/footer/time usage
  - citability: statistics, statistics with a nearby source link, outbound citations,
    attribution phrases, visible and machine-readable dates, author identity
  - entity consistency: brand name variants in titles, og:site_name and Organization schema,
    sameAs targets
  - freshness: dateModified / datePublished / Last-Modified / sitemap lastmod ages
  - vague-claim density: superlatives and marketing claims with no number or source nearby
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.parse
from collections import Counter
from difflib import SequenceMatcher

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

STAT = re.compile(r"(\b\d[\d,.]*\s?(%|percent|per cent|x\b|million|billion|crore|lakh|k\b)|[$₹€£]\s?\d[\d,.]*)", re.I)
ATTRIB = re.compile(r"\b(according to|source[s]?:|cited by|reported by|study|survey|report|research (by|from)|data from|as per)\b", re.I)
VAGUE = re.compile(r"\b(leading|best[- ]in[- ]class|world[- ]class|cutting[- ]edge|innovative|state[- ]of[- ]the[- ]art|"
                   r"top[- ]rated|#1|number one|unparalleled|revolutionary|seamless|trusted by (many|thousands)|"
                   r"industry[- ]leading|premier|unmatched|best)\b", re.I)
UPDATED = re.compile(r"\b(updated|last updated|published|posted on|reviewed)\b[:\s]+([A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}|\d{1,2} [A-Z][a-z]{2,8},? \d{4}|\d{4}-\d{2}-\d{2})", re.I)
BYLINE = re.compile(r"\b(by|written by|author:?|reviewed by)\s+([A-Z][a-z]+(?: [A-Z][a-z.]+){1,3})")
AUTH_DOMAINS = ("wikipedia.org", "wikidata.org", "linkedin.com", "crunchbase.com", "github.com", "x.com", "twitter.com",
                "facebook.com", "instagram.com", "youtube.com", "g.co", "google.com/maps", "maps.google", "bloomberg.com",
                "zaubacorp.com", "mca.gov.in", "orcid.org", "scholar.google")


def parse_date(s):
    if not s:
        return None
    s = str(s).strip()
    for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%d", "%a, %d %b %Y %H:%M:%S %Z"):
        try:
            d = dt.datetime.strptime(s.replace("Z", "+0000") if fmt.endswith("%z") else s, fmt)
            return d.date()
        except ValueError:
            continue
    m = re.match(r"(\d{4}-\d{2}-\d{2})", s)
    return dt.date.fromisoformat(m.group(1)) if m else None


def walk(x):
    if isinstance(x, dict):
        yield x
        for v in x.values():
            yield from walk(v)
    elif isinstance(x, list):
        for v in x:
            yield from walk(v)


LEGAL = re.compile(r"\b(private limited|pvt\.?,? ltd\.?|limited|ltd\.?|llp|llc|inc\.?|gmbh)\s*$", re.I)


def looks_like_brand(text: str, name: str) -> bool:
    a, b = (re.sub(r"[\W_]+", "", x.lower()) for x in (text, name))
    if min(len(a), len(b)) < 3:
        return a == b
    return (min(len(a), len(b)) / max(len(a), len(b)) > 0.4 and (a in b or b in a)) or SequenceMatcher(None, a, b).ratio() >= 0.75


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    args = ap.parse_args()
    C = args.crawl
    meta = json.load(open(os.path.join(C, "meta.json"), encoding="utf-8"))
    start = meta["start_url"]
    host = urllib.parse.urlsplit(start).netloc.removeprefix("www.")
    sm_urls = json.load(open(os.path.join(C, "sitemap_urls.json"), encoding="utf-8")) if os.path.exists(os.path.join(C, "sitemap_urls.json")) else {}
    today = dt.date.today()
    pages_out, brand_variants, title_suffixes, same_as, org_names = [], Counter(), Counter(), set(), Counter()
    for p in A.load_jsonl(os.path.join(C, "pages.jsonl")):
        if p["status"] != 200 or "html" not in (p.get("content_type") or "") or p.get("wall") or p["redirect_chain"]:
            continue  # redirected URLs are analysed once, at their final URL
        if "noindex" in (p.get("meta_robots") or "") + (p.get("x_robots_tag") or ""):
            continue
        fp = os.path.join(C, "parsed", p["id"] + ".json")
        if not os.path.exists(fp):
            continue
        d = json.load(open(fp, encoding="utf-8"))
        text = d.get("text", "")
        blocks = [b for b in d["blocks"] if not b["tag"].startswith("h")]
        ext_links = [ln for ln in d["links"] if ln["href"] and not A.same_site(ln["href"], start)]
        ext_hrefs = {ln["href"] for ln in ext_links}
        # statistics and whether the same block holds an outbound link or attribution phrase
        stats, sourced = [], 0
        for b in blocks:
            if STAT.search(b["text"]):
                has_src = bool(ATTRIB.search(b["text"])) or any(ln["text"] and ln["text"] in b["text"] for ln in ext_links)
                sourced += has_src
                if len(stats) < 8:
                    stats.append({"text": b["text"][:200], "sourced": has_src})
        n_stats = sum(1 for b in blocks if STAT.search(b["text"]))
        vague = [m.group(0) for m in VAGUE.finditer(text)]
        # dates and authors from schema, meta and visible text
        sd = {"datePublished": None, "dateModified": None, "author": None}
        for x in walk(d.get("jsonld_items", [])):
            for k in ("datePublished", "dateModified"):
                if x.get(k) and not sd[k]:
                    sd[k] = x[k]
            if x.get("author") and not sd["author"]:
                a = x["author"]
                a = a[0] if isinstance(a, list) and a else a
                sd["author"] = a.get("name") if isinstance(a, dict) else str(a)
            t = A.schema_types(x) if "@type" in x else []
            if any(tt in ("Organization", "Corporation", "LocalBusiness", "NGO", "EducationalOrganization") or tt.endswith("Business") for tt in t):
                if x.get("name"):
                    org_names[str(x["name"]).strip()] += 1
                sa = x.get("sameAs") or []
                same_as.update(sa if isinstance(sa, list) else [sa])
            if "Person" in t:
                sa = x.get("sameAs") or []
                same_as.update(sa if isinstance(sa, list) else [sa])
        vis_date = UPDATED.search(text)
        byline = BYLINE.search(text[:3000])
        meta_author = (d["meta"].get("author") or [None])[0]
        dates = [parse_date(sd["dateModified"]), parse_date(sd["datePublished"]),
                 parse_date((sm_urls.get(p["url"]) or {}).get("lastmod"))]
        newest = max([x for x in dates if x], default=None)
        # brand variants: text after the last separator in <title>, plus og:site_name
        t = p.get("title") or ""
        parts = re.split(r"\s[|\-–—:·]\s", t)
        if len(parts) > 1:
            title_suffixes[parts[-1].strip()] += 1
        for sn in d["meta_props"].get("og:site_name", []):
            brand_variants["og:site_name=" + sn.strip()] += 1
        sem = d.get("semantic_tags", {})
        pages_out.append({
            "url": p["url"], "raw_html_words": d["word_count"], "html_bytes": p.get("html_bytes"),
            "semantic": {k: sem.get(k, 0) for k in ("main", "article", "header", "nav", "footer", "section", "time")},
            "statistics_blocks": n_stats, "statistics_with_source": sourced, "statistic_examples": stats,
            "outbound_links": len(ext_hrefs), "outbound_domains": sorted({urllib.parse.urlsplit(h).netloc for h in ext_hrefs})[:15],
            "attribution_phrases": len(ATTRIB.findall(text)),
            "vague_claims": len(vague), "vague_claim_examples": [m for m, _ in Counter(v.lower() for v in vague).most_common(6)],
            "words_per_vague_claim": round(d["word_count"] / len(vague)) if vague else None,
            "schema_dates": {k: sd[k] for k in ("datePublished", "dateModified")}, "visible_date": vis_date.group(0) if vis_date else None,
            "last_modified_header": p.get("last_modified") or None,
            "newest_date": newest.isoformat() if newest else None,
            "age_days": (today - newest).days if newest else None,
            "author": {"schema": sd["author"], "meta": meta_author, "byline": byline.group(0) if byline else None,
                       "rel_author": d.get("author_links", [])[:2]},
        })
    sa_list = sorted(s for s in same_as if isinstance(s, str))
    summary = {
        "pages_analysed": len(pages_out),
        "low_raw_text_pages": [x["url"] for x in pages_out if x["raw_html_words"] < 100],
        "pages_without_main_or_article": [x["url"] for x in pages_out if not (x["semantic"]["main"] or x["semantic"]["article"])],
        "statistics_blocks": sum(x["statistics_blocks"] for x in pages_out),
        "statistics_with_source": sum(x["statistics_with_source"] for x in pages_out),
        "pages_without_any_date": [x["url"] for x in pages_out if not (x["schema_dates"]["dateModified"] or x["schema_dates"]["datePublished"] or x["visible_date"])],
        "pages_older_than_2y": [x["url"] for x in pages_out if x["age_days"] and x["age_days"] > 730],
        "pages_without_author_signal": [x["url"] for x in pages_out if not any(x["author"][k] for k in ("schema", "meta", "byline", "rel_author"))],
        "high_vague_claim_pages": [{"url": x["url"], "vague": x["vague_claims"], "examples": x["vague_claim_examples"]}
                                   for x in pages_out if x["words_per_vague_claim"] and x["words_per_vague_claim"] < 150][:30],
    }
    # a title suffix is a brand spelling only when it resembles the domain or a declared name;
    # otherwise it is the page's topic ("AccelSmith | Automation consulting")
    known = [host.split(".")[0]] + list(org_names) + [k.removeprefix("og:site_name=") for k in brand_variants]
    for t, n in title_suffixes.items():
        if any(looks_like_brand(t, k) for k in known):
            brand_variants[t] += n
    # spellings of this site's own name; a parent company or sister brand in the markup is another name, not a variant
    seen = {LEGAL.sub("", k.removeprefix("og:site_name=")).strip(" ,.") for k in [*brand_variants, *org_names]}
    own = sorted(x for x in seen if looks_like_brand(x, host.split(".")[0]))
    entity = {
        "brand_spellings": own or sorted(seen),
        "site_host": host,
        "title_brand_suffixes_and_site_names": dict(brand_variants.most_common(15)),
        "organization_schema_names": dict(org_names),
        "sameAs": sa_list,
        "sameAs_authoritative": [s for s in sa_list if any(a in s for a in AUTH_DOMAINS)],
        "has_about_page": any(re.search(r"/(about|about-us|company|who-we-are)(\.\w{2,5})?(/|\?|$)", x["url"]) for x in pages_out),
        "has_contact_page": any(re.search(r"/(contact|contact-us)(\.\w{2,5})?(/|\?|$)", x["url"]) for x in pages_out),
    }
    print(json.dumps({"summary": summary, "entity": entity, "pages": pages_out}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
