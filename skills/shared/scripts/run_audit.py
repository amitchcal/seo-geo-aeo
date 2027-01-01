#!/usr/bin/env python3
"""One command to collect all deterministic evidence for one or more audit skills.

Usage:
  python run_audit.py --url https://example.com --skills seo aeo geo \
      [--repo /path/to/repo] [--keywords "kw1" "kw2"] [--questions "How much does X cost?" ...] [--max-pages 200] [--delay 1.0] \
      [--out-root ./site-audits] [--run-id run-004] [--skip-network-extras]

Creates (or reuses, with --run-id) <out-root>/history/<domain>/run-NNN/ containing
  crawl/      one polite crawl shared by every skill in this run
  signals/    JSON from each helper script (see below)
  run.json    inputs, timings, which helpers ran or failed and why
and prints the paths each skill needs, including the previous result.json to compare with.

Helper scripts per skill:
  seo: seo_signals, schema_check, robots_check, psi_check (needs PSI_API_KEY for reliable quota), render_check (optional)
  aeo: aeo_signals, schema_check, question_coverage (needs --questions)
  geo: geo_signals, schema_check, robots_check, llms_txt_check, ua_access_check, render_check (optional)
  quality: quality_signals, psi_check (accessibility category, needs PSI_API_KEY)
  seo, aeo and geo: integrity_signals (claims, markup, dates, links; up to 20 requests of its own)
  any: repo_scan when --repo is given
A helper that fails is recorded in run.json with its error; the skill then marks the
dependent checks "not assessed". Nothing here decides findings; the skill does.
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import re
import subprocess
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable


def run(script: str, args: list[str], out_path: str, log: dict, timeout: int = 1800):
    cmd = [PY, os.path.join(HERE, script)] + args
    t0 = dt.datetime.now()
    try:
        cp = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        ok = cp.returncode == 0
        if out_path:
            with open(out_path, "w", encoding="utf-8") as f:
                f.write(cp.stdout)
        log[script] = {"ok": ok, "seconds": (dt.datetime.now() - t0).seconds, "output": out_path,
                       "stderr": cp.stderr[-800:] if not ok else ""}
        return cp.stdout if ok else None
    except subprocess.TimeoutExpired:
        log[script] = {"ok": False, "error": f"timeout after {timeout}s"}
        return None


def next_run_id(site_dir: str) -> str:
    nums = [int(m.group(1)) for d in glob.glob(os.path.join(site_dir, "run-*")) if (m := re.search(r"run-(\d{3})$", d))]
    return f"run-{(max(nums) + 1 if nums else 1):03d}"


def previous_result(site_dir: str, run_id: str, skill: str) -> str | None:
    cur = int(run_id.split("-")[1])
    for n in range(cur - 1, 0, -1):
        p = os.path.join(site_dir, f"run-{n:03d}", skill, "result.json")
        if os.path.exists(p):
            return p
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--skills", nargs="+", choices=["seo", "aeo", "geo", "quality"], required=True)
    ap.add_argument("--repo")
    ap.add_argument("--keywords", nargs="*", default=[])
    ap.add_argument("--questions", nargs="*", default=[], help="questions buyers ask; without them the AEO audit is partial")
    ap.add_argument("--max-pages", type=int, default=200)
    ap.add_argument("--delay", type=float, default=1.0)
    ap.add_argument("--out-root", default="./site-audits")
    ap.add_argument("--run-id")
    ap.add_argument("--skip-network-extras", action="store_true", help="skip PSI, UA and render checks")
    a = ap.parse_args()
    if a.delay < 0.5:
        sys.exit("--delay below 0.5 s is not allowed (polite crawling)")
    if a.max_pages > 1000:
        sys.exit("--max-pages above 1000 is not allowed")
    url = a.url if a.url.startswith("http") else "https://" + a.url
    domain = urllib.parse.urlsplit(url).netloc.lower().removeprefix("www.")
    site_dir = os.path.join(a.out_root, "history", re.sub(r"[^\w.-]", "_", domain))
    os.makedirs(site_dir, exist_ok=True)
    run_id = a.run_id or next_run_id(site_dir)
    rd = os.path.join(site_dir, run_id)
    crawl, sig = os.path.join(rd, "crawl"), os.path.join(rd, "signals")
    os.makedirs(sig, exist_ok=True)
    meta_path = os.path.join(rd, "run.json")
    meta = json.load(open(meta_path, encoding="utf-8")) if os.path.exists(meta_path) else {
        "run_id": run_id, "url": url, "domain": domain, "repo": a.repo, "keywords": a.keywords, "questions": a.questions,
        "max_pages": a.max_pages, "delay_s": a.delay, "started_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "skills": [], "helpers": {}}
    meta["skills"] = sorted(set(meta["skills"]) | set(a.skills))
    log = meta["helpers"]

    if not os.path.exists(os.path.join(crawl, "pages.jsonl")):
        run("crawl.py", ["--url", url, "--out", crawl, "--max-pages", str(a.max_pages), "--delay", str(a.delay)],
            os.path.join(sig, "crawl_summary.json"), log, timeout=3600)
    if not os.path.exists(os.path.join(crawl, "meta.json")):
        meta["fatal"] = "crawl did not produce meta.json; see helpers.crawl.py"
        json.dump(meta, open(meta_path, "w"), indent=2)
        print(json.dumps(meta, indent=2))
        sys.exit(1)

    def need(name, script, args, **kw):
        out = os.path.join(sig, name)
        if not os.path.exists(out) or os.path.getsize(out) == 0:
            run(script, args, out, log, **kw)

    need("schema.json", "schema_check.py", ["--crawl", crawl])
    if a.repo:
        need("repo.json", "repo_scan.py", ["--repo", a.repo])
    if "seo" in a.skills:
        need("seo_signals.json", "seo_signals.py", ["--crawl", crawl] + (["--keywords", *a.keywords] if a.keywords else []))
        need("robots.json", "robots_check.py", ["--crawl", crawl])
    if "aeo" in a.skills:
        need("aeo_signals.json", "aeo_signals.py", ["--crawl", crawl])
        if a.questions:
            meta["questions"] = a.questions
            need("question_coverage.json", "question_coverage.py", ["--crawl", crawl, "--questions", *a.questions])
    if "geo" in a.skills:
        need("geo_signals.json", "geo_signals.py", ["--crawl", crawl])
        need("robots.json", "robots_check.py", ["--crawl", crawl])
        need("llms.json", "llms_txt_check.py", ["--url", url, "--delay", str(a.delay)])
    if {"seo", "aeo", "geo"} & set(a.skills):
        need("integrity.json", "integrity_signals.py", ["--crawl", crawl, "--delay", str(a.delay)] + (["--no-probe"] if a.skip_network_extras else []))
    if "quality" in a.skills:
        need("quality_signals.json", "quality_signals.py", ["--crawl", crawl, "--delay", str(a.delay)])
    # pick sample URLs for the network extras: home + up to 4 key pages by inlink count
    pages = [json.loads(x) for x in open(os.path.join(crawl, "pages.jsonl"), encoding="utf-8") if x.strip()]
    ok = [p for p in pages if p["status"] == 200 and "html" in (p.get("content_type") or "") and not p.get("wall") and not p["redirect_chain"]]
    inl = json.load(open(os.path.join(crawl, "inlinks.json"), encoding="utf-8")) if os.path.exists(os.path.join(crawl, "inlinks.json")) else {}
    home = json.load(open(os.path.join(crawl, "meta.json"), encoding="utf-8")).get("start_url") or url
    ok.sort(key=lambda p: (p["url"].rstrip("/") != home.rstrip("/"), -len(inl.get(p["url"], []))))
    sample = [p["url"] for p in ok[:5]]
    meta["sample_urls"] = sample
    if not a.skip_network_extras and sample:
        if {"seo", "quality"} & set(a.skills):
            need("cwv.json", "psi_check.py", ["--urls", *sample[:3]], timeout=900)
        if "geo" in a.skills:
            need("ua_access.json", "ua_access_check.py", ["--urls", *sample[:2], "--delay", str(max(2.0, a.delay))])
        if {"seo", "geo"} & set(a.skills):
            low = [p["url"] for p in ok if (p.get("word_count") or 0) < 150][:5] or sample[:3]
            need("render.json", "render_check.py", ["--crawl", crawl, "--urls", *low, "--delay", str(a.delay)])
    meta["finished_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    json.dump(meta, open(meta_path, "w", encoding="utf-8"), indent=2)
    names = {"seo": "seo-audit", "aeo": "aeo-audit", "geo": "geo-audit", "quality": "quality-audit"}
    out = {"run_dir": rd, "run_id": run_id, "crawl_dir": crawl, "signals_dir": sig,
           "crawl_summary": json.load(open(os.path.join(crawl, "meta.json"), encoding="utf-8")).get("stopped_reason"),
           "helpers_failed": {k: v.get("stderr") or v.get("error") for k, v in log.items() if not v.get("ok")},
           "skills": {s: {"output_dir": os.path.join(rd, s), "previous_result": previous_result(site_dir, run_id, s)}
                      for s in a.skills}}
    for s in a.skills:
        os.makedirs(os.path.join(rd, s), exist_ok=True)
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
