-- Phase 1: organizations, plans, plan assignments, usage and license keys.
-- No payments here: this app is a module of a larger suite. Plans are usage
-- profiles assigned by license key, by an admin, or by the parent product
-- through the integration API.
-- All entitlement decisions live in SQL functions so the web app, the worker
-- and the tests share one implementation. Clients never write these tables:
-- every write goes through service-role-only functions.


-- Everything this module owns lives in its own schema, so it can share a Supabase project
-- with other apps of the suite without touching their tables. Expose "audit" in the API settings.
create schema if not exists audit;
grant usage on schema audit to anon, authenticated, service_role;
-- Signed-in users read through row-level security; every write goes through service-role functions.
alter default privileges in schema audit grant select on tables to authenticated;
alter default privileges in schema audit grant all on tables to service_role;
alter default privileges in schema audit grant all on sequences to service_role;

-- Plans are usage profiles, as data (DM-03). No prices: billing lives in the parent product.
create table audit.plans (
  code              text primary key,
  name              text not null,
  sites             int  not null check (sites >= 0),
  runs_per_month    int  not null check (runs_per_month >= 0),
  pages_per_run     int  not null check (pages_per_run > 0),
  schedule_cadence  text not null check (schedule_cadence in ('none', 'monthly', 'weekly')),
  seats             int  not null check (seats >= 1),
  concurrent_runs   int  not null check (concurrent_runs >= 1),
  exports           boolean not null,
  sort_order        int  not null default 0,
  assignable        boolean not null default true
);

insert into audit.plans
  (code, name, sites, runs_per_month, pages_per_run, schedule_cadence, seats, concurrent_runs, exports, sort_order, assignable)
values
  ('trial',   'Trial',   1,   1,  25, 'none',    1, 1, false, 0, false),
  ('starter', 'Starter', 1,   8,  50, 'monthly', 1, 1, true,  1, true),
  ('growth',  'Growth',  5,  40, 150, 'weekly',  3, 2, true,  2, true),
  ('agency',  'Agency', 25, 200, 300, 'weekly', 10, 5, true,  3, true);

create table audit.organizations (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 120),
  kind       text not null check (kind in ('business', 'agency')),
  country    text not null default 'IN' check (char_length(country) = 2),
  external_ref text unique,           -- the parent product's customer id, when provisioned by it
  created_at timestamptz not null default now()
);

create table audit.memberships (
  org_id     uuid not null references audit.organizations(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  role       text not null check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user_idx on audit.memberships(user_id);

-- One current plan per organization (DM-04). period_end null = open-ended
-- (the parent product or an admin ends it by changing status).
create table audit.plan_assignments (
  org_id       uuid primary key references audit.organizations(id) on delete cascade,
  plan_code    text not null references audit.plans(code),
  source       text not null check (source in ('trial', 'license_key', 'parent', 'admin')),
  external_ref text,
  status       text not null check (status in ('trialing', 'active', 'suspended', 'expired')),
  period_start timestamptz not null,
  period_end   timestamptz,
  updated_at   timestamptz not null default now()
);

-- A user gets one free trial, ever, whatever workspaces they create.
create table audit.trial_claims (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  org_id     uuid not null references audit.organizations(id) on delete cascade,
  claimed_at timestamptz not null default now()
);

-- Only a hash of each key is stored (DM-05).
create table audit.license_keys (
  id              uuid primary key default gen_random_uuid(),
  key_hash        text not null unique,
  plan_code       text not null references audit.plans(code),
  duration_days   int  not null check (duration_days > 0),
  note            text,
  redeemed_by_org uuid references audit.organizations(id),
  redeemed_at     timestamptz,
  created_at      timestamptz not null default now()
);

-- Run counter per usage window (DM-06).
create table audit.usage_periods (
  org_id        uuid not null references audit.organizations(id) on delete cascade,
  period_start  timestamptz not null,
  period_end    timestamptz not null,
  runs_used     int not null default 0 check (runs_used >= 0),
  runs_reserved int not null default 0 check (runs_reserved >= 0),
  primary key (org_id, period_start)
);

create table audit.run_reservations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references audit.organizations(id) on delete cascade,
  period_start timestamptz not null,
  requested_by uuid references auth.users(id),
  state        text not null default 'reserved' check (state in ('reserved', 'consumed', 'released')),
  created_at   timestamptz not null default now(),
  settled_at   timestamptz,
  foreign key (org_id, period_start) references audit.usage_periods(org_id, period_start)
);

create table audit.audit_log (
  id      bigserial primary key,
  org_id  uuid references audit.organizations(id) on delete cascade,
  actor   uuid,
  action  text not null,
  target  text,
  detail  jsonb,
  at      timestamptz not null default now()
);

-- Fixed-window rate limiter shared by API routes.
create table audit.rate_limits (
  key          text not null,
  window_start timestamptz not null,
  hits         int not null default 0,
  primary key (key, window_start)
);

-- ---------------------------------------------------------------------------
-- Entitlement
-- ---------------------------------------------------------------------------

-- Effective entitlement of an organization at a point in time.
-- mode: 'full' (may start runs), 'read_only' (may view old reports), 'none'.
create or replace function audit.org_entitlement(p_org uuid, p_now timestamptz default now())
returns table (
  mode text, reason text, plan_code text, status text, source text,
  window_start timestamptz, window_end timestamptz,
  sites int, runs_per_month int, pages_per_run int, schedule_cadence text,
  seats int, concurrent_runs int, exports boolean
)
language plpgsql stable security definer set search_path = audit, extensions, public as $$
declare
  a audit.plan_assignments;
  p audit.plans;
  m text;
  r text;
  months int;
  ws timestamptz;
begin
  select * into a from audit.plan_assignments where org_id = p_org;
  if not found then
    return query select 'none'::text, 'no_plan'::text, null::text, null::text, null::text,
      null::timestamptz, null::timestamptz, 0, 0, 0, 'none'::text, 0, 0, false;
    return;
  end if;
  select * into p from audit.plans where code = a.plan_code;

  if a.status = 'suspended' then
    m := 'read_only'; r := 'suspended';
  elsif a.status = 'expired' then
    m := 'read_only'; r := 'expired';
  elsif a.period_end is not null and p_now >= a.period_end then
    m := 'read_only'; r := case when a.status = 'trialing' then 'trial_ended' else 'expired' end;
  else
    m := 'full'; r := case when a.status = 'trialing' then 'trial' else 'active' end;
  end if;

  -- Usage resets monthly from the plan's start date.
  if p_now < a.period_start then
    ws := a.period_start;
  else
    months := (extract(year from age(p_now, a.period_start)) * 12 + extract(month from age(p_now, a.period_start)))::int;
    ws := a.period_start + make_interval(months => months);
  end if;

  return query select m, r, a.plan_code, a.status, a.source,
    ws, least(ws + interval '1 month', coalesce(a.period_end, ws + interval '1 month')),
    p.sites, p.runs_per_month, p.pages_per_run, p.schedule_cadence,
    p.seats, p.concurrent_runs, (p.exports and m = 'full');
end $$;

-- Atomically reserve one audit run (LE-02). Concurrent callers serialize on the
-- usage row lock, so N parallel requests with one run left start exactly one.
create or replace function audit.reserve_run(p_org uuid, p_user uuid, p_now timestamptz default now())
returns table (ok boolean, reason text, reservation_id uuid, runs_used int, runs_limit int, resets_at timestamptz)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  e record;
  u audit.usage_periods;
  rid uuid;
begin
  select * into e from audit.org_entitlement(p_org, p_now);
  if e.mode <> 'full' then
    return query select false, e.reason, null::uuid, 0, e.runs_per_month, e.window_end;
    return;
  end if;

  insert into audit.usage_periods(org_id, period_start, period_end)
  values (p_org, e.window_start, e.window_end)
  on conflict (org_id, period_start) do nothing;

  select * into u from audit.usage_periods
   where org_id = p_org and period_start = e.window_start
   for update;

  if u.runs_used + u.runs_reserved >= e.runs_per_month then
    return query select false, 'limit_reached'::text, null::uuid,
      u.runs_used + u.runs_reserved, e.runs_per_month, e.window_end;
    return;
  end if;

  update audit.usage_periods set runs_reserved = runs_reserved + 1
   where org_id = p_org and period_start = e.window_start;
  insert into audit.run_reservations(org_id, period_start, requested_by)
  values (p_org, e.window_start, p_user) returning id into rid;

  return query select true, 'reserved'::text, rid,
    u.runs_used + u.runs_reserved + 1, e.runs_per_month, e.window_end;
end $$;

-- Settle a reservation: consumed when results are saved, released on any earlier failure.
-- Idempotent: settling an already-settled reservation changes nothing and returns false.
create or replace function audit.settle_run(p_reservation uuid, p_outcome text)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  r audit.run_reservations;
begin
  if p_outcome not in ('consumed', 'released') then
    raise exception 'invalid outcome %', p_outcome;
  end if;
  select * into r from audit.run_reservations where id = p_reservation for update;
  if not found or r.state <> 'reserved' then
    return false;
  end if;
  update audit.usage_periods
     set runs_reserved = runs_reserved - 1,
         runs_used = runs_used + case when p_outcome = 'consumed' then 1 else 0 end
   where org_id = r.org_id and period_start = r.period_start;
  update audit.run_reservations set state = p_outcome, settled_at = now() where id = r.id;
  return true;
end $$;

-- Seats (LE-07).
create or replace function audit.can_add_member(p_org uuid)
returns boolean
language sql stable security definer set search_path = audit, extensions, public as $$
  select (select count(*) from audit.memberships where org_id = p_org)
       < coalesce((select seats from audit.org_entitlement(p_org) where mode = 'full'), 0)
$$;


-- Create a workspace with its owner; the first workspace of a user gets the 7-day trial
-- unless the parent product provisions it (p_trial = false).
create or replace function audit.create_workspace(
  p_user uuid, p_name text, p_kind text, p_country text default 'IN',
  p_external_ref text default null, p_trial boolean default true)
returns table (org_id uuid, trial_started boolean)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  oid uuid;
  claimed boolean := false;
  n int;
begin
  insert into audit.organizations(name, kind, country, external_ref)
  values (trim(p_name), p_kind, upper(p_country), p_external_ref)
  returning id into oid;
  insert into audit.memberships(org_id, user_id, role) values (oid, p_user, 'owner');

  if p_trial then
    insert into audit.trial_claims(user_id, org_id) values (p_user, oid)
    on conflict (user_id) do nothing;
    get diagnostics n = row_count;
    claimed := n = 1;
  end if;

  if claimed then
    insert into audit.plan_assignments(org_id, plan_code, source, status, period_start, period_end)
    values (oid, 'trial', 'trial', 'trialing', now(), now() + interval '7 days');
  end if;
  insert into audit.audit_log(org_id, actor, action, detail)
  values (oid, p_user, 'workspace.created', jsonb_build_object('trial', claimed, 'external_ref', p_external_ref));
  return query select oid, claimed;
end $$;

-- Set an organization's plan. Called by the integration API (parent product) or an admin.
-- p_period_end null = open-ended. Usage counted so far this month is kept.
create or replace function audit.assign_plan(
  p_org uuid, p_plan_code text, p_source text, p_status text,
  p_period_end timestamptz default null, p_external_ref text default null,
  p_actor text default null, p_now timestamptz default now())
returns table (ok boolean, reason text)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  cur audit.plan_assignments;
begin
  if p_source not in ('parent', 'admin') then
    raise exception 'assign_plan source must be parent or admin';
  end if;
  if not exists (select 1 from audit.organizations where id = p_org) then
    return query select false, 'unknown_workspace'::text; return;
  end if;
  if not exists (select 1 from audit.plans where code = p_plan_code and assignable) then
    return query select false, 'unknown_plan'::text; return;
  end if;
  select * into cur from audit.plan_assignments where org_id = p_org for update;
  insert into audit.plan_assignments(org_id, plan_code, source, external_ref, status, period_start, period_end, updated_at)
  values (p_org, p_plan_code, p_source, p_external_ref, p_status, p_now, p_period_end, p_now)
  on conflict (org_id) do update set
    plan_code    = excluded.plan_code,
    source       = excluded.source,
    external_ref = excluded.external_ref,
    status       = excluded.status,
    -- keep the usage anchor when only status or plan changes on an active assignment
    period_start = case when audit.plan_assignments.status in ('active', 'suspended')
                        then audit.plan_assignments.period_start else excluded.period_start end,
    period_end   = excluded.period_end,
    updated_at   = p_now;
  insert into audit.audit_log(org_id, action, target, detail)
  values (p_org, 'plan.assigned', p_plan_code,
          jsonb_build_object('source', p_source, 'status', p_status, 'actor', p_actor,
                             'previous', case when cur.org_id is null then null else cur.plan_code || '/' || cur.status end));
  return query select true, 'assigned'::text;
end $$;

-- Redeem a license key once (A-07). The caller passes the key's hash, never the key.
create or replace function audit.redeem_license(p_org uuid, p_user uuid, p_key_hash text, p_now timestamptz default now())
returns table (ok boolean, reason text, plan_code text, period_end timestamptz)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  k audit.license_keys;
  a audit.plan_assignments;
  e record;
begin
  select * into k from audit.license_keys where key_hash = p_key_hash for update;
  if not found then
    return query select false, 'invalid_key'::text, null::text, null::timestamptz; return;
  end if;
  if k.redeemed_by_org is not null then
    return query select false, 'already_redeemed'::text, null::text, null::timestamptz; return;
  end if;

  select * into a from audit.plan_assignments where org_id = p_org for update;
  select * into e from audit.org_entitlement(p_org, p_now);
  if a.source = 'parent' and e.mode = 'full' then
    return query select false, 'managed_by_parent'::text, null::text, null::timestamptz; return;
  end if;

  update audit.license_keys set redeemed_by_org = p_org, redeemed_at = p_now where id = k.id;
  insert into audit.plan_assignments(org_id, plan_code, source, external_ref, status, period_start, period_end, updated_at)
  values (p_org, k.plan_code, 'license_key', k.id::text, 'active', p_now, p_now + make_interval(days => k.duration_days), p_now)
  on conflict (org_id) do update set
    plan_code = excluded.plan_code, source = excluded.source, external_ref = excluded.external_ref,
    status = excluded.status, period_start = excluded.period_start, period_end = excluded.period_end,
    updated_at = excluded.updated_at;
  insert into audit.audit_log(org_id, actor, action, target)
  values (p_org, p_user, 'license.redeemed', k.id::text);
  return query select true, 'redeemed'::text, k.plan_code, p_now + make_interval(days => k.duration_days);
end $$;

-- Fixed-window rate limit. Returns true when the call is allowed.
create or replace function audit.hit_rate_limit(p_key text, p_limit int, p_window_seconds int, p_now timestamptz default now())
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  ws timestamptz := to_timestamp(floor(extract(epoch from p_now) / p_window_seconds) * p_window_seconds);
  h int;
begin
  insert into audit.rate_limits(key, window_start, hits) values (p_key, ws, 1)
  on conflict (key, window_start) do update set hits = audit.rate_limits.hits + 1
  returning hits into h;
  return h <= p_limit;
end $$;

-- ---------------------------------------------------------------------------
-- Row-level security: members read their own organization's rows; no client writes.
-- ---------------------------------------------------------------------------

create or replace function audit.is_member(p_org uuid)
returns boolean
language sql stable security definer set search_path = audit, extensions, public as $$
  select exists (select 1 from audit.memberships where org_id = p_org and user_id = auth.uid())
$$;

alter table audit.plans            enable row level security;
alter table audit.organizations    enable row level security;
alter table audit.memberships      enable row level security;
alter table audit.plan_assignments enable row level security;
alter table audit.trial_claims     enable row level security;
alter table audit.license_keys     enable row level security;
alter table audit.usage_periods    enable row level security;
alter table audit.run_reservations enable row level security;
alter table audit.audit_log        enable row level security;
alter table audit.rate_limits      enable row level security;

create policy plans_read on audit.plans for select using (true);
create policy orgs_read on audit.organizations for select using (audit.is_member(id));
create policy memberships_read on audit.memberships for select using (audit.is_member(org_id));
create policy plan_assignments_read on audit.plan_assignments for select using (audit.is_member(org_id));
create policy usage_read on audit.usage_periods for select using (audit.is_member(org_id));
-- license_keys, trial_claims, run_reservations, audit_log, rate_limits: no client policies.

-- Functions that change entitlements are server-only.
revoke execute on function
  audit.org_entitlement(uuid, timestamptz),
  audit.reserve_run(uuid, uuid, timestamptz),
  audit.settle_run(uuid, text),
  audit.can_add_member(uuid),
  audit.create_workspace(uuid, text, text, text, text, boolean),
  audit.assign_plan(uuid, text, text, text, timestamptz, text, text, timestamptz),
  audit.redeem_license(uuid, uuid, text, timestamptz),
  audit.hit_rate_limit(text, int, int, timestamptz)
from public, anon, authenticated;

grant execute on function
  audit.org_entitlement(uuid, timestamptz),
  audit.reserve_run(uuid, uuid, timestamptz),
  audit.settle_run(uuid, text),
  audit.can_add_member(uuid),
  audit.create_workspace(uuid, text, text, text, text, boolean),
  audit.assign_plan(uuid, text, text, text, timestamptz, text, text, timestamptz),
  audit.redeem_license(uuid, uuid, text, timestamptz),
  audit.hit_rate_limit(text, int, int, timestamptz)
to service_role;

-- Helpers for the integration API (server-only).
create or replace function audit.org_by_external_ref(p_external_ref text)
returns table (org_id uuid)
language sql stable security definer set search_path = audit, extensions, public as $$
  select id from audit.organizations where external_ref = p_external_ref
$$;

create or replace function audit.org_usage(p_org uuid)
returns table (runs_used int)
language sql stable security definer set search_path = audit, extensions, public as $$
  select coalesce((select u.runs_used + u.runs_reserved from audit.usage_periods u, audit.org_entitlement(p_org) e
                    where u.org_id = p_org and u.period_start = e.window_start), 0)
$$;

create or replace function audit.user_id_by_email(p_email text)
returns uuid
language sql stable security definer set search_path = audit, auth, extensions, public as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1
$$;

revoke execute on function audit.org_by_external_ref(text), audit.org_usage(uuid), audit.user_id_by_email(text)
  from public, anon, authenticated;
grant execute on function audit.org_by_external_ref(text), audit.org_usage(uuid), audit.user_id_by_email(text)
  to service_role;
