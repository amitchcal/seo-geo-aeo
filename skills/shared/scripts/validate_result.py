#!/usr/bin/env python3
"""Validate audit results and reports.

Usage:
  python validate_result.py RESULT.json [RESULT.json ...] [--reports REPORT.md FIXPLAN.md ...]

Checks:
  1. JSON Schema (shared/report-schema.json), via the jsonschema package
  2. every finding id the skill owns (shared/finding-ids.json) appears exactly once,
     no id from another skill appears as a finding, category matches the registry
  3. every finding has evidence with real content (no template placeholders)
  4. affected_count >= len(affected_urls)
  5. cross_references point to ids owned by another skill
  6. across several result files: no finding id appears in two skills
  7. outcome-promising language is absent from results and Markdown reports
Exit code 1 on any error.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SHARED = os.path.dirname(HERE)

BANNED = re.compile(
    r"\b(guarantee[sd]?|guaranteeing|will (rank|be cited|appear|get cited|be featured|win)|ensures? (you|your|that you) (rank|appear|get)|"
    r"(rank|get) #?1|top of google|100% (visibility|ranking))\b", re.I)
PLACEHOLDER = re.compile(r"(\{\{|\}\}|\bTBD\b|lorem ipsum)", re.I)


def schema_errors(result: dict) -> list[str]:
    try:
        import jsonschema
    except ImportError:
        return ["jsonschema package not installed: run 'pip install jsonschema' and validate again"]
    schema = json.load(open(os.path.join(SHARED, "report-schema.json"), encoding="utf-8"))
    v = jsonschema.Draft202012Validator(schema)
    return [f"schema: {'/'.join(map(str, e.absolute_path)) or '(root)'}: {e.message[:300]}"
            for e in sorted(v.iter_errors(result), key=lambda e: list(e.absolute_path))]


def validate(result: dict, registry: dict) -> list[str]:
    errs = schema_errors(result)
    skill = result.get("audit", {}).get("skill")
    reg = {i["id"]: i for i in registry["ids"]}
    owned = {i for i, v in reg.items() if v["skill"] == skill}
    seen: dict[str, int] = {}
    for f in result.get("findings", []):
        fid = f.get("id")
        seen[fid] = seen.get(fid, 0) + 1
        if fid not in reg:
            errs.append(f"{fid}: not in finding-ids.json")
            continue
        if reg[fid]["skill"] != skill:
            errs.append(f"{fid}: owned by {reg[fid]['skill']}; reference it in cross_references instead")
        if f.get("category") != reg[fid]["category"]:
            errs.append(f"{fid}: category '{f.get('category')}' should be '{reg[fid]['category']}'")
        ev = f.get("evidence") or []
        if not ev:
            errs.append(f"{fid}: no evidence")
        for e in ev:
            if PLACEHOLDER.search(json.dumps(e)):
                errs.append(f"{fid}: evidence contains a template placeholder")
        if f.get("affected_count", 0) < len(f.get("affected_urls", [])):
            errs.append(f"{fid}: affected_count smaller than affected_urls list")
        for k in ("impact", "recommendation"):
            if f.get(k) and PLACEHOLDER.search(f[k]) or (f.get(k) or "").startswith("DRAFT"):
                errs.append(f"{fid}: {k} still holds draft or template text")
        for k in ("title", "impact", "recommendation"):
            if f.get(k) and BANNED.search(f[k]):
                errs.append(f"{fid}: {k} promises an outcome ('{BANNED.search(f[k]).group(0)}')")
    for fid, n in seen.items():
        if n > 1:
            errs.append(f"{fid}: appears {n} times; report each check once")
    missing = owned - set(seen)
    if missing:
        errs.append(f"checks not reported (each needs pass/fail/warn/not_assessed): {', '.join(sorted(missing))}")
    for x in result.get("cross_references", []) or []:
        r = reg.get(x.get("finding_id"))
        if not r:
            errs.append(f"cross_reference {x.get('finding_id')}: unknown id")
        elif r["skill"] == skill or r["skill"] != x.get("owner_skill"):
            errs.append(f"cross_reference {x['finding_id']}: owner_skill should be {r['skill']} and differ from {skill}")
    h = result.get("summary", {}).get("headline", "")
    if h.startswith("DRAFT") or PLACEHOLDER.search(h):
        errs.append("summary.headline still holds draft text")
    if BANNED.search(h):
        errs.append(f"summary.headline promises an outcome ('{BANNED.search(h).group(0)}')")
    return errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("results", nargs="+")
    ap.add_argument("--reports", nargs="*", default=[])
    args = ap.parse_args()
    registry = json.load(open(os.path.join(SHARED, "finding-ids.json"), encoding="utf-8"))
    all_errs, owners = {}, {}
    for path in args.results:
        r = json.load(open(path, encoding="utf-8"))
        all_errs[path] = validate(r, registry)
        for f in r.get("findings", []):
            owners.setdefault(f["id"], set()).add(r["audit"]["skill"])
    cross = [f"{fid} reported by {sorted(s)}" for fid, s in owners.items() if len(s) > 1]
    reg_ids = [i["id"] for i in registry["ids"]]
    if len(reg_ids) != len(set(reg_ids)):
        cross.append("finding-ids.json has duplicate ids")
    rep = {}
    for path in args.reports:
        txt = open(path, encoding="utf-8").read()
        body = txt.split("No audit can guarantee")[0]  # the fixed disclaimer is allowed
        hits = sorted({m.group(0) for m in BANNED.finditer(body)})
        ph = PLACEHOLDER.findall(re.sub(r"<!--.*?-->", "", txt, flags=re.S))
        rep[path] = ([f"outcome-promising language: {hits}"] if hits else []) + (["unfilled template placeholders"] if ph else [])
    out = {"results": all_errs, "cross_skill_duplicates": cross, "reports": rep}
    print(json.dumps(out, indent=2))
    bad = any(all_errs.values()) or cross or any(rep.values())
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
