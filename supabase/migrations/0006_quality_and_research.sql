-- Fourth audit (website quality) and market research (AI visibility, rival pages, content ideas).
-- Additive: no existing row changes. Safe to run while the previous app version is live.

alter table audit.audit_runs drop constraint if exists audit_runs_skills_check;
alter table audit.audit_runs add constraint audit_runs_skills_check
  check (skills <@ array['seo-audit', 'aeo-audit', 'geo-audit', 'quality-audit'] and cardinality(skills) between 1 and 4);
alter table audit.schedules drop constraint if exists schedules_skills_check;
alter table audit.schedules add constraint schedules_skills_check
  check (skills <@ array['seo-audit', 'aeo-audit', 'geo-audit', 'quality-audit'] and cardinality(skills) between 1 and 4);
alter table audit.audit_results drop constraint if exists audit_results_skill_check;
alter table audit.audit_results add constraint audit_results_skill_check
  check (skill in ('seo-audit', 'aeo-audit', 'geo-audit', 'quality-audit'));
alter table audit.fix_plans drop constraint if exists fix_plans_scope_check;
alter table audit.fix_plans add constraint fix_plans_scope_check
  check (scope in ('seo-audit', 'aeo-audit', 'geo-audit', 'quality-audit', 'all'));

-- Same functions as before; only the list of audits changes.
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
     or not (p_skills <@ array['seo-audit', 'aeo-audit', 'geo-audit', 'quality-audit']) then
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

create or replace function audit.set_schedule(
  p_org uuid, p_user uuid, p_site uuid, p_cadence text, p_skills text[], p_notify boolean, p_now timestamptz default now())
returns table (ok boolean, reason text, next_run_at timestamptz)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
#variable_conflict use_column
declare
  e record;
  s audit.schedules;
  nxt timestamptz;
begin
  if not exists (select 1 from audit.sites where id = p_site and org_id = p_org and archived_at is null) then
    return query select false, 'unknown_site'::text, null::timestamptz; return;
  end if;
  if not exists (select 1 from audit.memberships where org_id = p_org and user_id = p_user) then
    return query select false, 'not_member'::text, null::timestamptz; return;
  end if;
  if p_cadence not in ('weekly', 'monthly') then
    return query select false, 'invalid_cadence'::text, null::timestamptz; return;
  end if;
  if p_skills is null or cardinality(p_skills) = 0 or not (p_skills <@ array['seo-audit', 'aeo-audit', 'geo-audit', 'quality-audit']) then
    return query select false, 'invalid_skills'::text, null::timestamptz; return;
  end if;
  select * into e from audit.org_entitlement(p_org, p_now);
  if e.mode <> 'full' then
    return query select false, coalesce(e.reason, 'plan_inactive')::text, null::timestamptz; return;
  end if;
  if audit.cadence_rank(e.schedule_cadence) = 0 then
    return query select false, 'schedule_not_in_plan'::text, null::timestamptz; return;
  end if;
  if audit.cadence_rank(p_cadence) > audit.cadence_rank(e.schedule_cadence) then
    return query select false, 'cadence_not_in_plan'::text, null::timestamptz; return;
  end if;

  select * into s from audit.schedules where site_id = p_site for update;
  -- Keep the current slot when only the audits or the email choice change.
  nxt := case when found and s.cadence = p_cadence and s.enabled then s.next_run_at
              else audit.next_schedule_time(p_cadence, p_now) end;
  insert into audit.schedules as t (site_id, org_id, cadence, skills, notify_user_ids, enabled, next_run_at, created_by, last_skip_reason)
  values (p_site, p_org, p_cadence, p_skills, case when p_notify then array[p_user] else '{}' end, true, nxt, p_user, null)
  on conflict (site_id) do update
     set cadence = excluded.cadence, skills = excluded.skills, enabled = true, next_run_at = nxt,
         last_skip_reason = null, updated_at = p_now,
         notify_user_ids = case when p_notify then array(select distinct u from unnest(t.notify_user_ids || p_user) u)
                                else array_remove(t.notify_user_ids, p_user) end;
  insert into audit.audit_log(org_id, actor, action, detail)
  values (p_org, p_user, 'schedule_set', jsonb_build_object('site', p_site, 'cadence', p_cadence, 'skills', p_skills));
  return query select true, 'saved'::text, nxt;
end $$;

-- ---------------------------------------------------------------------------
-- Market research: one report per request, produced by the background worker.
-- ---------------------------------------------------------------------------

create table audit.research_reports (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references audit.organizations(id) on delete cascade,
  site_id      uuid not null references audit.sites(id) on delete cascade,
  status       text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  inputs       jsonb not null,      -- brand, offer, market, rivals, as the user typed them
  report       jsonb,
  error_code   text,
  usd_cost     numeric(10, 4) not null default 0,
  attempts     int not null default 0,
  requested_by uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
create index research_site_idx on audit.research_reports(site_id, created_at desc);
create unique index research_one_active_idx on audit.research_reports(site_id) where status in ('queued', 'running');
alter table audit.research_reports enable row level security;
create policy research_read on audit.research_reports for select using (audit.is_member(org_id));

-- At most 10 reports per workspace per day: each one spends model credit.
create or replace function audit.start_research(p_org uuid, p_user uuid, p_site uuid, p_inputs jsonb, p_now timestamptz default now())
returns table (ok boolean, reason text, research_id uuid)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  e record;
  rid uuid;
begin
  perform 1 from audit.organizations where id = p_org for update;  -- serialize starts per workspace
  if not exists (select 1 from audit.sites where id = p_site and org_id = p_org and archived_at is null) then
    return query select false, 'unknown_site'::text, null::uuid; return;
  end if;
  select * into e from audit.org_entitlement(p_org, p_now);
  if e.mode <> 'full' then
    return query select false, coalesce(e.reason, 'plan_inactive')::text, null::uuid; return;
  end if;
  -- A worker that died leaves its report open; close it so the site is not stuck.
  update audit.research_reports set status = 'failed', error_code = 'timed_out', finished_at = p_now
   where site_id = p_site and status in ('queued', 'running') and created_at < p_now - interval '2 hours';
  if exists (select 1 from audit.research_reports where site_id = p_site and status in ('queued', 'running')) then
    return query select false, 'site_busy'::text, null::uuid; return;
  end if;
  if (select count(*) from audit.research_reports where org_id = p_org and created_at > p_now - interval '1 day'
        and error_code is distinct from 'enqueue_failed') >= 10 then
    return query select false, 'research_limit'::text, null::uuid; return;
  end if;
  insert into audit.research_reports(org_id, site_id, inputs, requested_by) values (p_org, p_site, p_inputs, p_user) returning id into rid;
  return query select true, 'started'::text, rid;
end $$;

create or replace function audit.claim_research(p_id uuid)
returns table (research_id uuid, site_url text, inputs jsonb)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
begin
  return query
    update audit.research_reports r set status = 'running', started_at = coalesce(r.started_at, now()), attempts = r.attempts + 1
      from audit.sites s
     where r.id = p_id and s.id = r.site_id and r.status in ('queued', 'running')
    returning r.id, s.url, r.inputs;
end $$;

create or replace function audit.finish_research(p_id uuid, p_report jsonb, p_error_code text, p_cost numeric)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
begin
  update audit.research_reports
     set status = case when p_report is null then 'failed' else 'done' end, report = p_report,
         error_code = case when p_report is null then coalesce(p_error_code, 'unknown') end,
         usd_cost = usd_cost + coalesce(p_cost, 0), finished_at = now()
   where id = p_id and status in ('queued', 'running');
  return found;
end $$;

revoke execute on function
  audit.start_research(uuid, uuid, uuid, jsonb, timestamptz), audit.claim_research(uuid), audit.finish_research(uuid, jsonb, text, numeric)
from public, anon, authenticated;
grant execute on function
  audit.start_research(uuid, uuid, uuid, jsonb, timestamptz), audit.claim_research(uuid), audit.finish_research(uuid, jsonb, text, numeric)
to service_role;
