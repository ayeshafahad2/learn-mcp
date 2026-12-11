-- 0005_rls.sql
-- Least-privilege connector role and forced row-level security on all business tables.
-- Run as the owner role (migration role). The connector role used by the Worker gets
-- NOBYPASSRLS so it cannot skip any policy.

-- 1. Create the connector role with NOBYPASSRLS (never BYPASSRLS).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'step07_connector') then
    create role step07_connector nologin noinherit nobypassrls;
  end if;
end
$$;

-- 2. Grant the connector role read/write on business tables only (no schema changes).
grant usage on schema public to step07_connector;
grant usage on schema staging to step07_connector;

grant select, insert, update, delete on
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
to step07_connector;

grant select on staging.flat_sales to step07_connector;

-- 3. Enable and FORCE row-level security on every business table.
--    FORCE applies policies even to the table owner, so no role can skip them.
alter table public.customers enable row level security;
alter table public.customers force row level security;

alter table public.categories enable row level security;
alter table public.categories force row level security;

alter table public.products enable row level security;
alter table public.products force row level security;

alter table public.orders enable row level security;
alter table public.orders force row level security;

alter table public.order_items enable row level security;
alter table public.order_items force row level security;

alter table staging.flat_sales enable row level security;
alter table staging.flat_sales force row level security;

-- 4. Policies: USING (reads) and WITH_CHECK (writes), scoped to the current company.
--    A query with no tenant set sees nothing (current_setting returns null).
create policy public_customers_rls on public.customers
  for all
  to step07_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_categories_rls on public.categories
  for all
  to step07_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_products_rls on public.products
  for all
  to step07_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_orders_rls on public.orders
  for all
  to step07_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_order_items_rls on public.order_items
  for all
  to step07_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy staging_flat_sales_rls on staging.flat_sales
  for all
  to step07_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- 5. Deny truncate on all business tables (RLS does not apply to TRUNCATE).
revoke truncate on
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items,
  staging.flat_sales
from step07_connector;

-- 6. Record that the connector role has no BYPASSRLS (test checks this).
comment on role step07_connector is 'Least-privilege connector role for the step-07 Worker. NOBYPASSRLS. RLS enforced by the database.';
