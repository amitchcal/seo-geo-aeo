# Scoring rules (v1.0)

Used by `scripts/finalize.py`, which computes every number below. The model never types a score by hand.

## 1. Every check is reported every run

Each skill reports **every** finding id it owns in `shared/finding-ids.json`, exactly once, with one status:

| Status | Meaning | Severity field |
|---|---|---|
| `fail` | The issue is present and clearly matters | critical / high / medium / low / info |
| `warn` | The issue is present but minor, partial, or needs a human to confirm intent | critical / high / medium / low / info |
| `pass` | The check ran and found no issue | `none` |
| `not_assessed` | The check could not run (blocked, login wall, rate limit, no repo, no API quota, input missing, not applicable) | `none`, plus `not_assessed_reason` |

Reporting passes and not-assessed items is what lets a re-audit prove a fix: an id that moves from `fail` to `pass` under the same `evidence_method` is "fixed".

## 2. Severity

Start from `default_severity` in the registry, then adjust by evidence, and state the reason in `impact`:

| Severity | Use when |
|---|---|
| critical | Blocks crawling, indexing or AI access for the whole site or its key pages (e.g. `Disallow: /` for Googlebot, robots.txt 5xx, home page noindex) |
| high | Removes eligibility for important pages, or affects 25%+ of pages (e.g. key pages 404, main content invisible without JavaScript) |
| medium | Weakens signals on many pages or on key pages |
| low | Hygiene; small or local effect |
| info | Awareness only; a business choice or an unconfirmed benefit (e.g. blocking AI training bots, llms.txt) |

Raise one level when the home page or a top-level navigation page is affected. Lower one level when only utility pages (login, cart, legal) are affected.

## 3. Deductions

For each `fail` or `warn`:

```
deduction = base[severity] × scope × confidence × status_factor
base:          critical 60, high 30, medium 15, low 6, info 0
scope:         1.0 if site-wide (affected_count = 0 means site-level) or affected ≥ 25% of pages fetched
               0.7 if 5% to 25% of pages
               0.4 if under 5% of pages
confidence:    high 1.0, medium 0.75, low 0.5
status_factor: fail 1.0, warn 0.6
```

## 4. Category and overall scores

- Category score = max(0, 100 − sum of deductions in that category), rounded to 1 decimal.
- A category where every check is `not_assessed` gets `score: null` and is left out of the overall score.
- Overall = weighted mean of assessed categories, weights from `finding-ids.json → categories`, re-normalised over the categories that were assessed.
- If fewer than 60% of a skill's checks were assessed, the headline must say "partial audit" and give the assessed share.

## 5. Comparing runs

`finalize.py --previous <old result.json>` matches findings by id:

| Previous | Now | Same `evidence_method`? | Result |
|---|---|---|---|
| fail / warn | pass | yes | **fixed** |
| fail / warn | fail / warn | yes | **still_open** (affected count change noted) |
| pass | fail / warn | yes | **regressed** |
| fail / warn | fail / warn with higher severity | yes | **regressed** |
| pass / absent | fail / warn | n/a | **new** (absent only) |
| any | not_assessed, or method changed | – | **not_comparable** (never counted as fixed) |

A fix only counts when the same evidence method no longer finds the issue. This stops the loop from claiming false wins.

## 6. Wording rule (applies to every score and finding)

Scores measure eligibility and signals, not outcomes. Never write that a change "will rank", "will be cited", "guarantees" or "ensures" a position, snippet or AI mention. Write "improves eligibility for…", "strengthens the signal that…", "removes a barrier to…".
