-- 0009_reports.sql
-- Tracks year-end sales report Workflow runs and their saved reports (step 13).
-- Run as the owner role (migration role).

-- 1. One row per report run. Created by start_sales_report before the Workflow
-- starts, updated by each durable step, and keyed by (org_id, run_id) so a
-- retried step upserts the same report instead of creating a duplicate.
create table if not exists public.reports (
  org_id text not null,
  run_id text not null,
  user_id text not null,
  report_title text not null,
  report_year integer not null,
  status text not null default 'processing'
    check (status in ('processing', 'awaiting_approval', 'published', 'refused', 'failed')),
  current_step text not null default 'starting',
  error text,
  refusal_reason text,
  summary jsonb,
  approved_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  primary key (org_id, run_id)
);

-- 2. Row-level security: each company sees only its own report runs.
alter table public.reports enable row level security;
alter table public.reports force row level security;

create policy public_reports_rls on public.reports
  for all
  to step11_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- 3. Least-privilege grants to the connector role; no truncate.
grant select, insert, update, delete on public.reports to step11_connector;

revoke truncate on public.reports from step11_connector;
