# SiteAudit (working name)

Web app that runs the SEO, AEO, GEO and website quality audit skills for customers, shows results,
and hands out fix plans. Build plan: https://claude.ai/artifact/XEurP3mSKZEtyCrmFD9218

Stack: Next.js 15 (App Router, TypeScript), Supabase (Postgres, Auth, Storage),
Vercel. Audit worker: Trigger.dev, running the skills' own Python scripts.

This app takes no payments. It is one module of a larger website and SEO suite: the parent
product owns billing and assigns each workspace a plan (a usage profile) through the
integration API, or a customer applies a license key.

## Status

| Phase | State |
| --- | --- |
| 1. Auth and licensing | Done: sign-in, workspaces, 7-day trial, plans, run reservation, integration API, license keys, T-01 tests |
| 2. Site and audit models | Done: sites, audit runs, results tables, add-site and choose-audit screens, SSRF-guarded fetcher, T-02 tests |
| 3. Skill runner and queue | Done: worker pipeline (crawl, fixed-rule draft, Claude review, finalize), egress proxy, retries, cost per run, T-02 worker tests, T-03 schema tests |
| 4. Results UI | Done: live progress stages, overall score, three audit summaries, top 5 priorities, expandable findings per audit, site history |
| 5. Fix plans and exports | Done: FIXPLAN.md per audit and combined (Claude Code / Codex ready), report.md and PDF exports gated by the plan's exports flag |
| 6. Re-audit comparison | Done: "Since your last audit" view (fixed, still open, new per audit, score change), score trend charts on the site page |
| 7. Scheduling and email | Done: weekly or monthly schedules per site (cadence set by the plan), 15-minute tick that runs each slot at most once, summary and failure emails through Resend, sent once per run |
| 8. Polish and agency dashboard | Done: sites overview as agency dashboard (needs-attention first, score change, open critical issues, schedule, search), empty, error, not-found and loading states, T-04 end-to-end test (`tests/walkthrough.test.ts`) |
| 9. Website quality and market research | Done: fourth audit (`quality-audit`: accessibility, security basics, privacy, ease of use, finishing touches), market research per site, "Your search team" view, copy-ready fix instructions. Needs migration `0006` before this version is deployed |
| 10. Screenshots, marks and visitor reviews | Done: first-screen screenshots on computer and phone, issues marked as accepted or a false alarm, AI reviews as four visitor types. Needs migration `0007` before this version is deployed |

## Set up

1. Create a Supabase project (Mumbai region). In SQL editor run the files in `supabase/migrations/` in order
   (or `supabase db push` with the Supabase CLI).
2. Supabase Auth: enable Email (magic link) and Google; add `<APP_URL>/auth/callback` to redirect URLs.
3. Generate an integration key (`openssl rand -hex 32`) for `INTEGRATION_API_KEYS`.
4. `cp .env.example .env.local`, fill in, then `npm install && npm run dev`.
5. Worker: create a Trigger.dev project, set `TRIGGER_PROJECT_REF` and `TRIGGER_SECRET_KEY`, add the
   worker env vars (Supabase service key, `ANTHROPIC_API_KEY`) in Trigger.dev, then `npx trigger.dev@latest deploy`.
   For local development without a queue, set `AUDIT_QUEUE=inline`.

## How an audit runs

1. `start_run` reserves one audit credit and writes the run (site, skills, page cap from the plan).
2. The queue job (`src/trigger/audit-run.ts`) receives only the run id and calls `processRun`.
3. `run_audit.py` crawls the site and collects evidence. Every request the scripts make goes through a
   local proxy (`src/worker/egress-proxy.ts`) that refuses private and internal addresses, per redirect hop.
   `integrity_signals.py` checks whether the site's own claims, markup, dates and links hold up
   (at most 20 extra requests). What the evidence behind each rule supports: `skills/shared/evidence.md`.
4. `draft_result.py` decides the mechanical checks by fixed rules, so re-audits stay comparable.
5. Claude reviews only the checks that need judgment, with the skill's own SKILL.md as instructions,
   and writes the plain-language texts. Guards in code: only listed checks change, "not assessed" never
   becomes "pass".
6. `finalize.py` computes scores and the comparison with the previous run; the app re-validates against
   `report-schema.json`; results, findings, tokens and cost are saved in one transaction.
7. Failure: up to 3 attempts with backoff, then the run is marked failed and the credit is returned.

Skills are vendored in `./skills` by `scripts/sync-skills.sh` (versions in `skills/VERSIONS`, stored per run).
5. License keys: `DATABASE_URL=… LICENSE_KEY_PEPPER=… npx tsx scripts/mint-license-key.ts growth 365 5 "launch offer"`.

## Market research

- `/sites/<id>/research`: business name, offer, market and up to 3 rival sites. The Trigger.dev task `research-run` reads the own site and the rivals through the same egress proxy, asks Claude (with web search) 15 buyer questions three times each (plus one by name), counts how often the business is named or used as a source, then writes gaps, ideas and one page brief.
- Code, not the model, decides whether the business was named or its site cited, and drops any address that wasn't crawled.
- It measures Claude's answers only, not ChatGPT, Gemini or Copilot. Ideas are judgements, not search volumes.
- Limits: 10 reports a day per workspace, one at a time per site. One attempt, so a failure is not paid for twice.

## Screenshots, visitor reviews and marks

- After an audit, the `run-screens` job photographs the first screen of the home page and up to two pages with the most issues. Images are kept in the database for a site's three newest photographed audits. A failure here never affects the audit.
- `visitor-review` runs only when someone presses the button. Claude reads the screenshots and page text as four visitor types. At most 10 per workspace per day.
- Both run Chromium on a 2 GB Trigger.dev machine (`medium-1x`), and all its traffic goes through the egress proxy. Locally, set `CHROMIUM_PATH`.
- A mark belongs to the site and the check, so later audits keep it. It leaves the to-do lists and fix plans, never changes the score, and lapses if the issue becomes more serious or spreads to more pages.

## Scheduled audits and emails

- One schedule per site: every week or every month, with the audits to run. The plan decides what is allowed (trial: none, Starter: monthly, Growth and Agency: weekly). Each scheduled run counts as one audit.
- The Trigger.dev task `schedule-tick` (`src/trigger/schedule-tick.ts`) runs every 15 minutes. `claim_due_schedules` moves each due schedule to its next slot before the run starts, so a slot never runs twice. Missed slots are skipped, not replayed. Slots run at 03:00 UTC (08:30 IST).
- A slot that can't start (month used up, site busy, plan inactive) is recorded and shown on the site page. A schedule the plan no longer allows is paused.
- After a scheduled run finishes, members who ticked "Email me a summary" get one email (score, change since last audit, top 3 fixes, link). A failed run sends a plain note. Recipients are always workspace members, never typed addresses.
- Email goes through Resend. Set `RESEND_API_KEY` and `EMAIL_FROM` (a sender on a domain verified in Resend). Without them emails are only logged.
- No Trigger.dev? Call `POST /api/cron/schedules` with `Authorization: Bearer $CRON_SECRET` from any cron every 15 minutes.

## How licensing works

All entitlement rules live in SQL functions in `0001_licensing.sql`; the app calls them
through `src/lib/licensing`. Clients cannot write any licensing table (row-level security,
functions granted to `service_role` only).

- `org_entitlement`: plan limits and mode (`full`, `read_only`, `none`) from subscription status.
- `reserve_run` / `settle_run`: atomic run credit. Released on failure, consumed when results are saved.
- `assign_plan`: sets plan and status (active, suspended, expired); called by the integration API or an admin.
- `redeem_license`: one-time keys, stored as peppered SHA-256 hashes.

## Before going live

What is built and tested here, and what needs accounts that only the owner can create:

| Needed | Where to enter it | Used for |
| --- | --- | --- |
| Supabase project (Mumbai) | Run `supabase/migrations/*.sql` in order. Everything lives in the `audit` schema, so the project can be shared with other apps. Add `audit` under Project Settings > Data API > Exposed schemas. Put the URL and keys in the host's environment variables | Sign-in, data |
| Anthropic API key | `ANTHROPIC_API_KEY` in the Trigger.dev project's environment variables | Claude review step |
| Trigger.dev project | `TRIGGER_PROJECT_REF`, `TRIGGER_SECRET_KEY`; deploy with `npx trigger.dev@latest deploy` | Background audits and the schedule tick |
| Waiting jobs | none | If `TRIGGER_SECRET_KEY` is missing or wrong on the website, audits, research and visitor reviews still start: the worker's `pickup-tick` collects them every 2 minutes |
| Resend account and verified sending domain | `RESEND_API_KEY`, `EMAIL_FROM` | Summary emails |
| Legal text | Replace `[PLACEHOLDER: legal text to be supplied by counsel]` in `/privacy`, `/terms` and emails | Legal pages |

Keys go only into the hosting dashboards' environment settings, never into the repository.

## Testing

```bash
npm run db:test:start          # or any disposable Postgres 15+
TEST_DATABASE_URL=postgresql://postgres@localhost:54329/audit_test npm test
```

The suite wipes and rebuilds that database from the migrations on every run.

## Integration API (for the parent product)

All calls need `Authorization: Bearer <one of INTEGRATION_API_KEYS>`. Workspaces are keyed by
the parent's customer id (`external_ref`).

| Method and path | Body | Effect |
| --- | --- | --- |
| `POST /api/integration/v1/workspaces` | `external_ref, name, owner_email, kind?, country?, plan?: {plan_code, status?, period_end?}` | Creates the workspace and owner once (no trial); applies the plan if given. 201 new, 200 existing |
| `PUT /api/integration/v1/workspaces/{external_ref}/plan` | `plan_code, status (active, suspended, expired), period_end?` | Sets the plan; usage this month is kept |
| `GET /api/integration/v1/workspaces/{external_ref}` | none | Plan, limits, mode and audits used this month |

Plan codes: `starter`, `growth`, `agency` (see the `plans` table). To embed the app in the
parent's pages, list the parent's origins in `EMBED_ALLOWED_ORIGINS`.
