#!/usr/bin/env python3
"""Validate JSON-LD found by the crawl against a fixed rule table.

Usage: python schema_check.py --crawl ./crawl > schema.json

What it checks, per page and per item:
  - JSON syntax (parse errors with line/col)
  - @context points at schema.org
  - required and recommended properties for common types (table below)
  - date fields are ISO 8601, URL fields are absolute
  - FAQPage/QAPage question text appears in the page's visible text
    (search engines require markup to match visible content)
  - microdata / RDFa presence is reported but not validated

What it does NOT do: full schema.org vocabulary validation or Google's live Rich
Results Test. The SKILL tells the model to say so in the report.
Rule table reflects Google Search Central docs as checked on 2026-12-21.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import auditlib as A  # noqa: E402

RULES = {
    # type: (required, recommended)
    "Article": ([], ["headline", "image", "datePublished", "dateModified", "author"]),
    "NewsArticle": ([], ["headline", "image", "datePublished", "dateModified", "author"]),
    "BlogPosting": ([], ["headline", "image", "datePublished", "dateModified", "author"]),
    "Product": (["name"], ["image", "description", "offers", "brand", "sku", "aggregateRating", "review"]),
    "Offer": (["price", "priceCurrency"], ["availability", "url"]),
    "Organization": (["name"], ["url", "logo", "sameAs", "contactPoint", "address", "description"]),
    "LocalBusiness": (["name", "address"], ["telephone", "url", "geo", "openingHoursSpecification", "priceRange", "image"]),
    "Person": (["name"], ["url", "sameAs", "jobTitle", "worksFor", "image"]),
    "WebSite": (["name", "url"], ["publisher"]),
    "WebPage": ([], ["name", "datePublished", "dateModified"]),
    "BreadcrumbList": (["itemListElement"], []),
    "FAQPage": (["mainEntity"], []),
    "QAPage": (["mainEntity"], []),
    "Question": (["name"], []),
    "Answer": (["text"], []),
    "HowTo": (["name", "step"], ["totalTime", "supply", "tool", "image"]),
    "Event": (["name", "startDate", "location"], ["endDate", "eventStatus", "offers", "organizer", "image"]),
    "Review": (["itemReviewed", "author", "reviewRating"], []),
    "VideoObject": (["name", "thumbnailUrl", "uploadDate"], ["description", "duration", "contentUrl"]),
    "Recipe": (["name", "image"], ["recipeIngredient", "recipeInstructions", "author", "datePublished"]),
    "Course": (["name", "description"], ["provider"]),
    "SoftwareApplication": (["name"], ["offers", "aggregateRating", "operatingSystem", "applicationCategory"]),
}
LOCALBUSINESS_SUBTYPES = re.compile(r"(Store|Restaurant|Dentist|Physician|Attorney|LegalService|Agency|Hotel|"
                                    r"ProfessionalService|FinancialService|AutoDealer|HealthClub|RealEstateAgent)$")
# Google Search display status that changes how a finding is worded (not validity).
GOOGLE_DISPLAY_NOTES = {
    "FAQPage": "FAQ rich results stopped appearing in Google Search on 2026-05-07. Markup is still valid schema.org and can help machines read Q&A, but it no longer earns a Google rich result.",
    "HowTo": "HowTo rich results were removed from Google Search in 2023. Markup is still valid schema.org.",
    "SearchAction": "The sitelinks search box was retired by Google in November 2024.",
    # Google's June 2025 simplification of search result features (Search Central blog, 2025-06-12).
    "ClaimReview": "Google no longer shows ClaimReview rich results (2025). Fact Check Explorer may still use it.",
    "SpecialAnnouncement": "SpecialAnnouncement is no longer used by Google Search (2025).",
    "VehicleListing": "Vehicle listing rich results were retired by Google in 2025.",
    "EstimatedSalary": "Estimated salary rich results were retired by Google in 2025.",
    "LearningVideo": "Learning video rich results were retired by Google in 2025.",
}
DATE_FIELDS = {"datePublished", "dateModified", "uploadDate", "startDate", "endDate", "dateCreated"}
URL_FIELDS = {"url", "logo", "image", "thumbnailUrl", "contentUrl", "item"}
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$")


def norm(s: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", " ", s.lower()).split())


def check_item(item: dict, page_text: str, path: str = "") -> list[dict]:
    issues = []
    types = A.schema_types(item)
    for t in types:
        rule_t = "LocalBusiness" if (t not in RULES and LOCALBUSINESS_SUBTYPES.search(t)) else t
        req, rec = RULES.get(rule_t, ([], []))
        for prop in req:
            if prop not in item or item[prop] in ("", [], None):
                issues.append({"severity": "error", "type": t, "path": path, "problem": f"missing required property '{prop}'"})
        for prop in rec:
            if prop not in item:
                issues.append({"severity": "warning", "type": t, "path": path, "problem": f"missing recommended property '{prop}'"})
        if t in ("FAQPage", "QAPage"):
            qs = item.get("mainEntity", [])
            qs = qs if isinstance(qs, list) else [qs]
            for i, q in enumerate(qs):
                if not isinstance(q, dict):
                    continue
                name = q.get("name", "")
                if name and norm(name)[:80] not in page_text:
                    issues.append({"severity": "error", "type": t, "path": f"{path}mainEntity[{i}]",
                                   "problem": "question text not found in visible page text (markup must match visible content)",
                                   "value": name[:150]})
                if t == "QAPage" and "answerCount" not in q:
                    issues.append({"severity": "error", "type": t, "path": f"{path}mainEntity[{i}]",
                                   "problem": "QAPage Question missing required 'answerCount'"})
                ans = q.get("acceptedAnswer") or q.get("suggestedAnswer")
                if not ans:
                    issues.append({"severity": "error", "type": t, "path": f"{path}mainEntity[{i}]",
                                   "problem": "Question has no acceptedAnswer or suggestedAnswer"})
        if t == "BreadcrumbList":
            for i, el in enumerate(item.get("itemListElement", []) or []):
                if isinstance(el, dict) and ("position" not in el or "name" not in el and not isinstance(el.get("item"), dict)):
                    issues.append({"severity": "error", "type": t, "path": f"{path}itemListElement[{i}]",
                                   "problem": "ListItem needs position and name"})
    for k, v in item.items():
        if k in DATE_FIELDS and isinstance(v, str) and not ISO_DATE.match(v.strip()):
            issues.append({"severity": "error", "type": ",".join(types), "path": path + k,
                           "problem": "date is not ISO 8601", "value": v})
        if k in URL_FIELDS and isinstance(v, str) and v and not v.startswith(("http://", "https://")):
            issues.append({"severity": "warning", "type": ",".join(types), "path": path + k,
                           "problem": "URL is not absolute", "value": v})
        if isinstance(v, dict) and ("@type" in v):
            issues += check_item(v, page_text, f"{path}{k}.")
        elif isinstance(v, list):
            for i, x in enumerate(v):
                if isinstance(x, dict) and "@type" in x:
                    issues += check_item(x, page_text, f"{path}{k}[{i}].")
    return issues


def all_types(item, acc):
    if isinstance(item, dict):
        acc.update(A.schema_types(item)) if "@type" in item else None
        for v in item.values():
            all_types(v, acc)
    elif isinstance(item, list):
        for v in item:
            all_types(v, acc)
    return acc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--crawl", required=True)
    args = ap.parse_args()
    pages, type_counts = [], {}
    for fp in sorted(glob.glob(os.path.join(args.crawl, "parsed", "*.json"))):
        p = json.load(open(fp, encoding="utf-8"))
        text = norm(p.get("text", ""))
        page = {"url": p["url"], "parse_errors": p.get("jsonld_errors", []), "items": [],
                "microdata_types": sorted(set(p.get("microdata_types", []))), "rdfa_types": sorted(set(p.get("rdfa_types", [])))}
        for idx, item in enumerate(p.get("jsonld_items", [])):
            ctx = str(item.get("@context", ""))
            types = sorted(all_types(item, set()))
            for t in types:
                type_counts[t] = type_counts.get(t, 0) + 1
            issues = check_item(item, text)
            if "schema.org" not in ctx:
                issues.append({"severity": "error", "type": ",".join(A.schema_types(item)), "path": "@context",
                               "problem": "@context missing or not schema.org", "value": ctx[:100]})
            page["items"].append({"index": idx, "types": A.schema_types(item), "nested_types": types,
                                  "issues": issues, "google_display_notes": [GOOGLE_DISPLAY_NOTES[t] for t in types if t in GOOGLE_DISPLAY_NOTES],
                                  "sameAs": item.get("sameAs")})
        pages.append(page)
    summary = {
        "pages_checked": len(pages),
        "pages_with_jsonld": sum(1 for p in pages if p["items"]),
        "pages_with_parse_errors": sum(1 for p in pages if p["parse_errors"]),
        "type_counts": dict(sorted(type_counts.items(), key=lambda x: -x[1])),
        "error_count": sum(1 for p in pages for i in p["items"] for x in i["issues"] if x["severity"] == "error") +
                       sum(len(p["parse_errors"]) for p in pages),
        "warning_count": sum(1 for p in pages for i in p["items"] for x in i["issues"] if x["severity"] == "warning"),
        "limits": "Rule table covers common types only; not a full schema.org or Rich Results Test validation.",
    }
    print(json.dumps({"summary": summary, "pages": pages}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
