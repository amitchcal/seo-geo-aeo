<!--
report-template.md v1.0. Fill every {{placeholder}}. Delete guidance comments.
Audience: site owners and agencies, not developers. Plain language first, technical detail in the evidence lines.
Never promise rankings, rich results or AI citations; see scoring.md section 6.
-->
# {{SKILL_LABEL}} audit: {{DOMAIN}}

| | |
|---|---|
| Site | {{URL}} |
| Run | {{RUN_ID}} · {{DATE}} |
| Score | **{{OVERALL_SCORE}} / 100** {{SCORE_CHANGE_OR_BLANK}} |
| Checks assessed | {{ASSESSED}} of {{TOTAL_CHECKS}} ({{ASSESSED_PCT}}%) |
| Pages crawled | {{PAGES_FETCHED}} (cap {{MAX_PAGES}}, {{DELAY_S}} s delay, robots.txt respected) |
| Repo reviewed | {{REPO_OR_"Not supplied"}} |

## Summary

{{TWO_TO_FOUR_SENTENCES: what is working, the biggest barrier, the first thing to fix. Plain language.}}

| Severity | Count |
|---|---|
| Critical | {{N}} |
| High | {{N}} |
| Medium | {{N}} |
| Low | {{N}} |
| Info | {{N}} |
| Passed | {{N}} |
| Not assessed | {{N}} |

### Category scores

| Category | Score | Checks assessed |
|---|---|---|
| {{CATEGORY}} | {{SCORE_OR_"Not assessed"}} | {{A}} / {{A+N}} |

<!-- Only when a previous run exists -->
### Change since {{PREVIOUS_RUN_ID}}

Fixed: {{N}} · Still open: {{N}} · Regressed: {{N}} · New: {{N}} · Not comparable: {{N}}

## Findings

<!-- Order: critical → info. One block per fail/warn finding. -->

### {{ID}} · {{TITLE}}

**Severity:** {{SEVERITY}} · **Status:** {{fail|warn}} · **Confidence:** {{high|medium|low}} · **Pages affected:** {{AFFECTED_COUNT}}

**Why it matters:** {{IMPACT, eligibility-and-signals wording}}

**Evidence** ({{EVIDENCE_METHOD}}):
- `{{URL}}`: {{DETAIL}} {{VALUE}}
- {{up to 5 lines; "and N more" with the full list in result.json}}

**Recommended fix:** {{RECOMMENDATION}} → see FIXPLAN task {{TASK_ID}}

## Passed checks

{{ID}} {{TITLE}}; one line each.

## Not assessed

| Check | Reason | What would let us assess it |
|---|---|---|
| {{ID}} {{TITLE}} | {{CODE}}: {{DETAIL}} | {{e.g. "Supply a PageSpeed API key", "Give repo access", "Allow SiteAuditBot in robots.txt"}} |

## Related checks owned by other audits

| Finding id | Owned by | Why it matters here |
|---|---|---|
| {{ID}} | {{SKILL}} | {{WHY}} |

## Method and limits

- Crawled with user agent `{{USER_AGENT}}`, obeying robots.txt, at most {{MAX_PAGES}} pages, {{DELAY_S}} s between requests. Pages behind logins were not accessed.
- Raw HTML only unless stated; JavaScript-rendered checks used {{RENDER_METHOD_OR_"not available"}}.
- Structured data checked against a fixed rule table, not Google's live Rich Results Test.
- {{ANY_OTHER_LIMIT_THIS_RUN}}

---
*These findings improve eligibility and signals for search engines, answer engines and AI assistants. No audit can guarantee rankings, rich results, answer selection or AI citations; those depend on factors outside the site owner's control.*
