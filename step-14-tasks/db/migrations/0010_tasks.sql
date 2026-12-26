-- 0010_tasks.sql
-- Adds input_required and cancelled statuses to reports table.
-- Run as the owner role (migration role).
-- Extends the check constraint from 0009_reports.sql.

alter table public.reports
  drop constraint if exists reports_status_check;

alter table public.reports
  add constraint reports_status_check
  check (status in ('processing', 'awaiting_approval', 'published', 'refused', 'failed', 'input_required', 'cancelled'));

-- Also add cancellation tracking columns for the task lifecycle.
-- These columns are nullable so existing rows are not affected.
alter table public.reports
  add column if not exists cancellation_reason text;

alter table public.reports
  add column if not exists cancelled_at timestamptz;

-- Least-privilege grants to the connector role; no truncate.
grant select, insert, update, delete on public.reports to step11_connector;

revoke truncate on public.reports from step11_connector;