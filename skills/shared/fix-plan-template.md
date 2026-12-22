<!--
fix-plan-template.md v1.0. Written for a coding agent (Claude Code, Codex, Cursor).
Rules for the plan writer:
- One task per change set that a single commit can hold. Merge findings that touch the same file into one task, listing every finding id.
- Name real files when the repo was scanned; otherwise write "Location unknown (no repo access)" and describe where to look.
- Mark risky: yes when the task deletes pages, changes URLs, adds redirects, edits robots.txt or changes visible copy.
- Order: critical and site-wide first, then high, then cheap low-risk tasks.
- Every task has a verification step that re-uses the same evidence method as the finding.
-->
# FIXPLAN: {{SKILL_LABEL_OR_"Combined"}} · {{DOMAIN}} · {{RUN_ID}}

Generated {{DATE}} from `{{RESULT_JSON_PATH}}`.

## Instructions for the coding agent

1. Work on a new branch `seo-geo-aeo-fixes-{{YYYY-MM-DD}}`. Never commit to `main`.
2. Do the tasks in order. One commit per task, message: `fix({{TASK_ID}}): {{SHORT_TITLE}} [{{FINDING_IDS}}]`.
3. Skip tasks marked **Needs human decision** unless the approval note below says otherwise.
4. After each task run the project's build and tests. If either fails, revert that commit, mark the task `blocked` in this file with the error, and continue.
5. Do not invent facts, statistics, authors, dates, reviews or credentials. Where content is needed, add a clearly marked `TODO(owner):` placeholder.
6. Do not change wording on pages beyond what the task specifies.

## Summary

| Tasks | Risky | Needs human decision | Files touched |
|---|---|---|---|
| {{N}} | {{N}} | {{N}} | {{N}} |

Approval: {{"Pending" | "Approved by NAME on DATE: all tasks" | "Approved: T001-T004 only"}}

## Tasks

### {{TASK_ID}} · {{TITLE}}

- **Findings:** {{ID, ID}}
- **Priority:** {{critical|high|medium|low}} · **Effort:** {{S|M|L}} · **Risky:** {{yes (reason)|no}} · **Needs human decision:** {{yes (question)|no}}
- **Files:** `{{path}}`, `{{path}}` {{or "Location unknown (no repo access): look for …"}}
- **Affected URLs:** {{up to 5, then "and N more (see result.json)"}}

**Change:**
1. {{Concrete step}}
2. {{Concrete step}}

**Acceptance criteria:**
- [ ] {{Observable result, e.g. "GET /old-page returns 301 to /new-page in one hop"}}
- [ ] Build and tests pass.

**Verify with:** `{{exact command, e.g. python shared/scripts/crawl.py ... then seo_signals.py; finding ID passes}}`

**Status:** {{todo | done (commit SHA) | blocked (reason) | skipped (reason)}}

## Not planned

| Finding | Why not planned |
|---|---|
| {{ID}} | {{e.g. "Not assessed: login wall", "Business choice: training bots blocked on purpose", "Needs content from owner"}} |
