-- 0006_tenants.sql
-- Multi-tenancy: tenants table, company_settings table, and connector role.
-- Run as the owner role (migration role).

-- 1. Create the step-11 connector role with NOBYPASSRLS if it does not exist.
--    (Earlier steps each used their own role name; step-11 uses step11_connector.)
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'step11_connector') then
    create role step11_connector nologin noinherit nobypassrls;
  end if;
end
$$;

-- 2. Grant the connector role read/write on all business tables (no schema changes).
grant usage on schema public to step11_connector;
grant usage on schema staging to step11_connector;

grant select, insert, update, delete on
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
to step11_connector;

grant select on staging.flat_sales to step11_connector;

-- 3. Tenants table: one row per company, with tier for isolation model.
create table if not exists public.tenants (
  org_id text not null primary key,
  name text not null,
  tier text not null default 'shared' check (tier in ('shared', 'enterprise')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Company settings table: per-company settings cached in KV.
create table if not exists public.company_settings (
  org_id text not null primary key references public.tenants(org_id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 5. Row-level security on tenants and company_settings.
alter table public.tenants enable row level security;
alter table public.tenants force row level security;

alter table public.company_settings enable row level security;
alter table public.company_settings force row level security;

-- 6. Policies for the connector role.
create policy public_tenants_rls on public.tenants
  for all
  to step11_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_company_settings_rls on public.company_settings
  for all
  to step11_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- 7. Deny truncate (RLS does not apply to TRUNCATE).
revoke truncate on public.tenants, public.company_settings from step11_connector;
