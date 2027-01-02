#!/usr/bin/env python3
"""Website-quality signals: accessibility, security hygiene, privacy, usability and content polish.

Usage: python quality_signals.py --crawl <crawl_dir> [--delay 1.0] > quality_signals.json

Reads the saved HTML and response headers of the shared crawl. It makes one request of
its own: a made-up address on the site, to see whether missing pages return a real 404.
It never probes for private files, submits forms or logs in, and it never prints a
suspected secret in full. Judgement is left to draft_result.py and the reviewer.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.parse
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

VOID = A.VOID
TRACKERS = {
    "Google Analytics / Tag Manager": r"googletagmanager\.com|google-analytics\.com",
    "Meta Pixel": r"connect\.facebook\.net", "Microsoft Clarity": r"clarity\.ms",
    "Hotjar": r"hotjar\.com", "LinkedIn Insight": r"snap\.licdn\.com", "TikTok Pixel": r"analytics\.tiktok\.com",
    "Google Ads": r"googleadservices\.com|doubleclick\.net", "HubSpot": r"js\.hs-scripts\.com|hs-analytics\.net",
}
CONSENT = re.compile(r"cookiebot|onetrust|cookieyes|iubenda|termly|osano|usercentrics|klaro|complianz|cookie[-_ ]?(consent|banner|notice|law)|gtag\(\s*['\"]consent", re.I)
SECRETS = {
    "AWS access key": r"\bAKIA[0-9A-Z]{16}\b", "Stripe secret key": r"\bsk_live_[0-9a-zA-Z]{20,}",
    "Razorpay secret": r"(?i)razorpay[_-]?key[_-]?secret['\"]?\s*[:=]\s*['\"][0-9a-zA-Z]{16,}",
    "Anthropic API key": r"\bsk-ant-[0-9A-Za-z_-]{20,}", "OpenAI API key": r"\bsk-proj-[0-9A-Za-z_-]{20,}",
    "GitHub token": r"\bgh[pousr]_[0-9A-Za-z]{36}\b", "Private key": r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
    "Slack token": r"\bxox[baprs]-[0-9A-Za-z-]{20,}",
}
PLACEHOLDER = re.compile(r"lorem ipsum|dolor sit amet|your (?:text|headline|content|company name) here|insert (?:text|title|copy) here|\[placeholder|replace this text|untitled page|sample text", re.I)
CTA = re.compile(r"\b(contact|call|book|buy|order|get (?:started|a|in touch|your)|start|sign ?up|register|enrol+|join|subscribe|download|request|schedule|try|shop|add to cart|talk to|whats ?app|apply|enquire|inquire|learn more|get)\b", re.I)
YEAR = re.compile(r"(?:©|&copy;|\(c\)|copyright)\s*(?:\w+\s+){0,3}?((?:19|20)\d\d)(?:\s*[-–—]\s*((?:19|20)\d\d))?", re.I)
PROOF = re.compile(r"testimonial|what (?:our )?(?:clients|customers|students|people) say|case stud|reviews?\b|trusted by|our clients|success stor|rated \d", re.I)
KEY_PATH = re.compile(r"^/$|service|product|pricing|course|programme|program|solution|shop|contact|landing", re.I)


class Parser(HTMLParser):
    """Form fields and their labels, accessible names of links and buttons, frames, images."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.fields, self.label_for, self.nameless, self.forms, self.actions = [], set(), [], [], []
        self.frames_untitled, self.images_unsized, self.images, self.favicon = [], [], 0, False
        self._label = 0
        self._open: list[dict] = []
        self._form = None
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        hidden = a.get("aria-hidden") == "true" or "hidden" in a
        if tag in ("script", "style", "template"):
            self._skip += 1
        if tag == "svg":
            # A labelled icon names the control that holds it.
            self._name(a.get("aria-label", ""))
        if tag == "label":
            self._label += 1
            if a.get("for"):
                self.label_for.add(a["for"])
        elif tag == "form":
            self._form = {"action": a.get("action", ""), "method": a.get("method", "get").lower(), "fields": 0}
            self.forms.append(self._form)
        elif tag in ("input", "select", "textarea"):
            kind = a.get("type", "text").lower() if tag == "input" else tag
            if kind in ("submit", "button", "image", "reset"):
                name = a.get("value") or a.get("aria-label") or a.get("alt") or a.get("title") or ("Submit" if kind in ("submit", "reset") else "")
                if name:
                    self.actions.append(name)
                elif not hidden:
                    self.nameless.append(f"<input type={kind}>")
            elif kind != "hidden" and not hidden:
                if self._form is not None:
                    self._form["fields"] += 1
                self.fields.append({"id": a.get("id"), "what": a.get("name") or a.get("placeholder") or a.get("id") or kind,
                                    "named": bool(self._label or a.get("aria-label") or a.get("aria-labelledby") or a.get("title"))})
        elif tag == "iframe":
            if not (a.get("title") or a.get("aria-label") or hidden or "display:none" in a.get("style", "").replace(" ", "")):
                self.frames_untitled.append((a.get("src") or "inline frame")[:120])
        elif tag == "img":
            self.images += 1
            self._name(a.get("alt", ""))
            styled = re.search(r"(?:^|;)\s*(?:height|aspect-ratio)\s*:", a.get("style", ""))
            if not (a.get("width") and a.get("height")) and not styled and "data-nimg" not in a:
                self.images_unsized.append((a.get("src") or a.get("data-src") or "")[:120])
        elif tag == "link" and "icon" in a.get("rel", "").lower():
            self.favicon = True
        if tag in ("a", "button"):
            self._open.append({"tag": tag, "href": a.get("href", ""), "text": "", "hidden": hidden or a.get("tabindex") == "-1",
                               "name": a.get("aria-label") or a.get("aria-labelledby") or a.get("title") or "",
                               "live": tag == "button" or "href" in a})

    def _name(self, text):
        if self._open and text.strip():
            self._open[-1]["name"] = self._open[-1]["name"] or text.strip()

    def handle_endtag(self, tag):
        if tag in ("script", "style", "template"):
            self._skip = max(0, self._skip - 1)
        elif tag == "label":
            self._label = max(0, self._label - 1)
        elif tag == "form":
            self._form = None
        elif tag in ("a", "button") and self._open and self._open[-1]["tag"] == tag:
            o = self._open.pop()
            label = " ".join((o["text"] or o["name"]).split()) or o["name"]
            if label:
                self.actions.append(label)
            elif o["live"] and not o["hidden"]:
                self.nameless.append(f"<{tag}{' href=' + o['href'][:80] if o['href'] else ''}>")

    def handle_data(self, data):
        if self._open and not self._skip:
            self._open[-1]["text"] += data


def mask(value: str) -> str:
    return value[:7] + "…" + f"({len(value)} characters)"


def analyse(html: str, page: dict, parsed: dict) -> dict:
    p = Parser()
    try:
        p.feed(html)
        p.close()
    except Exception:  # malformed markup should not stop the audit
        pass
    unlabelled = [f["what"] for f in p.fields if not f["named"] and not (f["id"] and f["id"] in p.label_for)]
    text = parsed.get("text") or ""
    # Resource addresses and inline code decide which trackers are present, not visible copy that mentions them.
    code = " ".join(re.findall(r"<script\b[^>]*>.*?</script>|<(?:link|iframe|img)\b[^>]*>", html, re.I | re.S))
    host = urllib.parse.urlsplit(page["final_url"]).netloc.lower().removeprefix("www.")
    third = {urllib.parse.urlsplit(r["url"]).netloc.lower() for r in parsed.get("resources", []) if r["tag"] in ("script", "iframe")}
    third = sorted(h for h in third if h and h.removeprefix("www.") != host and not h.endswith("." + host))
    years = [int(m.group(2) or m.group(1)) for m in YEAR.finditer(text)]
    hrefs = " ".join(ln["raw"] for ln in parsed.get("links", []))
    cta = [t for t in p.actions if len(t) < 60 and CTA.search(t)]
    ph = PLACEHOLDER.search(text)
    return {
        "url": page["url"], "words": parsed.get("word_count", 0), "unlabelled_fields": unlabelled[:20], "nameless_controls": p.nameless[:20],
        "nameless_count": len(p.nameless), "frames_untitled": p.frames_untitled[:10], "images": p.images,
        "images_unsized": len(p.images_unsized), "images_unsized_examples": p.images_unsized[:4], "favicon": p.favicon,
        "long_forms": [f["fields"] for f in p.forms if f["fields"] > 7],
        "insecure_forms": [f["action"][:200] for f in p.forms if f["action"].lower().startswith("http://")],
        "trackers": sorted(k for k, rx in TRACKERS.items() if re.search(rx, code, re.I)), "consent_tool": bool(CONSENT.search(html)),
        "third_party_hosts": third, "secrets": [{"kind": k, "masked": mask(m.group(0))} for k, rx in SECRETS.items() if (m := re.search(rx, html))],
        "placeholder": text[max(0, ph.start() - 30):ph.end() + 50] if ph else None, "copyright_year": max(years) if years else None,
        "cta": cta[:6], "contact_route": bool(re.search(r"mailto:|tel:|wa\.me|api\.whatsapp|/contact|contact\.", hrefs, re.I) or p.forms),
        "privacy_link": bool(re.search(r"privacy", hrefs, re.I) or any(re.search(r"\bprivacy\b", t, re.I) for t in p.actions)),
        "proof": bool(PROOF.search(text)), "key_page": bool(KEY_PATH.search(urllib.parse.urlsplit(page["url"]).path or "/")),
    }


def cookie_issues(url: str, delay: float) -> dict:
    """Cookies set by the first response of the home page. Values are never recorded."""
    import http.client  # noqa: F401  (urllib keeps duplicate Set-Cookie headers only on the message object)
    import urllib.request
    time.sleep(delay)
    req = urllib.request.Request(url, headers={"User-Agent": A.AUDIT_UA})
    try:
        with urllib.request.urlopen(req, timeout=A.DEFAULT_TIMEOUT) as r:
            raw = r.headers.get_all("Set-Cookie") or []
    except Exception as e:
        return {"checked": False, "error": f"{type(e).__name__}", "cookies": []}
    out = []
    for c in raw:
        low = c.lower()
        out.append({"name": c.split("=", 1)[0].strip()[:60],
                    "missing": [n for n, ok in (("Secure", "secure" in low), ("SameSite", "samesite" in low)) if not ok],
                    "http_only": "httponly" in low})
    return {"checked": True, "cookies": out}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    ap.add_argument("--delay", type=float, default=1.0)
    a = ap.parse_args()
    pages = A.load_jsonl(os.path.join(a.crawl, "pages.jsonl"))
    meta = json.load(open(os.path.join(a.crawl, "meta.json"), encoding="utf-8"))
    out = []
    for p in pages:
        hp, jp = (os.path.join(a.crawl, d, p["id"] + e) for d, e in (("html", ".html"), ("parsed", ".json")))
        if p["status"] != 200 or p.get("wall") or p["redirect_chain"] or not os.path.exists(hp):
            continue
        with open(hp, encoding="utf-8") as f, open(jp, encoding="utf-8") as g:
            out.append(analyse(f.read(), p, json.load(g)))
    start = meta["start_url"]
    first = next((p for p in pages if p["status"] == 200 and "html" in (p.get("content_type") or "")), None)
    site = first["final_url"] if first else start
    origin = "/".join(site.split("/")[:3])
    missing = origin + "/site-audit-check-" + A.url_id(site)
    robots = A.parse_robots(meta.get("robots", {}).get("text") or "")
    if A.robots_allowed(robots, A.AUDIT_UA_TOKEN, missing)["allowed"]:
        time.sleep(a.delay)
        r = A.fetch(missing)
        not_found = {"url": missing, "status": r["status"], "final_url": r["final_url"], "error": r["error"]}
    else:
        not_found = {"url": missing, "status": None, "error": "blocked by robots.txt"}
    print(json.dumps({"home": site, "pages": out, "headers": (first or {}).get("security_headers", {}),
                      "https": site.startswith("https://"), "cookies": cookie_issues(site, a.delay) if first else {"checked": False, "cookies": []},
                      "not_found": not_found, "year": dt.date.today().year}, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
