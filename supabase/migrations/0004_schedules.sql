-- Phase 7: scheduled audits and summary emails.
-- One schedule per site. The plan decides which cadences are allowed (plans.schedule_cadence:
-- none < monthly < weekly). Every write goes through service-role-only functions, as before.

create table audit.schedules (
  site_id          uuid primary key references audit.sites(id) on delete cascade,
  org_id           uuid not null references audit.organizations(id) on delete cascade,
  cadence          text not null check (cadence in ('weekly', 'monthly')),
  skills           text[] not null check (skills <@ array['seo-audit', 'aeo-audit', 'geo-audit'] and cardinality(skills) between 1 and 3),
  notify_user_ids  uuid[] not null default '{}',   -- members who get the summary email; only members, never typed addresses
  enabled          boolean not null default true,
  next_run_at      timestamptz not null,
  last_run_id      uuid references audit.audit_runs(id) on delete set null,
  last_attempt_at  timestamptz,
  last_skip_reason text,                            -- why the last due slot did not start a run
  created_by       uuid references auth.users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index schedules_due_idx on audit.schedules(next_run_at) where enabled;
create index schedules_org_idx on audit.schedules(org_id);

alter table audit.audit_runs add column notified_at timestamptz;

-- Next slot after a moment: one interval later, at 03:00 UTC (08:30 IST, early morning in Europe).
create or replace function audit.next_schedule_time(p_cadence text, p_after timestamptz)
returns timestamptz
language sql immutable set search_path = audit, extensions, public as $$
  select date_trunc('day', (p_after at time zone 'utc')
           + case when p_cadence = 'weekly' then interval '7 days' else interval '1 month' end) at time zone 'utc'
         + interval '3 hours'
$$;

-- Plan rank for a cadence, so "weekly" also allows "monthly".
create or replace function audit.cadence_rank(p_cadence text)
returns int
language sql immutable as $$
  select case p_cadence when 'weekly' then 2 when 'monthly' then 1 else 0 end
$$;

-- Create or change a site's schedule. p_notify adds or removes the calling member from the email list.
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
  if p_skills is null or cardinality(p_skills) = 0 or not (p_skills <@ array['seo-audit', 'aeo-audit', 'geo-audit']) then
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

create or replace function audit.clear_schedule(p_org uuid, p_user uuid, p_site uuid)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
begin
  delete from audit.schedules where site_id = p_site and org_id = p_org;
  if not found then return false; end if;
  insert into audit.audit_log(org_id, actor, action, detail) values (p_org, p_user, 'schedule_cleared', jsonb_build_object('site', p_site));
  return true;
end $$;

-- Claims schedules that are due and moves each to its next slot in the same statement, so two
-- ticks can never start the same slot twice (at most once per slot). Missed slots are skipped,
-- not replayed. Schedules the plan no longer allows are paused with a reason.
create or replace function audit.claim_due_schedules(p_now timestamptz default now(), p_limit int default 50)
returns table (site_id uuid, org_id uuid, skills text[], run_as uuid, cadence text)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
#variable_conflict use_column
declare
  s record;
  e record;
  who uuid;
begin
  for s in
    select * from audit.schedules
     where enabled and next_run_at <= p_now
     order by next_run_at
     limit p_limit
     for update skip locked
  loop
    update audit.schedules
       set next_run_at = audit.next_schedule_time(s.cadence, greatest(s.next_run_at, p_now)), last_attempt_at = p_now
     where schedules.site_id = s.site_id;
    select * into e from audit.org_entitlement(s.org_id, p_now);
    if audit.cadence_rank(e.schedule_cadence) < audit.cadence_rank(s.cadence) then
      update audit.schedules set enabled = false, last_skip_reason = 'cadence_not_in_plan' where schedules.site_id = s.site_id;
      continue;
    end if;
    if e.mode <> 'full' then
      update audit.schedules set last_skip_reason = coalesce(e.reason, 'plan_inactive') where schedules.site_id = s.site_id;
      continue;
    end if;
    -- Run as the member who set it up; if they left, as the workspace owner.
    select m.user_id into who from audit.memberships m
     where m.org_id = s.org_id and m.user_id = s.created_by;
    if who is null then
      select m.user_id into who from audit.memberships m where m.org_id = s.org_id and m.role = 'owner' order by m.created_at limit 1;
    end if;
    site_id := s.site_id; org_id := s.org_id; skills := s.skills; run_as := who; cadence := s.cadence;
    return next;
  end loop;
end $$;

create or replace function audit.record_schedule_attempt(p_site uuid, p_run uuid, p_reason text)
returns void
language sql volatile security definer set search_path = audit, extensions, public as $$
  update audit.schedules
     set last_run_id = coalesce(p_run, last_run_id),
         last_skip_reason = case when p_run is null then p_reason else null end
   where site_id = p_site
$$;

-- Marks a finished run as notified. True only the first time, so a summary is sent once.
create or replace function audit.claim_run_notification(p_run uuid)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
begin
  update audit.audit_runs set notified_at = now()
   where id = p_run and notified_at is null and status in ('done', 'failed') and trigger = 'schedule';
  return found;
end $$;

create or replace function audit.release_run_notification(p_run uuid)
returns void
language sql volatile security definer set search_path = audit, extensions, public as $$
  update audit.audit_runs set notified_at = null where id = p_run
$$;

-- Who gets the summary: opted-in people who are still members of the workspace.
create or replace function audit.run_notification_recipients(p_run uuid)
returns table (email text)
language sql stable security definer set search_path = audit, auth, extensions, public as $$
  select distinct u.email
    from audit.audit_runs r
    join audit.schedules s on s.site_id = r.site_id
    join audit.memberships m on m.org_id = r.org_id and m.user_id = any (s.notify_user_ids)
    join auth.users u on u.id = m.user_id
   where r.id = p_run and u.email is not null
$$;

alter table audit.schedules enable row level security;
create policy schedules_read on audit.schedules for select using (audit.is_member(org_id));

revoke execute on function
  audit.set_schedule(uuid, uuid, uuid, text, text[], boolean, timestamptz),
  audit.clear_schedule(uuid, uuid, uuid),
  audit.claim_due_schedules(timestamptz, int),
  audit.record_schedule_attempt(uuid, uuid, text),
  audit.claim_run_notification(uuid),
  audit.release_run_notification(uuid),
  audit.run_notification_recipients(uuid)
from public, anon, authenticated;
grant execute on function
  audit.set_schedule(uuid, uuid, uuid, text, text[], boolean, timestamptz),
  audit.clear_schedule(uuid, uuid, uuid),
  audit.claim_due_schedules(timestamptz, int),
  audit.record_schedule_attempt(uuid, uuid, text),
  audit.claim_run_notification(uuid),
  audit.release_run_notification(uuid),
  audit.run_notification_recipients(uuid)
to service_role;
