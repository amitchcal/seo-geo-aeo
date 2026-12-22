-- Phase 2: sites, audit runs and stored results.
-- Results follow the shared report schema (report-schema.json 1.0.0): one
-- result per skill per run, one finding per stable check id.

create table audit.repo_sources (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references audit.organizations(id) on delete cascade,
  kind            text not null check (kind in ('github_app', 'upload')),
  installation_id bigint,          -- GitHub App installation; tokens are minted per run, never stored
  repo_full_name  text,
  storage_path    text,            -- uploaded zip in Storage
  expires_at      timestamptz,     -- uploads are deleted 7 days after the last run
  created_at      timestamptz not null default now(),
  check ((kind = 'github_app' and installation_id is not null and repo_full_name is not null)
      or (kind = 'upload' and storage_path is not null))
);

create table audit.sites (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references audit.organizations(id) on delete cascade,
  url            text not null check (url ~ '^https?://'),
  host           text not null,
  label          text not null check (char_length(label) between 1 and 120),
  repo_source_id uuid references audit.repo_sources(id) on delete set null,
  created_by     uuid references auth.users(id),
  created_at     timestamptz not null default now(),
  archived_at    timestamptz
);
create unique index sites_org_host_idx on audit.sites(org_id, host) where archived_at is null;
create index sites_org_idx on audit.sites(org_id);

create table audit.audit_runs (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references audit.organizations(id) on delete cascade,
  site_id            uuid not null references audit.sites(id) on delete cascade,
  reservation_id     uuid not null unique references audit.run_reservations(id),
  run_label          text not null,        -- run-001, run-002 ... per site, as in the shared schema
  skills             text[] not null check (skills <@ array['seo-audit', 'aeo-audit', 'geo-audit'] and cardinality(skills) between 1 and 3),
  trigger            text not null check (trigger in ('manual', 'schedule', 'reaudit')),
  baseline_run_id    uuid references audit.audit_runs(id),
  status             text not null default 'queued'
                     check (status in ('queued', 'crawling', 'analyzing', 'scoring', 'saving', 'done', 'failed')),
  error_code         text,
  pages_crawled      int not null default 0,
  plan_snapshot      jsonb not null,       -- limits copied at start; the worker never reads limits from the request
  skill_versions     jsonb,
  input_tokens       bigint not null default 0,
  output_tokens      bigint not null default 0,
  cache_read_tokens  bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  usd_cost           numeric(10, 4) not null default 0,
  crawl_ms           int not null default 0,
  requested_by       uuid references auth.users(id),
  created_at         timestamptz not null default now(),
  started_at         timestamptz,
  finished_at        timestamptz,
  unique (site_id, run_label)
);
create index audit_runs_site_idx on audit.audit_runs(site_id, created_at desc);
create index audit_runs_active_idx on audit.audit_runs(org_id) where status not in ('done', 'failed');

create table audit.run_events (
  id      bigserial primary key,
  run_id  uuid not null references audit.audit_runs(id) on delete cascade,
  stage   text not null,
  message text not null,
  pct     int check (pct between 0 and 100),
  at      timestamptz not null default now()
);
create index run_events_run_idx on audit.run_events(run_id, id);

create table audit.audit_results (
  run_id         uuid not null references audit.audit_runs(id) on delete cascade,
  skill          text not null check (skill in ('seo-audit', 'aeo-audit', 'geo-audit')),
  score          numeric(5, 2) check (score between 0 and 100),   -- null when nothing could be assessed
  schema_version text not null,
  report         jsonb not null,                                   -- validated against report-schema.json
  created_at     timestamptz not null default now(),
  primary key (run_id, skill)
);

create table audit.findings (
  run_id          uuid not null references audit.audit_runs(id) on delete cascade,
  skill           text not null,
  check_id        text not null,           -- stable id, e.g. SEO-CRAWL-CANONICAL
  category        text not null,
  title           text not null,
  status          text not null check (status in ('fail', 'warn', 'pass', 'not_assessed')),
  severity        text not null check (severity in ('critical', 'high', 'medium', 'low', 'info', 'none')),
  evidence_method text not null,
  affected_urls   text[] not null default '{}',
  affected_count  int not null default 0,
  impact          text,
  recommendation  text,
  primary key (run_id, check_id)
);
create index findings_open_idx on audit.findings(run_id, severity) where status in ('fail', 'warn');

create table audit.fix_plans (
  run_id       uuid not null references audit.audit_runs(id) on delete cascade,
  scope        text not null check (scope in ('seo-audit', 'aeo-audit', 'geo-audit', 'all')),
  storage_path text not null,
  sha256       text not null,
  created_at   timestamptz not null default now(),
  primary key (run_id, scope)
);

-- ---------------------------------------------------------------------------
-- Site and run functions (server-only)
-- ---------------------------------------------------------------------------

-- Add a site within the plan's site limit (LE-01). The caller has already
-- normalized the URL and passed the SSRF check.
create or replace function audit.add_site(p_org uuid, p_user uuid, p_url text, p_host text, p_label text)
returns table (ok boolean, reason text, site_id uuid, sites_used int, sites_limit int)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  e record;
  n int;
  existing uuid;
  sid uuid;
begin
  perform 1 from audit.organizations where id = p_org for update;  -- serialize adds per workspace
  select * into e from audit.org_entitlement(p_org);
  select count(*) into n from audit.sites where org_id = p_org and archived_at is null;
  if e.mode <> 'full' then
    return query select false, e.reason, null::uuid, n, e.sites; return;
  end if;
  select id into existing from audit.sites where org_id = p_org and host = lower(p_host) and archived_at is null;
  if existing is not null then
    return query select false, 'duplicate_site'::text, existing, n, e.sites; return;
  end if;
  if n >= e.sites then
    return query select false, 'site_limit'::text, null::uuid, n, e.sites; return;
  end if;
  insert into audit.sites(org_id, url, host, label, created_by)
  values (p_org, p_url, lower(p_host), trim(p_label), p_user) returning id into sid;
  insert into audit.audit_log(org_id, actor, action, target) values (p_org, p_user, 'site.added', sid::text);
  return query select true, 'added'::text, sid, n + 1, e.sites;
end $$;

-- Start an audit run: site belongs to the workspace, one active run per site,
-- concurrent runs within plan (LE-03), then reserve one run credit (LE-02).
create or replace function audit.start_run(
  p_org uuid, p_user uuid, p_site uuid, p_skills text[], p_trigger text default 'manual', p_now timestamptz default now())
returns table (ok boolean, reason text, run_id uuid, run_label text, runs_used int, runs_limit int, resets_at timestamptz)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  e record;
  r record;
  active int;
  baseline uuid;
  label text;
  rid uuid;
begin
  perform 1 from audit.organizations where id = p_org for update;  -- serialize starts per workspace
  if not exists (select 1 from audit.sites where id = p_site and org_id = p_org and archived_at is null) then
    return query select false, 'unknown_site'::text, null::uuid, null::text, 0, 0, null::timestamptz; return;
  end if;
  if p_skills is null or cardinality(p_skills) = 0
     or not (p_skills <@ array['seo-audit', 'aeo-audit', 'geo-audit']) then
    return query select false, 'invalid_skills'::text, null::uuid, null::text, 0, 0, null::timestamptz; return;
  end if;
  if exists (select 1 from audit.audit_runs where site_id = p_site and status not in ('done', 'failed')) then
    return query select false, 'site_busy'::text, null::uuid, null::text, 0, 0, null::timestamptz; return;
  end if;
  select * into e from audit.org_entitlement(p_org, p_now);
  select count(*) into active from audit.audit_runs where org_id = p_org and status not in ('done', 'failed');
  if e.mode = 'full' and active >= e.concurrent_runs then
    return query select false, 'concurrency'::text, null::uuid, null::text, 0, e.runs_per_month, e.window_end; return;
  end if;

  select * into r from audit.reserve_run(p_org, p_user, p_now);
  if not r.ok then
    return query select false, r.reason, null::uuid, null::text, r.runs_used, r.runs_limit, r.resets_at; return;
  end if;

  select id into baseline from audit.audit_runs
   where site_id = p_site and status = 'done' order by created_at desc limit 1;
  select 'run-' || lpad((count(*) + 1)::text, 3, '0') into label from audit.audit_runs where site_id = p_site;

  insert into audit.audit_runs(org_id, site_id, reservation_id, run_label, skills, trigger, baseline_run_id, plan_snapshot, requested_by)
  values (p_org, p_site, r.reservation_id, label, p_skills, p_trigger, baseline,
          jsonb_build_object('plan_code', e.plan_code, 'pages_per_run', e.pages_per_run, 'exports', e.exports),
          p_user)
  returning id into rid;
  insert into audit.run_events(run_id, stage, message, pct) values (rid, 'queued', 'Waiting to start', 0);
  return query select true, 'started'::text, rid, label, r.runs_used, r.runs_limit, r.resets_at;
end $$;

-- Finish a run. Success consumes the credit; any failure before results are saved returns it.
create or replace function audit.finish_run(p_run uuid, p_ok boolean, p_error_code text default null)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  run audit.audit_runs;
begin
  select * into run from audit.audit_runs where id = p_run for update;
  if not found or run.status in ('done', 'failed') then return false; end if;
  update audit.audit_runs
     set status = case when p_ok then 'done' else 'failed' end,
         error_code = case when p_ok then null else coalesce(p_error_code, 'unknown') end,
         finished_at = now()
   where id = p_run;
  perform audit.settle_run(run.reservation_id, case when p_ok then 'consumed' else 'released' end);
  insert into audit.run_events(run_id, stage, message, pct)
  values (p_run, case when p_ok then 'done' else 'failed' end,
          case when p_ok then 'Audit complete' else 'Audit stopped' end, case when p_ok then 100 else null end);
  return true;
end $$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table audit.repo_sources  enable row level security;
alter table audit.sites         enable row level security;
alter table audit.audit_runs    enable row level security;
alter table audit.run_events    enable row level security;
alter table audit.audit_results enable row level security;
alter table audit.findings      enable row level security;
alter table audit.fix_plans     enable row level security;

create policy sites_read on audit.sites for select using (audit.is_member(org_id));
create policy runs_read on audit.audit_runs for select using (audit.is_member(org_id));
create policy run_events_read on audit.run_events for select
  using (exists (select 1 from audit.audit_runs r where r.id = run_id and audit.is_member(r.org_id)));
create policy results_read on audit.audit_results for select
  using (exists (select 1 from audit.audit_runs r where r.id = run_id and audit.is_member(r.org_id)));
create policy findings_read on audit.findings for select
  using (exists (select 1 from audit.audit_runs r where r.id = run_id and audit.is_member(r.org_id)));
-- repo_sources and fix_plans: server only (downloads go through signed URLs).

revoke execute on function
  audit.add_site(uuid, uuid, text, text, text),
  audit.start_run(uuid, uuid, uuid, text[], text, timestamptz),
  audit.finish_run(uuid, boolean, text)
from public, anon, authenticated;
grant execute on function
  audit.add_site(uuid, uuid, text, text, text),
  audit.start_run(uuid, uuid, uuid, text[], text, timestamptz),
  audit.finish_run(uuid, boolean, text)
to service_role;
