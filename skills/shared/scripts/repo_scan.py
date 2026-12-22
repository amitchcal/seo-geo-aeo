#!/usr/bin/env python3
"""Map a site's source repository so fixes can name real files.

Usage: python repo_scan.py --repo /path/to/repo > repo.json

Detects the framework and rendering mode, and lists the files that control robots.txt,
sitemaps, llms.txt, <head>/metadata, JSON-LD, redirects and headers. Read-only; skips
node_modules, build output, .git and files over 1 MB. If --repo is missing or unreadable,
prints {"available": false} so the skill marks repo-dependent items "not assessed".
"""
from __future__ import annotations

import argparse
import json
import os
import re

SKIP_DIRS = {"node_modules", ".git", ".next", "dist", "build", ".nuxt", ".output", "vendor", ".venv", "venv",
             "__pycache__", ".svelte-kit", ".astro", "coverage", ".vercel", ".turbo", "public/build"}
TEXT_EXT = {".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro", ".php", ".html", ".htm",
            ".liquid", ".njk", ".hbs", ".md", ".mdx", ".json", ".toml", ".yaml", ".yml", ".py", ".rb", ".txt", ".xml", ".conf"}
PATTERNS = {
    "robots": re.compile(r"(robots\.txt|robots\.(ts|js)|MetadataRoute\.Robots|User-agent:)", re.I),
    "sitemap": re.compile(r"(sitemap|MetadataRoute\.Sitemap|next-sitemap|@astrojs/sitemap|@nuxtjs/sitemap)", re.I),
    "llms_txt": re.compile(r"llms(-full)?\.txt", re.I),
    "head_meta": re.compile(r"(generateMetadata|export const metadata|<Head\b|next/head|useHead\(|useSeoMeta|<svelte:head>|"
                            r"<title>|wp_head\(|<meta name=\"description\"|react-helmet|vue-meta)", re.I),
    "jsonld": re.compile(r"application/ld\+json|schema-dts|JsonLd|json-ld", re.I),
    "redirects": re.compile(r"(redirects\s*\(|\"redirects\"\s*:|RewriteRule|Redirect 30[12]|_redirects|return 30[12])", re.I),
    "headers": re.compile(r"(Strict-Transport-Security|X-Robots-Tag|Content-Security-Policy|headers\s*\(\))", re.I),
    "canonical": re.compile(r"(rel=[\"']canonical|alternates\s*:\s*{\s*canonical|canonical:)", re.I),
    "client_only": re.compile(r"^\s*['\"]use client['\"]", re.M),
}


def detect(repo: str, files: list[str]) -> dict:
    pkg = {}
    pj = os.path.join(repo, "package.json")
    if os.path.exists(pj):
        try:
            pkg = json.load(open(pj, encoding="utf-8"))
        except Exception:
            pkg = {}
    deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
    fw = []
    for name, key in (("Next.js", "next"), ("Nuxt", "nuxt"), ("Astro", "astro"), ("Gatsby", "gatsby"), ("Remix", "@remix-run/react"),
                      ("SvelteKit", "@sveltejs/kit"), ("Vite SPA", "vite"), ("Create React App", "react-scripts"), ("Angular", "@angular/core")):
        if key in deps:
            fw.append(f"{name} {deps[key]}")
    rel = set(files)
    if any(f.endswith("wp-config.php") or "/wp-content/themes/" in "/" + f for f in rel):
        fw.append("WordPress")
    if "config.toml" in rel or "hugo.toml" in rel:
        fw.append("Hugo (likely)")
    if "_config.yml" in rel:
        fw.append("Jekyll (likely)")
    mode = None
    if any(x.startswith("Next.js") for x in fw):
        mode = "Next.js app router" if any(f.startswith(("app/", "src/app/")) for f in rel) else "Next.js pages router"
        if "output" in open(os.path.join(repo, next((f for f in rel if re.match(r"next\.config\.(js|mjs|ts)$", f)), "package.json")), encoding="utf-8", errors="ignore").read():
            mode += " (check next.config output setting)"
    elif any(x.startswith(("Vite SPA", "Create React App")) for x in fw) and not any(x.startswith(("Astro", "Nuxt", "Remix", "SvelteKit")) for x in fw):
        mode = "client-side SPA (content likely needs JavaScript)"
    return {"frameworks": fw or ["unknown"], "rendering_hint": mode, "package_name": pkg.get("name")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    args = ap.parse_args()
    repo = os.path.abspath(args.repo)
    if not os.path.isdir(repo) or not os.access(repo, os.R_OK):
        print(json.dumps({"available": False, "reason": f"repo path not found or unreadable: {args.repo}"}))
        return
    files = []
    for root, dirs, fs in os.walk(repo):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".cache")]
        for f in fs:
            p = os.path.relpath(os.path.join(root, f), repo).replace(os.sep, "/")
            files.append(p)
    hits = {k: [] for k in PATTERNS}
    for f in files:
        ext = os.path.splitext(f)[1].lower()
        full = os.path.join(repo, f)
        if ext not in TEXT_EXT or os.path.getsize(full) > 1_000_000:
            continue
        name_hit = os.path.basename(f).lower()
        try:
            txt = open(full, encoding="utf-8", errors="ignore").read()
        except Exception:
            continue
        for k, rx in PATTERNS.items():
            if rx.search(txt) or (k in ("robots", "sitemap", "llms_txt") and rx.search(name_hit)):
                if len(hits[k]) < 40:
                    hits[k].append(f)
    static = {n: [f for f in files if os.path.basename(f).lower() == n][:5] for n in ("robots.txt", "sitemap.xml", "llms.txt", "_redirects", "vercel.json", "netlify.toml", ".htaccess")}
    print(json.dumps({"available": True, "repo": repo, "file_count": len(files), **detect(repo, files),
                      "static_files": static, "files_by_concern": hits,
                      "client_only_component_count": len(hits["client_only"])}, indent=2))


if __name__ == "__main__":
    main()
