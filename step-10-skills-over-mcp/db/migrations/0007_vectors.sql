-- 0007_vectors.sql
-- Semantic search: pgvector extension, policy passages, and product embeddings.
-- Run as the owner role (migration role).

-- 1. Enable pgvector extension.
create extension if not exists vector;

-- 2. Policy documents: one row per document per company.
create table if not exists public.policy_documents (
  org_id text not null,
  document_id text not null,
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, document_id)
);

-- 3. Policy passages: one passage per rule, with embedding.
create table if not exists public.policy_passages (
  org_id text not null,
  document_id text not null,
  line integer not null,
  content text not null,
  embedding vector(1024),
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references public.policy_documents(org_id, document_id)
);

-- 4. Product description and its embedding.
alter table public.products
  add column if not exists description text;
alter table public.products
  add column if not exists description_embedding vector(1024);

-- 5. Row-level security on new tables.
alter table public.policy_documents enable row level security;
alter table public.policy_documents force row level security;

alter table public.policy_passages enable row level security;
alter table public.policy_passages force row level security;

-- 6. Policies for the connector role.
create policy public_policy_documents_rls on public.policy_documents
  for all
  to step08_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

create policy public_policy_passages_rls on public.policy_passages
  for all
  to step08_connector
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- 7. Deny truncate.
revoke truncate on public.policy_documents, public.policy_passages from step08_connector;

-- 8. Grant connector role access.
grant select, insert, update, delete on public.policy_documents to step08_connector;
grant select, insert, update, delete on public.policy_passages to step08_connector;
