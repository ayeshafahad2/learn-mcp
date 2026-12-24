-- 0008_order_imports.sql
-- Tracks background order imports queued through Cloudflare Queues (step 12).
-- Run as the owner role (migration role).

-- 1. One row per import, created by bulk_import_orders before it queues batches.
create table if not exists public.imports (
  org_id text not null,
  import_id text not null,
  user_id text not null,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'completed', 'refused')),
  total_rows integer not null check (total_rows >= 0),
  rows_done integer not null default 0 check (rows_done >= 0),
  rows_failed integer not null default 0 check (rows_failed >= 0),
  refusal_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, import_id)
);

-- 2. Failed rows with their row number and reason. The primary key makes
-- recording a failed row idempotent when a batch is delivered more than once.
create table if not exists public.import_failures (
  org_id text not null,
  import_id text not null,
  row_number integer not null check (row_number > 0),
  reason text not null,
  created_at timestamptz not null default now(),
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references public.imports (org_id, import_id)
    on delete cascade
);

-- 3. Imported orders are keyed by (org_id, import_id, row_number), so a
-- retried batch can never create the same imported order twice.
alter table public.orders add column if not exists import_id text;
alter table public.orders add column if not exists import_row_number integer;

create unique index if not exists orders_import_row_key
  on public.orders (org_id, import_id, import_row_number)
  where import_id is not null;

-- 4. Row-level security: each company sees only its own imports and failures.
alter table public.imports enable row level security;
alter table public.imports force row level security;

alter table public.import_failures enable row level security;
alter table public.import_failures force row level security;

create policy public_imports_rls on public.imports
  for all
  to step11_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_import_failures_rls on public.import_failures
  for all
  to step11_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- 5. Least-privilege grants to the connector role; no truncate.
grant select, insert, update, delete on public.imports to step11_connector;
grant select, insert, update, delete on public.import_failures to step11_connector;

revoke truncate on public.imports, public.import_failures from step11_connector;
