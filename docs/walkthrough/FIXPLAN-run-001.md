# FIXPLAN: Combined · public.test · run-001

Generated 2026-12-22 from the SEO, AEO and GEO audit results for http://public.test/.

> **How to use this file.** Open your website's code in Claude Code, Codex or Cursor and ask:
> "Follow FIXPLAN.md: do the tasks in order on a new branch, one commit per task."
> Review the changes before you merge them. Then run the audit again in the app to confirm what is fixed.

## Instructions for the coding agent

1. Work on a new branch `seo-geo-aeo-fixes-2026-12-22`. Never commit to `main`.
2. Do the tasks in order. One commit per task, message: `fix(<TASK_ID>): <short title> [<finding ids>]`.
3. Skip tasks marked **Needs human decision** unless the approval note below says otherwise.
4. After each task run the project's build and tests. If either fails, revert that commit, mark the task `blocked` in this file with the error, and continue.
5. Do not invent facts, statistics, authors, dates, reviews or credentials. Where content is needed, add a clearly marked `TODO(owner):` placeholder.
6. Do not change wording on pages beyond what the task specifies.

## Summary

| Tasks | Risky | Needs human decision | Files touched |
|---|---|---|---|
| 3 | 0 | 0 | 1 |

Approval: Pending

## Tasks

### SEO-T001 · Pages served over HTTP or HTTP not redirected to HTTPS

- **Findings:** SEO-CRAWL-CANONICAL, SEO-ONPAGE-TITLE-LENGTH, SEO-ONPAGE-DESC-LENGTH, SEO-ONPAGE-HEADINGS, SEO-ONPAGE-ALT, SEO-TECH-HTTPS, SEO-SOCIAL-TAGS, SEO-CONTENT-THIN
- **Priority:** high · **Effort:** S · **Risky:** no · **Needs human decision:** no
- **Files:** `app/layout.tsx`
- **Affected URLs:** http://public.test/services, http://public.test/about, http://public.test/faq, http://public.test/

**Change:**
1. Add the missing element to the shared page template.
2. Add the missing element to the shared page template.
3. Add the missing element to the shared page template.
4. Add the missing element to the shared page template.
5. Add the missing element to the shared page template.
6. Add the missing element to the shared page template.
7. Add the missing element to the shared page template.
8. Add the missing element to the shared page template.

**Acceptance criteria:**
- [ ] SEO-CRAWL-CANONICAL shows as Passed when the audit is run again
- [ ] SEO-ONPAGE-TITLE-LENGTH shows as Passed when the audit is run again
- [ ] SEO-ONPAGE-DESC-LENGTH shows as Passed when the audit is run again
- [ ] SEO-ONPAGE-HEADINGS shows as Passed when the audit is run again
- [ ] SEO-ONPAGE-ALT shows as Passed when the audit is run again
- [ ] SEO-TECH-HTTPS shows as Passed when the audit is run again
- [ ] SEO-SOCIAL-TAGS shows as Passed when the audit is run again
- [ ] SEO-CONTENT-THIN shows as Passed when the audit is run again
- [ ] Build and tests pass.

**Verify with:** run the SEO audit again in the app; SEO-CRAWL-CANONICAL, SEO-ONPAGE-TITLE-LENGTH, SEO-ONPAGE-DESC-LENGTH, SEO-ONPAGE-HEADINGS, SEO-ONPAGE-ALT, SEO-TECH-HTTPS, SEO-SOCIAL-TAGS, SEO-CONTENT-THIN pass under the same check.

**Status:** todo

### AEO-T001 · Informational pages lack question-style headings

- **Findings:** AEO-ANSWER-QHEADINGS, AEO-ANSWER-DIRECT, AEO-FORMAT-DEFINITIONS, AEO-ENTITY-CLARITY, AEO-VOICE-READABILITY
- **Priority:** medium · **Effort:** S · **Risky:** no · **Needs human decision:** no
- **Files:** `app/layout.tsx`
- **Affected URLs:** http://public.test/, http://public.test/services, http://public.test/about, http://public.test/faq

**Change:**
1. Add the missing element to the shared page template.
2. Add the missing element to the shared page template.
3. Add the missing element to the shared page template.
4. Add the missing element to the shared page template.
5. Add the missing element to the shared page template.

**Acceptance criteria:**
- [ ] AEO-ANSWER-QHEADINGS shows as Passed when the audit is run again
- [ ] AEO-ANSWER-DIRECT shows as Passed when the audit is run again
- [ ] AEO-FORMAT-DEFINITIONS shows as Passed when the audit is run again
- [ ] AEO-ENTITY-CLARITY shows as Passed when the audit is run again
- [ ] AEO-VOICE-READABILITY shows as Passed when the audit is run again
- [ ] Build and tests pass.

**Verify with:** run the AEO audit again in the app; AEO-ANSWER-QHEADINGS, AEO-ANSWER-DIRECT, AEO-FORMAT-DEFINITIONS, AEO-ENTITY-CLARITY, AEO-VOICE-READABILITY pass under the same check.

**Status:** todo

### GEO-T001 · Main content needs JavaScript to appear (not in raw HTML)

- **Findings:** GEO-ACCESS-LLMSTXT, GEO-ACCESS-NOJS, GEO-CITE-AUTHOR, GEO-CITE-TRUST-PAGES, GEO-CLAIM-FACTS-PAGE, GEO-ENTITY-ORG-SCHEMA, GEO-ENTITY-NAME, GEO-ENTITY-SAMEAS, GEO-FRESH-DATES
- **Priority:** medium · **Effort:** S · **Risky:** no · **Needs human decision:** no
- **Files:** `app/layout.tsx`
- **Affected URLs:** http://public.test/about, http://public.test/faq, http://public.test/, http://public.test/services

**Change:**
1. Add the missing element to the shared page template.
2. Add the missing element to the shared page template.
3. Add the missing element to the shared page template.
4. Add the missing element to the shared page template.
5. Add the missing element to the shared page template.
6. Add the missing element to the shared page template.
7. Add the missing element to the shared page template.
8. Add the missing element to the shared page template.
9. Add the missing element to the shared page template.

**Acceptance criteria:**
- [ ] GEO-ACCESS-LLMSTXT shows as Passed when the audit is run again
- [ ] GEO-ACCESS-NOJS shows as Passed when the audit is run again
- [ ] GEO-CITE-AUTHOR shows as Passed when the audit is run again
- [ ] GEO-CITE-TRUST-PAGES shows as Passed when the audit is run again
- [ ] GEO-CLAIM-FACTS-PAGE shows as Passed when the audit is run again
- [ ] GEO-ENTITY-ORG-SCHEMA shows as Passed when the audit is run again
- [ ] GEO-ENTITY-NAME shows as Passed when the audit is run again
- [ ] GEO-ENTITY-SAMEAS shows as Passed when the audit is run again
- [ ] GEO-FRESH-DATES shows as Passed when the audit is run again
- [ ] Build and tests pass.

**Verify with:** run the GEO audit again in the app; GEO-ACCESS-LLMSTXT, GEO-ACCESS-NOJS, GEO-CITE-AUTHOR, GEO-CITE-TRUST-PAGES, GEO-CLAIM-FACTS-PAGE, GEO-ENTITY-ORG-SCHEMA, GEO-ENTITY-NAME, GEO-ENTITY-SAMEAS, GEO-FRESH-DATES pass under the same check.

**Status:** todo

## Not planned

| Finding | Why not planned |
|---|---|
| SEO-ONPAGE-HREFLANG | Not assessed: Doesn't apply to this site. |
| SEO-TECH-CWV | Not assessed: A measuring tool was unavailable during this run. |
| SEO-TECH-HSTS | Not assessed: Doesn't apply to this site. |
| SEO-CONTENT-KEYWORDS | Not assessed: Needs information you haven't given yet (for example, target keywords). |
| AEO-ANSWER-COVERAGE | Not assessed: Needs information you haven't given yet (for example, target keywords). |
| AEO-SCHEMA-FAQ | Not assessed: Doesn't apply to this site. |
| AEO-SCHEMA-QAPAGE | Not assessed: Doesn't apply to this site. |
| AEO-SCHEMA-HOWTO | Not assessed: Doesn't apply to this site. |
| AEO-VOICE-SPEAKABLE | Not assessed: Doesn't apply to this site. |
| AEO-LOCAL-NAP | Not assessed: Doesn't apply to this site. |
| AEO-LOCAL-SCHEMA | Not assessed: Doesn't apply to this site. |
| GEO-ACCESS-FIREWALL | Not assessed: A measuring tool was unavailable during this run. |
| GEO-CITE-STATS | Not assessed: Doesn't apply to this site. |
| GEO-CITE-OUTBOUND | Not assessed: Doesn't apply to this site. |
