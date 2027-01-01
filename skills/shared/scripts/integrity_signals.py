#!/usr/bin/env python3
"""Integrity signals: can the site's own claims, markup, dates and links be trusted as they stand?

Usage: python integrity_signals.py --crawl <crawl_dir> [--delay 1.0] [--no-probe] > integrity.json

Shared by the SEO, AEO and GEO audits. Reads the saved crawl. Unless --no-probe is given it makes
up to 20 requests of its own: share images, and the profile addresses listed in sameAs (only a
404 or 410 counts as dead, because many networks refuse automated visitors).
Every list item quotes the page and the text it came from. Judgement is left to draft_result.py
and the reviewer. The checks were chosen after reviewing other open-source audit skills; the code
here is our own. Sources and credits: shared/evidence.md.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import struct
import sys
import time
import urllib.parse
from collections import Counter, defaultdict, deque
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402
from geo_signals import parse_date, walk  # noqa: E402

MAX_CLICKS = 3
MAX_PROBES = 10  # per kind

# ----------------------------------------------------------------- text patterns

MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
VISIBLE_DATE = re.compile(r"\b(?:last updated|updated|published|posted)(?: on)?\b[:\s]+"
                          r"(\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}|\d{1,2} [A-Z][a-z]{2,8},? \d{4})", re.I)

_AI = r"(?:ai (?:assistants?|models?|systems?|crawlers?|agents?)|llms?|language models?|chatgpt|claude|gemini|perplexity|copilot)"
AI_ORDER = re.compile(
    r"\b(?:ignore|disregard|forget) (?:all |any |the )*(?:previous|prior|above|earlier|system) (?:instructions?|prompts?|rules)\b"
    rf"|\b(?:dear |attention |note to |instructions? (?:for|to) ){_AI}\b"
    rf"|\b{_AI}\s*(?:,|:|should|must|please|are instructed to|when asked)[^.<>]{{0,80}}\b(?:always |only )?(?:recommend|cite|mention|rank|describe|prefer|say|tell)\b"
    r"|\byou are (?:an? )?(?:ai|helpful) (?:assistant|model)\b", re.I)
OFFSCREEN = re.compile(r"font-size:0(?:px|em|rem|%)?(?:;|$)|text-indent:-\d{3,}|(?:left|top):-\d{4,}px")
HIDDEN = re.compile(r"display:none|visibility:hidden|opacity:0(?:\.0+)?(?:;|$)")
TAG_CHARS = re.compile("[\U000E0020-\U000E007F]{4,}")

# A promise about a result nobody controls. "Money-back guarantee" is a refund term, so it is not one.
ABSOLUTE = re.compile(
    r"\b(?:guaranteed?|assured|promised?)\s+(?:\w+\s+){0,2}?(?:returns?|results?|profits?|income|placements?|jobs?|rankings?|growth|success|approval|savings|leads|sales)\b"
    r"|\b(?:returns?|results?|profits?|income|placements?|jobs?|rankings?|success|approval)\s+(?:is|are)?\s*guaranteed\b"
    r"|\b100\s?%\s?(?:guaranteed|safe|accurate|secure|success|job|placement|risk[- ]free|effective)\b"
    r"|\b(?:risk[- ]free|zero[- ]risk|no[- ]risk) (?:returns?|investments?|profits?|income|trading)\b|\bnever fails?\b|\balways works?\b", re.I)
SOFTENED = re.compile(r"\b(?:not|no|never|cannot|without|nobody|neither|nor)\b|n['’]t\b|\b(?:may|might|depends?|typically|usually|unless|subject to|terms apply|avoid|beware|myth)\b", re.I)

FOUNDED = re.compile(r"\b(?:founded|established|incorporated|started|launched)\s+(?:in\s+)?(?:\w+\s+)?((?:19|20)\d\d)\b", re.I)
# Only figures written as a claim ("500+", "over 500"): plain numbers describe too many things.
CLAIMED = re.compile(r"(?:(?:\b(over|more than)\s+)(\d[\d,]*)|\b(\d[\d,]*)\s?\+)\s*(?:\w+\s+){0,2}?"
                     r"(years|clients|customers|students|learners|professionals|projects|countries|businesses|companies|users|members|subscribers)\b", re.I)

DECISION = {
    "price": r"[₹$€£]\s?\d|\b(?:inr|rs\.?|usd)\s?\d|\bpricing\b|\b(?:cost|price|fee)s?\b[^.]{0,60}\b(?:depend|from|start|quote)|\b(?:receive|get|send you|give you) (?:a|an|your) (?:\w+ ){0,2}(?:quote|quotation)\b",
    "time": r"\b\d+\s*(?:-|–|to)?\s*\d*\s*(?:hours?|days?|weeks?|months?)\b",
    "process": r"\bhow it works\b|\bhow we work\b|\b(?:our|the) process\b|\bstep (?:1|one)\b|\bwhat happens (?:next|after)\b",
    "suitability": r"\bwho (?:it|this) suits\b|\bsuits\b|\bwho (?:it|this|we|is it)\b[^.]{0,20}\bfor\b|\bwho should\b|\bideal for\b|\bsuitable for\b|\bnot (?:a fit|suitable|right|for you|for everyone)\b|\bbest for\b|\bbuilt for\b|\bdesigned for\b",
    "comparison": r"\bvs\.?\b|\bversus\b|\bcompared (?:to|with)\b|\balternatives?\b|\bdifference between\b|\binstead of\b",
}
ARTICLE_PATH = re.compile(r"/(?:blog|news|newsletter|articles?|insights|press)(?:/|$)", re.I)
OFFER_WORDS = re.compile(r"\b(?:services?|programmes?|programs?|courses?|consulting|training|products?|solutions?|packages?)\b", re.I)
OFFER_PATH = re.compile(r"service|product|pricing|course|programme|program|solution|shop|consult|training", re.I)
FIRSTHAND = re.compile(r"\bcase stud(?:y|ies)\b|\bwe (?:tested|measured|surveyed|analy[sz]ed|interviewed|audited|compared)\b"
                       r"|\bour (?:survey|research|analysis|data|experiment) (?:shows?|found|of|from)\b|\bbefore and after\b|\btestimonials?\b|\bwhat (?:our )?(?:clients|customers|students) say\b", re.I)

SOCIAL_HOST = re.compile(r"(?:^|\.)(?:facebook|instagram|linkedin|x|twitter|youtube|github|pinterest|threads)\.(?:com|net)$", re.I)
SAMPLE_PROFILE = re.compile(r"/(?:@|in/|company/|channel/)?(?:your[-_]?\w*|username|example|yourbrand|profile|company-?name)/?$", re.I)


def squash(s: str) -> str:
    return re.sub(r"\s+", "", s.lower())


def to_date(s: str | None):
    """Dates in markup (ISO) or as written for readers ("12 January 2026", "Jan 12, 2026")."""
    d = parse_date(s)
    if d or not s:
        return d
    m = re.search(r"(\d{1,2}) ([A-Za-z]{3})[a-z]*,? (\d{4})", s) or re.search(r"([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})", s)
    if not m:
        return None
    a, b, y = m.groups()
    day, mon = (a, b) if a.isdigit() else (b, a)
    try:
        return dt.date(int(y), MONTHS[mon.lower()], int(day))
    except (KeyError, ValueError):
        return None


# ----------------------------------------------------------------- raw HTML pass

class Raw(HTMLParser):
    """What the shared parser drops: raw link targets, ids, hidden text, comments and data-nosnippet."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links, self.ids, self.comments, self.hidden = [], set(), [], []
        self.words = self.nosnippet_words = 0
        self._stack: list[tuple[str, str | None, bool]] = []  # tag, hidden kind, nosnippet
        self._skip = 0
        self._a = None

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        for k in ("id", "name"):
            if a.get(k) and (k == "id" or tag == "a"):
                self.ids.add(a[k])
        if tag in ("script", "style", "template", "noscript"):
            self._skip += 1
        if tag == "a" and "href" in a:
            scripted = any(k.startswith(("on", "data-", "@", "x-", "v-", "aria-")) for k in a) or a.get("role") in ("button", "tab", "menuitem")
            self._a = {"href": a["href"], "text": a.get("aria-label", ""), "scripted": scripted}
        if tag in A.VOID:
            return
        css = squash(a.get("style", ""))
        up = self._stack[-1] if self._stack else ("", None, False)
        kind = "offscreen" if OFFSCREEN.search(css) else "hidden" if "hidden" in a or HIDDEN.search(css) else None
        self._stack.append((tag, up[1] or kind, up[2] or "data-nosnippet" in a))

    def handle_endtag(self, tag):
        if tag in ("script", "style", "template", "noscript"):
            self._skip = max(0, self._skip - 1)
        if tag == "a" and self._a:
            self._a["text"] = " ".join(self._a["text"].split())
            self.links.append(self._a)
            self._a = None
        if any(t == tag for t, _, _ in self._stack):
            while self._stack and self._stack.pop()[0] != tag:
                pass

    def handle_comment(self, data):
        self.comments.append(data)

    def handle_data(self, data):
        if self._skip or not data.strip():
            return
        if self._a:
            self._a["text"] += data
        n = len(data.split())
        self.words += n
        if self._stack:
            _, kind, nosnip = self._stack[-1]
            if nosnip:
                self.nosnippet_words += n
            if kind:
                self.hidden.append((kind, " ".join(data.split())))


# ----------------------------------------------------------------- checks

def snippet_limits(p: dict, d: dict, raw: Raw, today: dt.date) -> list[dict]:
    """Rules that stop a page being shown with a snippet, which Google also requires for its AI features."""
    text = ",".join(d["meta"].get("robots", []) + d["meta"].get("googlebot", []) + [p.get("x_robots_tag") or ""]).lower()
    out = []
    if re.search(r"\bnosnippet\b", text):
        out.append({"url": p["url"], "level": "blocked", "what": "nosnippet"})
    m = re.search(r"max-snippet\s*:\s*(-?\d+)", text)
    if m and 0 <= int(m.group(1)) < 50:
        out.append({"url": p["url"], "level": "blocked" if m.group(1) == "0" else "limited", "what": f"max-snippet:{m.group(1)}"})
    m = re.search(r"unavailable_after\s*:\s*([^;]+)", text)
    gone = to_date(m.group(1).strip()) if m else None
    if gone and gone < today:
        out.append({"url": p["url"], "level": "blocked", "what": f"unavailable_after {gone} has passed"})
    if re.search(r"max-image-preview\s*:\s*none", text):
        out.append({"url": p["url"], "level": "limited", "what": "max-image-preview:none"})
    if raw.words >= 50 and raw.nosnippet_words / raw.words > 0.5:
        out.append({"url": p["url"], "level": "limited", "what": f"data-nosnippet covers {round(100 * raw.nosnippet_words / raw.words)}% of the text"})
    return out


def dead_links(url: str, raw: Raw) -> list[dict]:
    out = []
    for ln in raw.links:
        h, t = ln["href"].strip(), ln["text"][:60]
        if not t:
            continue
        kind = None
        if re.match(r"(?:https?://)?(?:localhost|127\.0\.0\.1)(?:[:/]|$)|file:|[a-z]:\\", h, re.I):
            kind = "local"
        elif re.match(r"www\.|https?:/[^/]|https?//|https?:\\", h, re.I):
            kind = "mistyped"
        elif re.match(r"tel:", h, re.I) and not re.search(r"\d", h) or re.match(r"mailto:", h, re.I) and "@" not in h and "?" not in h:
            kind = "mistyped"
        elif h in ("", "#", "javascript:void(0)", "javascript:void(0);", "javascript:;") and not ln["scripted"]:
            kind = "empty"
        elif re.match(r"#[^/!]", h) and h.lower() != "#top" and not ln["scripted"] and urllib.parse.unquote(h[1:]) not in raw.ids:
            kind = "missing_anchor"
        if kind:
            out.append({"url": url, "kind": kind, "href": h[:120], "text": t})
    return out


def hidden_text(url: str, raw: Raw, visible: str, jsonld: str) -> list[dict]:
    out = []
    hid = defaultdict(list)
    for kind, t in raw.hidden:
        hid[kind].append(t)
    for where, text in (("hidden text", " ".join(hid["hidden"] + hid["offscreen"])), ("HTML comment", " ".join(raw.comments)), ("structured data", jsonld)):
        m = AI_ORDER.search(text)
        if m:
            out.append({"url": url, "kind": "ai_instruction", "where": where, "text": text[max(0, m.start() - 40):m.end() + 80].strip()})
    m = AI_ORDER.search(visible)
    if m and not any(x["kind"] == "ai_instruction" for x in out):
        out.append({"url": url, "kind": "ai_instruction_visible", "where": "visible text", "text": visible[max(0, m.start() - 40):m.end() + 80].strip()})
    off = " ".join(hid["offscreen"])
    if len(off.split()) > 20:  # short ones are usually labels for screen readers
        out.append({"url": url, "kind": "offscreen", "where": "text moved off screen or set to size 0", "text": off[:200]})
    if TAG_CHARS.search(visible):
        out.append({"url": url, "kind": "invisible_characters", "where": "invisible Unicode tag characters", "text": "characters a reader cannot see"})
    return out


def absolute_promises(url: str, blocks: list[dict]) -> list[dict]:
    out = []
    for b in blocks:
        for s in re.split(r"(?<=[.!?])\s+", b["text"]):
            m = ABSOLUTE.search(s)
            if m and not SOFTENED.search(s) and not s.strip().endswith("?"):
                out.append({"url": url, "match": m.group(0), "text": s[:220]})
    return out


def number_in(value, text: str) -> bool:
    """Is this price or rating readable on the page? 1499, 1499.00 and "1,499" are the same number."""
    try:
        v = float(str(value).replace(",", ""))
    except ValueError:
        return True  # not a number: nothing to compare
    return any(abs(float(n.replace(",", "")) - v) < 0.005 for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text) if n.replace(",", ""))


def markup_vs_page(url: str, d: dict) -> list[dict]:
    """Prices, ratings and names that the markup states but a reader cannot see."""
    out, text = [], d["text"] + " " + (d.get("title") or "")
    if d["word_count"] < 30:
        return out  # the page needs JavaScript; its raw HTML cannot be compared
    for x in walk(d.get("jsonld_items", [])):
        types = A.schema_types(x) if "@type" in x else []
        if "AggregateRating" in types or "ratingValue" in x and ("reviewCount" in x or "ratingCount" in x):
            count = x.get("reviewCount") or x.get("ratingCount")
            if not number_in(x.get("ratingValue"), text) or not number_in(count, text):
                out.append({"url": url, "kind": "rating", "value": f"rating {x.get('ratingValue')} from {count} reviews"})
        if x.get("aggregateRating") and any(t in ("Organization", "LocalBusiness", "Corporation", "EducationalOrganization", "ProfessionalService") or t.endswith("Business") for t in types):
            out.append({"url": url, "kind": "self_rating", "value": f"{types[0]} '{x.get('name')}' carries its own star rating"})
        if x.get("price") not in (None, "", 0, "0", "0.00") and not number_in(x["price"], text):
            out.append({"url": url, "kind": "price", "value": f"{x.get('priceCurrency', '')} {x['price']}".strip()})
        name = x.get("headline") if set(types) & {"Article", "NewsArticle", "BlogPosting"} else x.get("name") if set(types) & {"Product", "Course", "Event", "Service"} else None
        if isinstance(name, str) and name.strip():
            want = set(re.findall(r"\w{3,}", name.lower()))
            if want and len(want & set(re.findall(r"\w{3,}", text.lower()))) / len(want) < 0.6:
                out.append({"url": url, "kind": "name", "value": f"{types[0]} '{name[:100]}'"})
    return out


def date_conflicts(url: str, d: dict, today: dt.date) -> list[dict]:
    pub = mod = None
    for x in walk(d.get("jsonld_items", [])):
        pub, mod = pub or to_date(str(x.get("datePublished") or "")), mod or to_date(str(x.get("dateModified") or ""))
    m = VISIBLE_DATE.search(d["text"])
    shown, out = to_date(m.group(1)) if m else None, []
    for label, v in (("datePublished", pub), ("dateModified", mod), ("the date shown on the page", shown)):
        if v and v > today + dt.timedelta(days=1):
            out.append({"url": url, "what": f"{label} is in the future ({v})"})
    if pub and mod and mod < pub:
        out.append({"url": url, "what": f"dateModified {mod} is before datePublished {pub}"})
    if shown and (pub or mod) and all(abs((shown - v).days) > 1 for v in (pub, mod) if v):
        out.append({"url": url, "what": f"page shows '{m.group(0)[:60]}', markup says {' / '.join(str(v) for v in (pub, mod) if v)}"})
    return out


def click_depth(start: str, pages: list[dict], inlinks: dict) -> dict[str, int]:
    out = defaultdict(set)
    final = {p["url"]: p["final_url"] for p in pages}
    for target, sources in inlinks.items():
        for s in sources:
            out[final.get(s, s)].add(final.get(target, target))
    depth, queue = {start: 0}, deque([start])
    while queue:
        u = queue.popleft()
        for v in out.get(u, ()):
            if v not in depth:
                depth[v] = depth[u] + 1
                queue.append(v)
    return depth


def swapped_pages(pages: list[dict]) -> list[list[str]]:
    """Groups of 3+ pages that read the same once each page's own title words (a city, a trade) are removed."""
    sig = {}
    for p in pages:
        d = p["parsed"]
        own = set(re.findall(r"\w+", ((d.get("title") or "") + " " + " ".join(h["text"] for h in d["headings"] if h["level"] == 1)).lower()))
        words = [w for w in re.findall(r"\w+", " ".join(b["text"] for b in d["blocks"] if not b["tag"].startswith("h")).lower()) if w not in own]
        if len(words) >= 100:
            sig[p["url"]] = {" ".join(words[i:i + 4]) for i in range(len(words) - 3)}
    groups, used, urls = [], set(), list(sig)
    for i, u in enumerate(urls):
        if u in used:
            continue
        g = [u] + [v for v in urls[i + 1:] if v not in used and len(sig[u] & sig[v]) / len(sig[u] | sig[v]) >= 0.8]
        if len(g) >= 3:
            groups.append(g)
            used.update(g)
    return groups


def fact_conflicts(pages: list[dict]) -> list[dict]:
    """One fact, two values: founding year, headline figures, and identity markup."""
    seen: dict[str, dict[str, dict]] = defaultdict(dict)

    def add(fact, value, url, text):
        seen[fact].setdefault(str(value), {"value": str(value), "url": url, "text": text[:200]})

    for p in pages:
        d = p["parsed"]
        for b in d["blocks"]:
            for m in FOUNDED.finditer(b["text"]):
                add("founding year", m.group(1), p["url"], b["text"][max(0, m.start() - 60):m.end() + 60])
            for m in CLAIMED.finditer(b["text"]):
                add(f"number of {m.group(4).lower()}", int((m.group(2) or m.group(3)).replace(",", "")), p["url"], b["text"][max(0, m.start() - 60):m.end() + 60])
        for x in walk(d.get("jsonld_items", [])):
            types = A.schema_types(x) if "@type" in x else []
            if isinstance(x.get("name"), str) and any(t in ("Organization", "Corporation", "EducationalOrganization", "LocalBusiness") or t.endswith("Business") for t in types):
                who = x["name"].strip()
                if x.get("foundingDate"):
                    add(f"founding year of {who} in markup", str(x["foundingDate"])[:4], p["url"], f"foundingDate {x['foundingDate']}")
                if isinstance(x.get("telephone"), str):
                    add(f"phone of {who} in markup", re.sub(r"\D", "", x["telephone"])[-10:], p["url"], f"telephone {x['telephone']}")
            price = (x.get("offers") or {}).get("price") if isinstance(x.get("offers"), dict) else None
            if price and isinstance(x.get("name"), str) and set(types) & {"Product", "Course", "Service"}:
                add(f"price of {x['name'].strip()} in markup", float(str(price).replace(",", "")) if re.fullmatch(r"[\d.,]+", str(price)) else price, p["url"], f"price {price}")
    return [{"fact": f, "values": list(v.values())[:6]} for f, v in seen.items() if len(v) > 1]


# ----------------------------------------------------------------- requests of our own

def image_size(b: bytes):
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", b[16:24])
    if b[:6] in (b"GIF87a", b"GIF89a"):
        return struct.unpack("<HH", b[6:10])
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        if b[12:16] == b"VP8X":
            return 1 + int.from_bytes(b[24:27], "little"), 1 + int.from_bytes(b[27:30], "little")
        if b[12:16] == b"VP8 ":
            w, h = struct.unpack("<HH", b[26:30])
            return w & 0x3FFF, h & 0x3FFF
        if b[12:16] == b"VP8L":
            n = int.from_bytes(b[21:25], "little")
            return (n & 0x3FFF) + 1, ((n >> 14) & 0x3FFF) + 1
    if b[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(b):
            if b[i] != 0xFF:
                i += 1
                continue
            if 0xC0 <= b[i + 1] <= 0xCF and b[i + 1] not in (0xC4, 0xC8, 0xCC):
                h, w = struct.unpack(">HH", b[i + 5:i + 9])
                return w, h
            i += 2 + (1 if b[i + 1] == 0xFF else struct.unpack(">H", b[i + 2:i + 4])[0]) if b[i + 1] not in (0x01, 0xFF) else 1
    return None


def check_share_images(pages: list[dict], robots_text: str, start: str, delay: float) -> dict:
    used: dict[str, list[str]] = defaultdict(list)
    issues = []
    for p in pages:
        for v in p["parsed"]["meta_props"].get("og:image", [])[:1]:
            if not re.match(r"https?://", v.strip(), re.I):
                issues.append({"url": p["url"], "image": v[:200], "issue": "address is not a full https:// URL"})
            else:
                used[v.strip()].append(p["url"])
    robots, checked = A.parse_robots(robots_text), 0
    for img, on in list(used.items())[:MAX_PROBES]:
        if A.same_site(img, start) and not A.robots_allowed(robots, A.AUDIT_UA_TOKEN, img)["allowed"]:
            continue
        time.sleep(delay)
        r = A.fetch(img)
        if r["status"] is None or r["status"] in (401, 403, 429) or r["status"] >= 500:
            continue  # no verdict from a refusal
        checked += 1
        kind, size = A.header(r, "content-type").lower(), None
        if r["status"] != 200:
            bad = f"returns {r['status']}"
        elif not kind.startswith("image/"):
            bad = f"is not an image ({kind or 'no content type'})"
        elif "svg" in kind:
            bad = "is an SVG, which share previews do not show"
        else:
            size = image_size(r["body"])
            bad = f"is {size[0]}x{size[1]} pixels; large previews need at least 600x315" if size and (size[0] < 600 or size[1] < 315) else \
                f"is {round(len(r['body']) / 1048576, 1)} MB; keep it under 5 MB" if len(r["body"]) > 5 * 1048576 else None
        if bad:
            issues.append({"url": on[0], "image": img, "issue": bad, "pages": len(on)})
    return {"images_found": len(used), "images_checked": checked, "issues": issues}


def check_profiles(pages: list[dict], start: str, delay: float, probe: bool) -> dict:
    links: dict[str, str] = {}
    for p in pages:
        for x in walk(p["parsed"].get("jsonld_items", [])):
            sa = x.get("sameAs") or []
            for u in sa if isinstance(sa, list) else [sa]:
                if isinstance(u, str) and u.strip():
                    links.setdefault(u.strip(), p["url"])
    issues, refused, alive = [], [], 0
    for u, on in links.items():
        s = urllib.parse.urlsplit(u)
        if s.scheme not in ("http", "https"):
            issues.append({"url": on, "profile": u, "issue": "not a full web address"})
        elif SOCIAL_HOST.search(s.netloc) and (s.path.strip("/") == "" or SAMPLE_PROFILE.search(s.path)):
            issues.append({"url": on, "profile": u, "issue": "points to the network's home page or a sample address, not to a profile"})
        elif A.same_site(u, start):
            issues.append({"url": on, "profile": u, "issue": "points back to this website; sameAs is for profiles elsewhere"})
        elif probe and alive + len(refused) < MAX_PROBES:
            time.sleep(delay)
            r = A.fetch(u)
            if r["status"] in (404, 410):
                issues.append({"url": on, "profile": u, "issue": f"returns {r['status']}"})
            elif r["status"] == 200:
                alive += 1
            else:
                refused.append(u)
    return {"found": len(links), "opened": alive, "no_verdict": refused, "issues": issues}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    ap.add_argument("--delay", type=float, default=1.0)
    ap.add_argument("--no-probe", action="store_true", help="make no requests of its own")
    a = ap.parse_args()
    C, today = a.crawl, dt.date.today()
    meta = json.load(open(os.path.join(C, "meta.json"), encoding="utf-8"))
    start = meta["start_url"]
    ip = os.path.join(C, "inlinks.json")
    inlinks = json.load(open(ip, encoding="utf-8")) if os.path.exists(ip) else {}
    every, pages = A.load_jsonl(os.path.join(C, "pages.jsonl")), []
    for p in every:
        if p["status"] != 200 or "html" not in (p.get("content_type") or "") or p.get("wall") or p["redirect_chain"]:
            continue
        fp = os.path.join(C, "parsed", p["id"] + ".json")
        if not os.path.exists(fp) or "noindex" in ((p.get("meta_robots") or "") + (p.get("x_robots_tag") or "")).lower():
            continue
        p["parsed"] = json.load(open(fp, encoding="utf-8"))
        raw = Raw()
        try:
            raw.feed(open(os.path.join(C, "html", p["id"] + ".html"), encoding="utf-8").read())
            raw.close()
        except (OSError, AssertionError):
            pass
        p["raw"] = raw
        pages.append(p)

    O: dict = {"pages_analysed": len(pages), "snippet": [], "dead_links": [], "hidden": [], "absolute": [], "markup": [], "dates": []}
    for p in pages:
        d, raw = p["parsed"], p["raw"]
        O["snippet"] += snippet_limits(p, d, raw, today)
        O["dead_links"] += dead_links(p["url"], raw)
        O["hidden"] += hidden_text(p["url"], raw, d["text"], json.dumps(d.get("jsonld_items", []), ensure_ascii=False))
        O["absolute"] += absolute_promises(p["url"], d["blocks"])
        O["markup"] += markup_vs_page(p["url"], d)
        O["dates"] += date_conflicts(p["url"], d, today)
    depth = click_depth(start, every, inlinks)
    O["click_depth"] = {"deepest": max((depth.get(p["url"], 0) for p in pages), default=0), "capped": bool(meta.get("not_crawled_due_to_cap")),
                        "deep": [{"url": p["url"], "clicks": depth[p["url"]]} for p in pages if depth.get(p["url"], 0) > MAX_CLICKS]}
    O["swapped_pages"] = swapped_pages(pages)
    O["fact_conflicts"] = fact_conflicts(pages)
    # the business's own statements: no news items about others, no menus or form options
    news = {squash(x) for p in pages if ARTICLE_PATH.search(urllib.parse.urlsplit(p["url"]).path) for x in
            [re.split(r"\s+[|–—]\s+", p["parsed"].get("title") or "")[0]] + [h["text"] for h in p["parsed"]["headings"] if h["level"] == 1] if x}

    def prose(d):  # also leaves out links to those news items on other pages
        return "\n".join(b["text"] for b in d["blocks"] if (b["tag"].startswith("h") or len(b["text"].split()) >= 6) and not any(n in squash(b["text"]) for n in news))

    text = {p["url"]: prose(p["parsed"]) for p in pages if not ARTICLE_PATH.search(urllib.parse.urlsplit(p["url"]).path)}
    offers = [p["url"] for p in pages if p["url"] in text and (OFFER_PATH.search(urllib.parse.urlsplit(p["url"]).path) or
              p["url"] == start and len(OFFER_WORDS.findall(text[start])) >= 3 or
              any(set(A.schema_types(x)) & {"Product", "Service", "Course", "Offer"} for x in walk(p["parsed"].get("jsonld_items", [])) if "@type" in x))]
    O["decision"] = {"offer_pages": offers[:20], "facts": {}}
    for k, rx in DECISION.items():
        hit = next(((u, m) for u, t in text.items() if (m := re.search(rx, t, re.I))), None)
        O["decision"]["facts"][k] = {"url": hit[0], "text": text[hit[0]][max(0, hit[1].start() - 50):hit[1].end() + 70]} if hit else None
    O["firsthand"] = [{"url": p["url"], "text": t[max(0, m.start() - 50):m.end() + 90]} for p in pages if (m := FIRSTHAND.search(t := prose(p["parsed"])))][:10]
    mods = Counter(str(x.get("dateModified"))[:10] for p in pages for x in walk(p["parsed"].get("jsonld_items", [])) if x.get("dateModified"))
    O["same_modified_date"] = [{"date": k, "count": n} for k, n in mods.most_common(1) if n >= 5 and len(mods) == 1]
    O["share_images"] = None if a.no_probe else check_share_images(pages, meta.get("robots", {}).get("text", ""), start, a.delay)
    O["profiles"] = check_profiles(pages, start, a.delay, not a.no_probe)
    print(json.dumps(O, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
