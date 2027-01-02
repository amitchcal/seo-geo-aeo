"""Shared helpers for the seo-audit, aeo-audit, geo-audit and quality-audit skills.

Standard library only, so the scripts run on any machine with Python 3.9+.
Every function returns plain data; judgement is left to the skill (the model).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from html.parser import HTMLParser

AUDIT_UA = "SiteAuditBot/1.0 (+polite site audit; respects robots.txt)"
# Token used to evaluate robots.txt rules for our own crawl.
AUDIT_UA_TOKEN = "SiteAuditBot"
DEFAULT_TIMEOUT = 20
MAX_BYTES = 8 * 1024 * 1024  # stop reading bodies above 8 MB


# --------------------------------------------------------------------------- URLs

def normalize_url(url: str, base: str | None = None) -> str | None:
    """Resolve, drop fragments, lower-case scheme/host, keep query."""
    if base:
        url = urllib.parse.urljoin(base, url)
    try:
        p = urllib.parse.urlsplit(url.strip())
    except ValueError:
        return None
    if p.scheme not in ("http", "https") or not p.netloc:
        return None
    path = p.path or "/"
    return urllib.parse.urlunsplit((p.scheme.lower(), p.netloc.lower(), path, p.query, ""))


def same_site(url: str, root: str) -> bool:
    """True when hosts match, treating www and bare domain as the same site."""
    h1 = urllib.parse.urlsplit(url).netloc.lower().removeprefix("www.")
    h2 = urllib.parse.urlsplit(root).netloc.lower().removeprefix("www.")
    return h1 == h2


def url_id(url: str) -> str:
    return hashlib.sha1(url.encode()).hexdigest()[:16]


# --------------------------------------------------------------------------- HTTP

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def fetch_once(url: str, ua: str = AUDIT_UA, method: str = "GET", timeout: int = DEFAULT_TIMEOUT) -> dict:
    """One request, no redirect following. Returns status, headers, body bytes, timing."""
    req = urllib.request.Request(url, method=method, headers={
        "User-Agent": ua,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Encoding": "gzip, deflate",
    })
    t0 = time.time()
    try:
        resp = _opener.open(req, timeout=timeout)
        status, headers = resp.status, dict(resp.headers.items())
        raw = resp.read(MAX_BYTES + 1) if method != "HEAD" else b""
    except urllib.error.HTTPError as e:  # 3xx/4xx/5xx land here when not followed
        status, headers = e.code, dict(e.headers.items()) if e.headers else {}
        try:
            raw = e.read(MAX_BYTES + 1)
        except Exception:
            raw = b""
    except Exception as e:  # DNS, TLS, timeout, connection reset
        return {"url": url, "status": None, "error": f"{type(e).__name__}: {e}",
                "elapsed_ms": int((time.time() - t0) * 1000), "headers": {}, "body": b""}
    elapsed = int((time.time() - t0) * 1000)
    truncated = len(raw) > MAX_BYTES
    raw = raw[:MAX_BYTES]
    enc = {k.lower(): v for k, v in headers.items()}.get("content-encoding", "").lower()
    transfer_bytes = len(raw)
    try:
        if enc == "gzip":
            raw = gzip.decompress(raw)
        elif enc == "deflate":
            raw = zlib.decompress(raw)
    except Exception:
        pass
    return {"url": url, "status": status, "headers": headers, "body": raw, "elapsed_ms": elapsed,
            "transfer_bytes": transfer_bytes, "truncated": truncated, "error": None}


def fetch(url: str, ua: str = AUDIT_UA, max_redirects: int = 10, method: str = "GET") -> dict:
    """Follow redirects manually so the full chain is recorded as evidence."""
    chain = []
    current = url
    for _ in range(max_redirects + 1):
        r = fetch_once(current, ua=ua, method=method)
        hdr = {k.lower(): v for k, v in r["headers"].items()}
        if r["status"] in (301, 302, 303, 307, 308) and hdr.get("location"):
            nxt = normalize_url(hdr["location"], current)
            chain.append({"url": current, "status": r["status"], "location": nxt})
            if nxt is None or nxt in [c["url"] for c in chain]:
                r["error"] = "redirect loop or invalid Location"
                break
            current = nxt
            continue
        break
    r["requested_url"] = url
    r["final_url"] = current
    r["redirect_chain"] = chain
    return r


def header(r: dict, name: str) -> str:
    return {k.lower(): v for k, v in r.get("headers", {}).items()}.get(name.lower(), "")


def decode_body(r: dict) -> str:
    ctype = header(r, "content-type")
    m = re.search(r"charset=([\w-]+)", ctype, re.I)
    for enc in ([m.group(1)] if m else []) + ["utf-8", "latin-1"]:
        try:
            return r["body"].decode(enc)
        except Exception:
            continue
    return r["body"].decode("utf-8", "replace")


class RateLimiter:
    """Fixed delay between requests, backs off on 429/503 using Retry-After."""

    def __init__(self, delay: float = 1.0):
        self.delay = delay
        self._last = 0.0

    def wait(self):
        gap = time.time() - self._last
        if gap < self.delay:
            time.sleep(self.delay - gap)
        self._last = time.time()

    def backoff(self, r: dict) -> float:
        ra = header(r, "retry-after")
        secs = int(ra) if ra.isdigit() else max(5.0, self.delay * 4)
        secs = min(secs, 120)
        self.delay = min(self.delay * 2, 10)
        time.sleep(secs)
        return secs


# --------------------------------------------------------------------------- robots.txt (RFC 9309)

def parse_robots(text: str) -> dict:
    """Return {'groups': [{'agents': [...], 'rules': [(allow, pattern)]}], 'sitemaps': [...]}."""
    groups, sitemaps = [], []
    cur, last_was_agent = None, False
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if not line or ":" not in line:
            continue
        key, val = [x.strip() for x in line.split(":", 1)]
        key = key.lower()
        if key == "user-agent":
            if not last_was_agent:
                cur = {"agents": [], "rules": []}
                groups.append(cur)
            cur["agents"].append(val.lower())
            last_was_agent = True
        elif key in ("allow", "disallow"):
            last_was_agent = False
            if cur is not None:
                cur["rules"].append((key == "allow", val))
        elif key == "sitemap":
            sitemaps.append(val)
        else:
            last_was_agent = False
    return {"groups": groups, "sitemaps": sitemaps}


def _pattern_match(pattern: str, path: str) -> bool:
    if pattern == "":
        return False
    rx = re.escape(pattern).replace(r"\*", ".*")
    if rx.endswith(r"\$"):
        rx = rx[:-2] + "$"
    return re.match(rx, path) is not None


def robots_group_for(parsed: dict, token: str) -> tuple[list, str]:
    """Pick rules for a product token: exact (case-insensitive) group(s), else '*'."""
    token = token.lower()
    exact = [g for g in parsed["groups"] if token in g["agents"]]
    if exact:
        return [r for g in exact for r in g["rules"]], token
    star = [g for g in parsed["groups"] if "*" in g["agents"]]
    return [r for g in star for r in g["rules"]], "*" if star else "none"


def robots_allowed(parsed: dict, token: str, url_or_path: str) -> dict:
    """Longest-match wins; on equal length, Allow wins (RFC 9309 / Google)."""
    p = urllib.parse.urlsplit(url_or_path)
    path = (p.path or "/") + (("?" + p.query) if p.query else "") if p.scheme else url_or_path
    rules, matched_group = robots_group_for(parsed, token)
    best = None
    for allow, pat in rules:
        if _pattern_match(pat, path):
            if best is None or len(pat) > len(best[1]) or (len(pat) == len(best[1]) and allow):
                best = (allow, pat)
    return {"allowed": True if best is None else best[0], "group": matched_group,
            "rule": None if best is None else ("Allow: " if best[0] else "Disallow: ") + best[1]}


# --------------------------------------------------------------------------- HTML extraction

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
SKIP_TEXT = {"script", "style", "noscript", "template", "svg"}
BLOCK = {"p", "li", "td", "th", "dd", "dt", "blockquote", "figcaption", "summary", "pre"}
SEMANTIC = {"main", "article", "nav", "header", "footer", "aside", "section", "time", "address", "figure"}


class PageParser(HTMLParser):
    """Single-pass extractor for everything the three audits need."""

    def __init__(self, base_url: str):
        super().__init__(convert_charrefs=True)
        self.base = base_url
        self.d = {
            "lang": None, "title": None, "meta": {}, "meta_props": {}, "canonical": [], "hreflang": [],
            "links": [], "images": [], "headings": [], "jsonld_raw": [], "microdata_types": [],
            "rdfa_types": [], "head_scripts": [], "head_styles": [], "body_scripts": 0,
            "resources": [], "semantic_tags": {}, "blocks": [], "lists": 0, "tables": 0, "dl": 0,
            "iframes": 0, "forms": 0, "time_tags": [], "base_href": None, "viewport": None,
            "word_count": 0, "author_links": [], "nofollow_links": 0,
        }
        self.stack: list[str] = []
        self.in_head = False
        self._title_buf = None
        self._heading = None
        self._block = None
        self._jsonld = None
        self._skip = 0
        self._anchor = None
        self._text_parts: list[str] = []

    # helpers
    def _abs(self, u):
        return normalize_url(u, self.d["base_href"] or self.base) if u else None

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag not in VOID:
            self.stack.append(tag)
        if tag == "html":
            self.d["lang"] = a.get("lang")
        elif tag == "head":
            self.in_head = True
        elif tag == "body":
            self.in_head = False
        elif tag == "base" and a.get("href"):
            self.d["base_href"] = normalize_url(a["href"], self.base)
        elif tag == "title" and self.d["title"] is None:
            self._title_buf = []
        elif tag == "meta":
            name = a.get("name", "").lower()
            prop = a.get("property", "").lower()
            if name:
                self.d["meta"].setdefault(name, []).append(a.get("content", ""))
            if prop:
                self.d["meta_props"].setdefault(prop, []).append(a.get("content", ""))
            if a.get("http-equiv", "").lower() == "refresh":
                self.d["meta"].setdefault("http-equiv-refresh", []).append(a.get("content", ""))
            if name == "viewport":
                self.d["viewport"] = a.get("content", "")
            if a.get("itemprop"):
                pass
        elif tag == "link":
            rel = a.get("rel", "").lower().split()
            href = self._abs(a.get("href"))
            if "canonical" in rel:
                self.d["canonical"].append(href)
            if "alternate" in rel and a.get("hreflang"):
                self.d["hreflang"].append({"hreflang": a["hreflang"], "href": href})
            if "stylesheet" in rel and self.in_head:
                self.d["head_styles"].append({"href": href, "media": a.get("media", "")})
            if "author" in rel:
                self.d["author_links"].append(href)
            if href:
                self.d["resources"].append({"tag": "link", "url": href})
        elif tag == "script":
            self._skip += 1
            src = self._abs(a.get("src"))
            typ = a.get("type", "").lower()
            if typ == "application/ld+json":
                self._jsonld = []
            elif self.in_head and typ not in ("application/json", "text/template"):
                self.d["head_scripts"].append({"src": src, "async": "async" in a, "defer": "defer" in a,
                                               "module": typ == "module"})
            elif not self.in_head:
                self.d["body_scripts"] += 1
            if src:
                self.d["resources"].append({"tag": "script", "url": src})
        elif tag in ("style", "noscript", "template", "svg"):
            self._skip += 1
        elif tag == "a":
            href = a.get("href", "")
            rel = a.get("rel", "").lower()
            absu = self._abs(href) if href and not href.startswith(("javascript:", "mailto:", "tel:", "#")) else None
            self._anchor = {"href": absu, "raw": href, "rel": rel, "text": []}
            if "nofollow" in rel:
                self.d["nofollow_links"] += 1
            if "author" in rel and absu:
                self.d["author_links"].append(absu)
        elif tag == "img":
            src = self._abs(a.get("src") or a.get("data-src"))
            self.d["images"].append({"src": src, "alt": a.get("alt") if "alt" in a else None,
                                     "width": a.get("width"), "height": a.get("height"),
                                     "loading": a.get("loading")})
            if src:
                self.d["resources"].append({"tag": "img", "url": src})
        elif tag in ("iframe", "source", "video", "audio", "embed"):
            if tag == "iframe":
                self.d["iframes"] += 1
            u = self._abs(a.get("src"))
            if u:
                self.d["resources"].append({"tag": tag, "url": u})
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self._heading = {"level": int(tag[1]), "text": [], "index": len(self.d["blocks"])}
        elif tag in ("ul", "ol"):
            self.d["lists"] += 1
        elif tag == "table":
            self.d["tables"] += 1
        elif tag == "dl":
            self.d["dl"] += 1
        elif tag == "form":
            self.d["forms"] += 1
        if tag in BLOCK and self._block is None:
            self._block = {"tag": tag, "text": []}
        if tag in SEMANTIC:
            self.d["semantic_tags"][tag] = self.d["semantic_tags"].get(tag, 0) + 1
        if tag == "time":
            self.d["time_tags"].append(a.get("datetime"))
        if a.get("itemtype"):
            self.d["microdata_types"].append(a["itemtype"])
        if a.get("typeof"):
            self.d["rdfa_types"].append(a["typeof"])

    def handle_endtag(self, tag):
        if tag in self.stack:
            while self.stack and self.stack.pop() != tag:
                pass
        if tag == "head":
            self.in_head = False
        elif tag == "title" and self._title_buf is not None:
            self.d["title"] = " ".join("".join(self._title_buf).split())
            self._title_buf = None
        elif tag == "script":
            self._skip = max(0, self._skip - 1)
            if self._jsonld is not None:
                self.d["jsonld_raw"].append("".join(self._jsonld))
                self._jsonld = None
        elif tag in ("style", "noscript", "template", "svg"):
            self._skip = max(0, self._skip - 1)
        elif tag == "a" and self._anchor is not None:
            self._anchor["text"] = " ".join("".join(self._anchor["text"]).split())
            self.d["links"].append(self._anchor)
            self._anchor = None
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6") and self._heading is not None:
            self._heading["text"] = " ".join("".join(self._heading["text"]).split())
            self.d["headings"].append(self._heading)
            self.d["blocks"].append({"tag": tag, "text": self._heading["text"]})
            self._heading = None
        if self._block is not None and tag == self._block["tag"]:
            txt = " ".join("".join(self._block["text"]).split())
            if txt:
                self.d["blocks"].append({"tag": tag, "text": txt})
            self._block = None

    def handle_data(self, data):
        if self._jsonld is not None:
            self._jsonld.append(data)
            return
        if self._title_buf is not None:
            self._title_buf.append(data)
        if self._skip:
            return
        if self._heading is not None:
            self._heading["text"].append(data)
        if self._anchor is not None:
            self._anchor["text"].append(data)
        if self._block is not None:
            self._block["text"].append(data)
        if not self.in_head:
            self._text_parts.append(data)

    def result(self) -> dict:
        text = " ".join(" ".join(self._text_parts).split())
        self.d["text"] = text
        self.d["word_count"] = len(re.findall(r"\w+", text))
        return self.d


def parse_html(html: str, base_url: str) -> dict:
    p = PageParser(base_url)
    try:
        p.feed(html)
        p.close()
    except Exception as e:  # malformed markup should not kill the crawl
        d = p.result()
        d["parse_error"] = str(e)
        return d
    return p.result()


def parse_jsonld(raw_blocks: list[str]) -> tuple[list, list]:
    """Return (items, errors). Flattens @graph and top-level arrays."""
    items, errors = [], []
    for i, raw in enumerate(raw_blocks):
        try:
            data = json.loads(raw.strip())
        except json.JSONDecodeError as e:
            errors.append({"block": i, "error": f"JSON parse error: {e.msg} at line {e.lineno} col {e.colno}",
                           "snippet": raw.strip()[:200]})
            continue
        stack = data if isinstance(data, list) else [data]
        for obj in stack:
            if isinstance(obj, dict) and "@graph" in obj and isinstance(obj["@graph"], list):
                for g in obj["@graph"]:
                    if isinstance(g, dict):
                        g.setdefault("@context", obj.get("@context"))
                        items.append({"block": i, "item": g})
            elif isinstance(obj, dict):
                items.append({"block": i, "item": obj})
    return items, errors


def schema_types(item: dict) -> list[str]:
    t = item.get("@type", [])
    t = t if isinstance(t, list) else [t]
    return [str(x).split("/")[-1] for x in t]


def load_jsonl(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def dump_json(obj, path: str):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False, default=str)


# --------------------------------------------------------------------------- sitemaps

SM_NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"


def parse_sitemap_bytes(body: bytes) -> dict:
    """Parse one sitemap or sitemap index. Returns kind, urls/children, errors."""
    import xml.etree.ElementTree as ET
    if body[:2] == b"\x1f\x8b":
        try:
            body = gzip.decompress(body)
        except Exception as e:
            return {"kind": "invalid", "errors": [f"gzip error: {e}"], "entries": []}
    try:
        root = ET.fromstring(body)
    except ET.ParseError as e:
        return {"kind": "invalid", "errors": [f"XML parse error: {e}"], "entries": []}
    tag = root.tag.split("}")[-1]
    errors = []
    if not root.tag.startswith(SM_NS):
        errors.append(f"root element namespace is not sitemaps.org 0.9 ({root.tag})")
    entries = []
    child = "sitemap" if tag == "sitemapindex" else "url"
    for el in root.iter():
        if el.tag.split("}")[-1] != child:
            continue
        e = {}
        for sub in el:
            e[sub.tag.split("}")[-1]] = (sub.text or "").strip()
        if not e.get("loc"):
            errors.append("entry without <loc>")
            continue
        entries.append(e)
    return {"kind": "index" if tag == "sitemapindex" else ("urlset" if tag == "urlset" else "unknown:" + tag),
            "errors": errors, "entries": entries, "bytes": len(body)}


def collect_sitemaps(start_urls: list[str], limiter: "RateLimiter", max_sitemaps: int = 50) -> dict:
    """Walk sitemap indexes breadth-first. Returns per-sitemap results and all page URLs."""
    seen, queue, results, urls = set(), list(start_urls), [], {}
    while queue and len(seen) < max_sitemaps:
        sm = queue.pop(0)
        if sm in seen:
            continue
        seen.add(sm)
        limiter.wait()
        r = fetch(sm)
        rec = {"url": sm, "status": r["status"], "final_url": r["final_url"],
               "redirects": len(r["redirect_chain"]), "error": r["error"],
               "content_type": header(r, "content-type")}
        if r["status"] == 200 and r["body"]:
            parsed = parse_sitemap_bytes(r["body"])
            rec.update({"kind": parsed["kind"], "errors": parsed["errors"], "entry_count": len(parsed["entries"]),
                        "uncompressed_bytes": parsed.get("bytes")})
            if parsed["kind"] == "index":
                queue.extend(e["loc"] for e in parsed["entries"])
            else:
                for e in parsed["entries"]:
                    urls.setdefault(e["loc"], {"lastmod": e.get("lastmod"), "sitemap": sm})
        results.append(rec)
    return {"sitemaps": results, "urls": urls, "sitemaps_not_fetched": queue}
