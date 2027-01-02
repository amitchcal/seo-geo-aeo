-- Accepted issues and false alarms, page screenshots, and reviews from different visitor types.
-- Additive: no existing row changes. Safe to run while the previous app version is live.

-- One mark per check per site, so it carries over to later audits. Severity and page count are
-- kept as they were: the app shows the issue again once it has become worse than what was marked.
create table audit.finding_marks (
  site_id        uuid not null references audit.sites(id) on delete cascade,
  check_id       text not null,
  org_id         uuid not null references audit.organizations(id) on delete cascade,
  kind           text not null check (kind in ('accepted', 'false_alarm')),
  note           text check (char_length(note) <= 300),
  severity       text not null,
  affected_count int not null,
  marked_by      uuid references auth.users(id),
  marked_at      timestamptz not null default now(),
  primary key (site_id, check_id)
);

-- What a visitor sees first on the home page and the pages with the most issues.
create table audit.run_screens (
  run_id    uuid not null references audit.audit_runs(id) on delete cascade,
  position  smallint not null,
  device    text not null check (device in ('desktop', 'phone')),
  org_id    uuid not null references audit.organizations(id) on delete cascade,
  url       text not null,
  image     bytea not null check (octet_length(image) <= 1500000),
  page_text text not null default '',
  taken_at  timestamptz not null default now(),
  primary key (run_id, position, device)
);

create table audit.visitor_reviews (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references audit.organizations(id) on delete cascade,
  run_id       uuid not null references audit.audit_runs(id) on delete cascade,
  status       text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  report       jsonb,
  error_code   text,
  usd_cost     numeric(10, 4) not null default 0,
  requested_by uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index visitor_reviews_run_idx on audit.visitor_reviews(run_id, created_at desc);
create unique index visitor_reviews_one_active_idx on audit.visitor_reviews(run_id) where status in ('queued', 'running');

alter table audit.finding_marks enable row level security;
alter table audit.run_screens enable row level security;
alter table audit.visitor_reviews enable row level security;
create policy finding_marks_read on audit.finding_marks for select using (audit.is_member(org_id));
create policy run_screens_read on audit.run_screens for select using (audit.is_member(org_id));
create policy visitor_reviews_read on audit.visitor_reviews for select using (audit.is_member(org_id));

-- p_kind null removes the mark. Severity and count come from the stored finding, never from the caller.
create or replace function audit.mark_finding(p_org uuid, p_user uuid, p_run uuid, p_check text, p_kind text, p_note text default null)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  site uuid;
  f record;
begin
  if p_kind is not null and p_kind not in ('accepted', 'false_alarm') then return false; end if;
  if not exists (select 1 from audit.memberships where org_id = p_org and user_id = p_user) then return false; end if;
  select site_id into site from audit.audit_runs where id = p_run and org_id = p_org and status = 'done';
  if site is null then return false; end if;
  if p_kind is null then
    delete from audit.finding_marks where site_id = site and check_id = p_check;
  else
    select severity, affected_count into f from audit.findings
     where run_id = p_run and check_id = p_check and status in ('fail', 'warn') limit 1;
    if not found then return false; end if;
    insert into audit.finding_marks as m (site_id, check_id, org_id, kind, note, severity, affected_count, marked_by)
    values (site, p_check, p_org, p_kind, nullif(left(btrim(p_note), 300), ''), f.severity, f.affected_count, p_user)
    on conflict (site_id, check_id) do update
       set kind = excluded.kind, note = excluded.note, severity = excluded.severity,
           affected_count = excluded.affected_count, marked_by = excluded.marked_by, marked_at = now();
  end if;
  insert into audit.audit_log(org_id, actor, action, detail)
  values (p_org, p_user, 'finding_marked', jsonb_build_object('site', site, 'check', p_check, 'kind', p_kind));
  return true;
end $$;

-- The pages to photograph: the site's address, then pages the crawl read, most issues first.
create or replace function audit.run_screen_plan(p_run uuid)
returns table (site_url text, urls text[], has_screens boolean)
language sql stable security definer set search_path = audit, extensions, public as $$
  select s.url,
         array(select u from audit.findings f, unnest(f.affected_urls) u
                where f.run_id = r.id and f.status in ('fail', 'warn') group by u order by count(*) desc, u limit 20),
         exists (select 1 from audit.run_screens x where x.run_id = r.id)
    from audit.audit_runs r join audit.sites s on s.id = r.site_id
   where r.id = p_run and r.status = 'done';
$$;

-- Images are kept for the three newest photographed audits of a site, to stay within a small database.
create or replace function audit.save_run_screens(p_run uuid, p_screens jsonb)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  r audit.audit_runs;
begin
  select * into r from audit.audit_runs where id = p_run and status = 'done' for update;
  if not found then return false; end if;
  delete from audit.run_screens where run_id = p_run;
  insert into audit.run_screens(run_id, position, device, org_id, url, image, page_text)
  select p_run, (x ->> 'position')::smallint, x ->> 'device', r.org_id, x ->> 'url', decode(x ->> 'image', 'base64'), left(coalesce(x ->> 'page_text', ''), 6000)
    from jsonb_array_elements(p_screens) x;
  delete from audit.run_screens where run_id in (
    select q.id from audit.audit_runs q
     where q.site_id = r.site_id and exists (select 1 from audit.run_screens x where x.run_id = q.id)
     order by q.created_at desc offset 3);
  return true;
end $$;

create or replace function audit.read_run_screens(p_run uuid)
returns table (pos int, device text, url text, image text, page_text text)
language sql stable security definer set search_path = audit, extensions, public as $$
  select x.position::int, x.device, x.url, encode(x.image, 'base64'), x.page_text
    from audit.run_screens x where x.run_id = p_run order by x.position, x.device;
$$;

-- At most 10 per workspace per day: each one spends model credit.
create or replace function audit.start_visitor_review(p_org uuid, p_user uuid, p_run uuid, p_now timestamptz default now())
returns table (ok boolean, reason text, review_id uuid)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  e record;
  rid uuid;
begin
  perform 1 from audit.organizations where id = p_org for update;  -- serialize starts per workspace
  if not exists (select 1 from audit.audit_runs where id = p_run and org_id = p_org and status = 'done') then
    return query select false, 'unknown_run'::text, null::uuid; return;
  end if;
  select * into e from audit.org_entitlement(p_org, p_now);
  if e.mode <> 'full' then
    return query select false, coalesce(e.reason, 'plan_inactive')::text, null::uuid; return;
  end if;
  -- A worker that died leaves its review open; close it so the audit is not stuck.
  update audit.visitor_reviews set status = 'failed', error_code = 'timed_out', finished_at = p_now
   where run_id = p_run and status in ('queued', 'running') and created_at < p_now - interval '30 minutes';
  if exists (select 1 from audit.visitor_reviews where run_id = p_run and status in ('queued', 'running')) then
    return query select false, 'busy'::text, null::uuid; return;
  end if;
  if (select count(*) from audit.visitor_reviews where org_id = p_org and created_at > p_now - interval '1 day'
        and error_code is distinct from 'enqueue_failed') >= 10 then
    return query select false, 'daily_limit'::text, null::uuid; return;
  end if;
  insert into audit.visitor_reviews(org_id, run_id, requested_by) values (p_org, p_run, p_user) returning id into rid;
  return query select true, 'started'::text, rid;
end $$;

create or replace function audit.claim_visitor_review(p_id uuid)
returns table (run_id uuid)
language sql volatile security definer set search_path = audit, extensions, public as $$
  update audit.visitor_reviews v set status = 'running' where v.id = p_id and v.status = 'queued' returning v.run_id;
$$;

create or replace function audit.finish_visitor_review(p_id uuid, p_report jsonb, p_error_code text, p_cost numeric)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
begin
  update audit.visitor_reviews
     set status = case when p_report is null then 'failed' else 'done' end, report = p_report,
         error_code = case when p_report is null then coalesce(p_error_code, 'unknown') end,
         usd_cost = coalesce(p_cost, 0), finished_at = now()
   where id = p_id and status in ('queued', 'running');
  return found;
end $$;

revoke execute on function
  audit.mark_finding(uuid, uuid, uuid, text, text, text), audit.run_screen_plan(uuid), audit.save_run_screens(uuid, jsonb),
  audit.read_run_screens(uuid), audit.start_visitor_review(uuid, uuid, uuid, timestamptz), audit.claim_visitor_review(uuid),
  audit.finish_visitor_review(uuid, jsonb, text, numeric)
from public, anon, authenticated;
grant execute on function
  audit.mark_finding(uuid, uuid, uuid, text, text, text), audit.run_screen_plan(uuid), audit.save_run_screens(uuid, jsonb),
  audit.read_run_screens(uuid), audit.start_visitor_review(uuid, uuid, uuid, timestamptz), audit.claim_visitor_review(uuid),
  audit.finish_visitor_review(uuid, jsonb, text, numeric)
to service_role;
