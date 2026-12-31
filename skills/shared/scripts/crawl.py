#!/usr/bin/env python3
"""Polite crawl shared by all three audit skills.

Usage:
  python crawl.py --url https://example.com --out ./audits/example.com/2026-12-21/crawl \
                  [--max-pages 200] [--delay 1.0] [--no-sitemap-seeds]

Writes into --out:
  meta.json      robots.txt, sitemap summary, crawl settings, blocked/errored URLs
  pages.jsonl    one summary record per fetched URL
  parsed/<id>.json  full extraction per HTML page (headings, blocks, links, JSON-LD...)
  html/<id>.html    raw HTML as served (no JavaScript executed)

Rules it enforces: obeys robots.txt for its own user agent, never exceeds --max-pages,
waits --delay seconds between requests, backs off on 429/503, stops after 5
consecutive rate-limit responses, and never submits forms or logs in.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.parse
from collections import deque

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

SECURITY_HEADERS = ("content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy",
                    "permissions-policy", "server", "x-powered-by")
LOGIN_HINT = re.compile(r"/(login|log-in|signin|sign-in|account/login|auth|sso)(/|\?|$)", re.I)
SKIP_EXT = re.compile(r"\.(pdf|jpe?g|png|gif|webp|svg|avif|ico|css|js|mjs|zip|gz|mp4|mp3|webm|woff2?|ttf|xml|json|txt)$", re.I)


def detect_wall(r: dict, parsed: dict | None, html: str) -> str | None:
    if r["status"] in (401, 407):
        return "http_auth"
    if r["status"] == 403:
        return "forbidden_403"
    if LOGIN_HINT.search(r["final_url"]) and not LOGIN_HINT.search(r["requested_url"]):
        return "redirected_to_login"
    if html and re.search(r'<input[^>]+type=["\']?password', html, re.I) and (parsed or {}).get("word_count", 0) < 150:
        return "password_form_thin_page"
    if re.search(r"(cf-chl-|challenge-platform|captcha|Attention Required! \| Cloudflare|px-captcha)", html[:20000], re.I):
        return "bot_challenge"
    return None


def preferred_host(start: str, r: dict | None) -> str:
    """The host the home page itself points to, when that is only a www / bare-domain difference."""
    host = urllib.parse.urlsplit(start).netloc.lower()
    if not r or r["status"] != 200:
        return host
    if r["final_url"] and A.same_site(r["final_url"], start) and urllib.parse.urlsplit(r["final_url"]).netloc.lower() != host:
        return urllib.parse.urlsplit(r["final_url"]).netloc.lower()
    if "html" in A.header(r, "content-type").lower():
        can = [c for c in A.parse_html(A.decode_body(r), r["final_url"])["canonical"] if c]
        if len(set(can)) == 1 and A.same_site(can[0], start):
            return urllib.parse.urlsplit(can[0]).netloc.lower()
    return host


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-pages", type=int, default=200)
    ap.add_argument("--delay", type=float, default=1.0)
    ap.add_argument("--no-sitemap-seeds", action="store_true")
    args = ap.parse_args()

    start = A.normalize_url(args.url)
    if not start:
        sys.exit("invalid --url")
    os.makedirs(os.path.join(args.out, "parsed"), exist_ok=True)
    os.makedirs(os.path.join(args.out, "html"), exist_ok=True)
    limiter = A.RateLimiter(args.delay)
    origin = start.split("/", 3)[:3]
    origin = "/".join(origin)

    meta = {"start_url": start, "user_agent": A.AUDIT_UA, "max_pages": args.max_pages, "delay_s": args.delay,
            "started_at": dt.datetime.now(dt.timezone.utc).isoformat(), "robots": {}, "sitemaps": {},
            "blocked_by_robots": [], "rate_limited": [], "errors": [], "walls": [], "stopped_reason": None,
            "not_crawled_due_to_cap": 0}

    # --- robots.txt
    limiter.wait()
    rr = A.fetch(origin + "/robots.txt")
    robots_text = A.decode_body(rr) if rr["status"] == 200 else ""
    parsed_robots = A.parse_robots(robots_text)
    meta["robots"] = {"url": origin + "/robots.txt", "status": rr["status"], "final_url": rr["final_url"],
                      "error": rr["error"], "bytes": len(rr["body"]), "text": robots_text[:100000],
                      "sitemaps_declared": parsed_robots["sitemaps"]}
    if rr["status"] is not None and 500 <= rr["status"] < 600:
        # RFC 9309: unreachable robots.txt (5xx) means assume complete disallow.
        meta["stopped_reason"] = f"robots.txt returned {rr['status']}; RFC 9309 says treat as full disallow, so the crawl did not proceed"
        A.dump_json(meta, os.path.join(args.out, "meta.json"))
        open(os.path.join(args.out, "pages.jsonl"), "w").close()
        print(json.dumps({"pages": 0, "stopped_reason": meta["stopped_reason"]}))
        return

    # --- sitemaps (seed list + coverage data)
    sm_starts = parsed_robots["sitemaps"] or [origin + "/sitemap.xml"]
    sm = A.collect_sitemaps(sm_starts, limiter)
    meta["sitemaps"] = {"declared_in_robots": parsed_robots["sitemaps"], "fetched": sm["sitemaps"],
                        "url_count": len(sm["urls"]), "not_fetched": sm["sitemaps_not_fetched"]}

    # --- www and bare domain are one site: crawl under the name the home page itself uses
    # (its redirect target, else its canonical), and count links that use the other name.
    prefetched = None
    if A.robots_allowed(parsed_robots, A.AUDIT_UA_TOKEN, start)["allowed"]:
        limiter.wait()
        prefetched = A.fetch(start)
    preferred = preferred_host(start, prefetched)
    other_links: dict[str, set] = {}

    def one_host(u: str, source: str | None = None) -> str:
        s = urllib.parse.urlsplit(u)
        if s.netloc.lower() == preferred or not A.same_site(u, start):
            return u
        if source:
            other_links.setdefault(u, set()).add(source)
        return urllib.parse.urlunsplit(s._replace(netloc=preferred))

    if one_host(start) != start:
        start, prefetched = one_host(start), None
        meta["start_url"] = start
    sm["urls"] = {one_host(u, "sitemap"): v for u, v in sm["urls"].items()}
    A.dump_json(sm["urls"], os.path.join(args.out, "sitemap_urls.json"))

    # --- BFS crawl: link-discovered URLs first, sitemap URLs after (finds orphans)
    queue = deque([start])
    queued = {start}
    sitemap_queue = deque(u for u in (A.normalize_url(x) for x in sm["urls"]) if u and A.same_site(u, start))
    inlinks: dict[str, set] = {}
    fetched = 0
    consecutive_429 = 0
    out_pages = open(os.path.join(args.out, "pages.jsonl"), "w", encoding="utf-8")

    while fetched < args.max_pages:
        if queue:
            url = queue.popleft()
        elif sitemap_queue and not args.no_sitemap_seeds:
            url = sitemap_queue.popleft()
            if url in queued:
                continue
            queued.add(url)
        else:
            break
        allow = A.robots_allowed(parsed_robots, A.AUDIT_UA_TOKEN, url)
        if not allow["allowed"]:
            meta["blocked_by_robots"].append({"url": url, "rule": allow["rule"], "group": allow["group"]})
            continue
        if prefetched and url == start:
            r, prefetched = prefetched, None
        else:
            limiter.wait()
            r = A.fetch(url)
        if r["status"] in (429, 503):
            meta["rate_limited"].append({"url": url, "status": r["status"], "retry_after": A.header(r, "retry-after")})
            consecutive_429 += 1
            if consecutive_429 >= 5:
                meta["stopped_reason"] = "5 consecutive 429/503 responses; stopped to avoid overloading the site"
                break
            limiter.backoff(r)
            r = A.fetch(url)
        else:
            consecutive_429 = 0
        fetched += 1
        if r["error"]:
            meta["errors"].append({"url": url, "error": r["error"]})

        ctype = A.header(r, "content-type").lower()
        rec = {"id": A.url_id(url), "url": url, "final_url": r["final_url"], "status": r["status"],
               "redirect_chain": r["redirect_chain"], "content_type": ctype, "elapsed_ms": r["elapsed_ms"],
               "transfer_bytes": r.get("transfer_bytes"), "html_bytes": len(r["body"]), "error": r["error"],
               "x_robots_tag": A.header(r, "x-robots-tag"), "link_header": A.header(r, "link"),
               "last_modified": A.header(r, "last-modified"), "cache_control": A.header(r, "cache-control"),
               "hsts": A.header(r, "strict-transport-security"), "in_sitemap": url in sm["urls"] or r["final_url"] in sm["urls"],
               "security_headers": {h: A.header(r, h)[:600] for h in SECURITY_HEADERS if A.header(r, h)},
               "source": "link" if url not in sm["urls"] else "sitemap_or_link"}

        if "html" in ctype and r["body"]:
            html = A.decode_body(r)
            p = A.parse_html(html, r["final_url"])
            items, errs = A.parse_jsonld(p["jsonld_raw"])
            p["jsonld_items"] = [i["item"] for i in items]
            p["jsonld_errors"] = errs
            wall = detect_wall(r, p, html)
            if wall:
                meta["walls"].append({"url": url, "kind": wall})
            rec.update({
                "wall": wall, "title": p["title"], "meta_description": (p["meta"].get("description") or [None])[0],
                "meta_robots": ",".join(p["meta"].get("robots", []) + p["meta"].get("googlebot", [])),
                "canonical": p["canonical"], "lang": p["lang"], "h1": [h["text"] for h in p["headings"] if h["level"] == 1],
                "word_count": p["word_count"], "jsonld_types": sorted({t for i in items for t in A.schema_types(i["item"])}),
                "jsonld_errors": len(errs), "images": len(p["images"]),
                "images_missing_alt": sum(1 for i in p["images"] if i["alt"] is None),
                "viewport": p["viewport"], "hreflang_count": len(p["hreflang"]),
            })
            with open(os.path.join(args.out, "html", rec["id"] + ".html"), "w", encoding="utf-8") as f:
                f.write(html)
            p_out = {k: v for k, v in p.items() if k != "jsonld_raw"}
            p_out["url"], p_out["final_url"] = url, r["final_url"]
            A.dump_json(p_out, os.path.join(args.out, "parsed", rec["id"] + ".json"))
            # enqueue internal links only when the page is the site's own, 200, and not a wall
            if r["status"] == 200 and not wall and A.same_site(r["final_url"], start):
                for ln in p["links"]:
                    h = ln["href"]
                    if not h or not A.same_site(h, start) or SKIP_EXT.search(h.split("?")[0]):
                        continue
                    h = one_host(h, url)
                    inlinks.setdefault(h, set()).add(url)
                    if h not in queued:
                        queued.add(h)
                        queue.append(h)
        out_pages.write(json.dumps(rec, ensure_ascii=False, default=str) + "\n")
        out_pages.flush()

    out_pages.close()
    meta["not_crawled_due_to_cap"] = len(queue) + len([u for u in sitemap_queue if u not in queued])
    if meta["not_crawled_due_to_cap"] and not meta["stopped_reason"]:
        meta["stopped_reason"] = f"page cap {args.max_pages} reached"
    if other_links:
        # Does the other name lead to the preferred one, or does it serve a second copy?
        alt = urllib.parse.urlunsplit(urllib.parse.urlsplit(start)._replace(netloc=urllib.parse.urlsplit(next(iter(other_links))).netloc))
        limiter.wait()
        ar = A.fetch(alt)
        meta["other_host"] = {"preferred": preferred, "other_home": alt, "status": ar["status"], "final_url": ar["final_url"],
                              "redirects_to_preferred": urllib.parse.urlsplit(ar["final_url"] or "").netloc.lower() == preferred,
                              "links": [{"url": u, "linked_from": sorted(v)[:5]} for u, v in sorted(other_links.items())[:50]],
                              "link_count": len(other_links)}
    meta["finished_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    meta["pages_fetched"] = fetched
    A.dump_json(meta, os.path.join(args.out, "meta.json"))
    A.dump_json({k: sorted(v) for k, v in inlinks.items()}, os.path.join(args.out, "inlinks.json"))
    print(json.dumps({"pages": fetched, "blocked_by_robots": len(meta["blocked_by_robots"]),
                      "walls": len(meta["walls"]), "rate_limited": len(meta["rate_limited"]),
                      "errors": len(meta["errors"]), "stopped_reason": meta["stopped_reason"]}))


if __name__ == "__main__":
    main()
