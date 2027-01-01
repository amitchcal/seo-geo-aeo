#!/usr/bin/env python3
"""Compute counts, scores and run comparison for a result.json, then validate it.

Usage:
  python finalize.py --result path/result.json [--previous path/old/result.json] [--write]

Reads shared/finding-ids.json and shared/report-schema.json (paths resolved from this file).
Prints a JSON report: {"score":..., "counts":..., "comparison":..., "errors":[...]}.
With --write it stores score, summary.counts and comparison back into result.json.
Exit code 1 when validation errors remain, so a skill run cannot finish silently broken.
Scoring rules: shared/scoring.md.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SHARED = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from validate_result import validate  # noqa: E402

BASE = {"critical": 60, "high": 30, "medium": 15, "low": 6, "info": 0}
CONF = {"high": 1.0, "medium": 0.75, "low": 0.5}
SEV_ORDER = ["none", "info", "low", "medium", "high", "critical"]


def scope_factor(affected: int, pages: int) -> float:
    if affected == 0 or pages == 0:
        return 1.0
    share = affected / pages
    return 1.0 if share >= 0.25 else 0.7 if share >= 0.05 else 0.4


def coverage(result: dict, registry: dict) -> dict:
    """How much of the audit ran. Checks that do not apply to this site are not counted as skipped."""
    fs = result["findings"]
    na = [f for f in fs if f["status"] == "not_assessed"]
    not_run = [f["id"] for f in na if (f.get("not_assessed_reason") or {}).get("code") != "not_applicable"]
    run, applicable = len(fs) - len(na), len(fs) - len(na) + len(not_run)
    missing = [i for i in registry.get("required_checks", {}).get(result["audit"]["skill"], []) if i in not_run]
    return {"checks_run": run, "checks_applicable": applicable, "partial": bool(missing) or run < 0.6 * applicable,
            "missing_required": missing, "not_run": not_run}


def compute(result: dict, registry: dict) -> tuple[dict, dict]:
    skill = result["audit"]["skill"]
    weights = registry["categories"][skill]
    pages = result["audit"]["crawl"].get("pages_fetched", 0)
    cats = {c: {"ded": 0.0, "assessed": 0, "na": 0} for c in weights}
    counts = {k: 0 for k in ("critical", "high", "medium", "low", "info", "pass", "not_assessed")}
    for f in result["findings"]:
        c = cats.setdefault(f["category"], {"ded": 0.0, "assessed": 0, "na": 0})
        if f["status"] == "not_assessed":
            c["na"] += 1
            counts["not_assessed"] += 1
            continue
        c["assessed"] += 1
        if f["status"] == "pass":
            counts["pass"] += 1
            continue
        counts[f["severity"]] += 1
        c["ded"] += BASE[f["severity"]] * scope_factor(f["affected_count"], pages) * CONF[f["confidence"]] * \
            (1.0 if f["status"] == "fail" else 0.6)
    # buyer_questions is scored by the share of questions answered, not by a deduction
    shares = {}
    for cat, fid in registry.get("share_scored", {}).items():
        f = next((x for x in result["findings"] if x["id"] == fid and x["status"] != "not_assessed"), None)
        v = f["evidence"][0].get("value") if f and f["evidence"] else None
        if isinstance(v, (int, float)):
            shares[cat] = round(100 * v, 1)
    out_cats, num, den = [], 0.0, 0.0
    for name, w in weights.items():
        c = cats[name]
        score = None if c["assessed"] == 0 else shares.get(name, round(max(0.0, 100 - c["ded"]), 1))
        out_cats.append({"category": name, "weight": w, "score": score, "assessed_checks": c["assessed"],
                         "not_assessed_checks": c["na"]})
        if score is not None:
            num += w * score
            den += w
    overall = round(num / den, 1) if den else None
    return {"overall": overall, "method": "scoring.md v1.2", "coverage": coverage(result, registry), "categories": out_cats}, counts


def compare(cur: dict, prev: dict) -> dict:
    p = {f["id"]: f for f in prev["findings"]}
    out = {"previous_run_id": prev["audit"]["run_id"], "previous_score": prev["score"]["overall"],
           "score_change": None, "fixed": [], "still_open": [], "regressed": [], "new": [], "not_comparable": []}
    # a change of scoring method is not a change of the site, so no points are claimed across it
    if cur["score"]["method"] == prev["score"]["method"] and cur["score"]["overall"] is not None and prev["score"]["overall"] is not None:
        out["score_change"] = round(cur["score"]["overall"] - prev["score"]["overall"], 1)
    for f in cur["findings"]:
        o = p.get(f["id"])
        bad_now = f["status"] in ("fail", "warn")
        if o is None:
            if bad_now:
                out["new"].append(f["id"])
            continue
        bad_before = o["status"] in ("fail", "warn")
        if f["status"] == "not_assessed" or o["status"] == "not_assessed":
            if bad_before or bad_now:
                out["not_comparable"].append({"finding_id": f["id"], "reason": "not assessed in one of the runs"})
            continue
        if f["evidence_method"] != o["evidence_method"]:
            if bad_before or bad_now:
                out["not_comparable"].append({"finding_id": f["id"],
                                              "reason": f"evidence method changed ({o['evidence_method']} -> {f['evidence_method']})"})
            continue
        if bad_before and not bad_now:
            out["fixed"].append(f["id"])
        elif not bad_before and bad_now:
            out["regressed"].append(f["id"])
        elif bad_before and bad_now:
            if SEV_ORDER.index(f["severity"]) > SEV_ORDER.index(o["severity"]):
                out["regressed"].append(f["id"])
            else:
                out["still_open"].append(f["id"])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--result", required=True)
    ap.add_argument("--previous")
    ap.add_argument("--write", action="store_true")
    args = ap.parse_args()
    registry = json.load(open(os.path.join(SHARED, "finding-ids.json"), encoding="utf-8"))
    result = json.load(open(args.result, encoding="utf-8"))
    score, counts = compute(result, registry)
    result["score"] = score
    result.setdefault("summary", {"headline": "", "counts": {}})["counts"] = counts
    comp = None
    if args.previous and os.path.exists(args.previous):
        prev = json.load(open(args.previous, encoding="utf-8"))
        if prev["audit"]["skill"] == result["audit"]["skill"]:
            comp = compare(result, prev)
    result["comparison"] = comp
    errors = validate(result, registry)
    if args.write:
        with open(args.result, "w", encoding="utf-8") as f:
            json.dump(result, f, indent=2, ensure_ascii=False)
    print(json.dumps({"score": score, "counts": counts, "comparison": comp, "errors": errors}, indent=2))
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
