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
    out_cats, num, den = [], 0.0, 0.0
    for name, w in weights.items():
        c = cats[name]
        score = None if c["assessed"] == 0 else round(max(0.0, 100 - c["ded"]), 1)
        out_cats.append({"category": name, "weight": w, "score": score, "assessed_checks": c["assessed"],
                         "not_assessed_checks": c["na"]})
        if score is not None:
            num += w * score
            den += w
    overall = round(num / den, 1) if den else None
    return {"overall": overall, "method": "scoring.md v1.0", "categories": out_cats}, counts


def compare(cur: dict, prev: dict) -> dict:
    p = {f["id"]: f for f in prev["findings"]}
    out = {"previous_run_id": prev["audit"]["run_id"], "previous_score": prev["score"]["overall"],
           "score_change": None, "fixed": [], "still_open": [], "regressed": [], "new": [], "not_comparable": []}
    if cur["score"]["overall"] is not None and prev["score"]["overall"] is not None:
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
