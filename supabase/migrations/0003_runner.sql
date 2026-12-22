-- Phase 3: functions the background worker uses to run an audit.
-- Same pattern as 0001/0002: SECURITY DEFINER, executable by service_role only.

alter table audit.audit_runs add column if not exists attempts int not null default 0;

-- Claim a run for processing. Returns nothing when the run is finished or unknown,
-- so a duplicate or late job does no work. A retry of a crashed attempt may claim again.
create or replace function audit.claim_run(p_run uuid)
returns table (run_id uuid, org_id uuid, site_id uuid, site_url text, run_label text, skills text[],
               plan_snapshot jsonb, baseline_run_id uuid, attempts int)
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
#variable_conflict use_column
declare
  r audit.audit_runs;
begin
  select * into r from audit.audit_runs where id = p_run for update;
  if not found or r.status in ('done', 'failed') then return; end if;
  update audit.audit_runs
     set status = 'crawling', started_at = coalesce(started_at, now()), attempts = attempts + 1
   where id = p_run;
  insert into audit.run_events(run_id, stage, message, pct)
  values (p_run, 'crawling', case when r.attempts = 0 then 'Reading your site' else 'Retrying: reading your site' end, 5);
  return query
    select r.id, r.org_id, r.site_id, s.url, r.run_label, r.skills, r.plan_snapshot, r.baseline_run_id, r.attempts + 1
      from audit.sites s where s.id = r.site_id;
end $$;

-- Move a running audit to its next stage and record a progress line for the UI.
create or replace function audit.set_run_stage(p_run uuid, p_stage text, p_message text, p_pct int default null)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
begin
  if p_stage not in ('crawling', 'analyzing', 'scoring', 'saving') then
    raise exception 'invalid stage %', p_stage;
  end if;
  update audit.audit_runs set status = p_stage
   where id = p_run and status not in ('done', 'failed', 'queued');
  if not found then return false; end if;
  insert into audit.run_events(run_id, stage, message, pct) values (p_run, p_stage, left(p_message, 200), p_pct);
  return true;
end $$;

-- Reports of the baseline run, so the worker can compare (fixed / still open / new).
create or replace function audit.run_baseline_reports(p_run uuid)
returns table (skill text, report jsonb)
language sql stable security definer set search_path = audit, extensions, public as $$
  select ar.skill, ar.report
    from audit.audit_runs r
    join audit.audit_results ar on ar.run_id = r.baseline_run_id
   where r.id = p_run;
$$;

-- Store every skill's result and the run's usage in one transaction. Safe to call
-- again on a retry: earlier rows for the run are replaced.
create or replace function audit.save_run_results(p_run uuid, p_reports jsonb, p_pages int, p_usage jsonb, p_skill_versions jsonb)
returns boolean
language plpgsql volatile security definer set search_path = audit, extensions, public as $$
declare
  r audit.audit_runs;
  rep jsonb;
  skill text;
begin
  select * into r from audit.audit_runs where id = p_run for update;
  if not found or r.status in ('done', 'failed') then return false; end if;
  if jsonb_typeof(p_reports) <> 'array' or jsonb_array_length(p_reports) = 0 then
    raise exception 'no reports';
  end if;

  delete from audit.findings where run_id = p_run;
  delete from audit.audit_results where run_id = p_run;

  for rep in select * from jsonb_array_elements(p_reports) loop
    skill := rep #>> '{audit,skill}';
    if skill is null or not (skill = any (r.skills)) then
      raise exception 'report skill % not requested for this run', skill;
    end if;
    insert into audit.audit_results(run_id, skill, score, schema_version, report)
    values (p_run, skill, (rep #>> '{score,overall}')::numeric, rep ->> 'schema_version', rep);

    insert into audit.findings(run_id, skill, check_id, category, title, status, severity, evidence_method,
                                affected_urls, affected_count, impact, recommendation)
    select p_run, skill, f ->> 'id', f ->> 'category', f ->> 'title', f ->> 'status', f ->> 'severity',
           f ->> 'evidence_method',
           coalesce(array(select jsonb_array_elements_text(f -> 'affected_urls')), '{}'),
           coalesce((f ->> 'affected_count')::int, 0), f ->> 'impact', f ->> 'recommendation'
      from jsonb_array_elements(rep -> 'findings') f;
  end loop;

  update audit.audit_runs
     set pages_crawled      = greatest(coalesce(p_pages, 0), 0),
         input_tokens       = coalesce((p_usage ->> 'input_tokens')::bigint, 0),
         output_tokens      = coalesce((p_usage ->> 'output_tokens')::bigint, 0),
         cache_read_tokens  = coalesce((p_usage ->> 'cache_read_tokens')::bigint, 0),
         cache_write_tokens = coalesce((p_usage ->> 'cache_write_tokens')::bigint, 0),
         usd_cost           = coalesce((p_usage ->> 'usd_cost')::numeric, 0),
         crawl_ms           = coalesce((p_usage ->> 'crawl_ms')::int, 0),
         skill_versions     = p_skill_versions
   where id = p_run;
  return true;
end $$;

revoke execute on function
  audit.claim_run(uuid),
  audit.set_run_stage(uuid, text, text, int),
  audit.run_baseline_reports(uuid),
  audit.save_run_results(uuid, jsonb, int, jsonb, jsonb)
from public, anon, authenticated;
grant execute on function
  audit.claim_run(uuid),
  audit.set_run_stage(uuid, text, text, int),
  audit.run_baseline_reports(uuid),
  audit.save_run_results(uuid, jsonb, int, jsonb, jsonb)
to service_role;
