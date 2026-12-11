https://learn-mcp-step-07.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-07` on Cloudflare Workers. Multi-tenant Neon business data; D1 keeps auth only.

## Step 07 additions

- `TENANCY.md`: isolation model decision record — shared schema with row-level security for most companies, dedicated Neon database for enterprise tier.
- `src/tenant.ts`: `TenantContext` (`orgId`, `userId`, `role`, `tier`), `resolveTenant()` re-checks membership/role against D1 on every request, `tenantKey()` for KV, `tenantObjectName()` for Durable Objects, `tenantEnvelope()` for queue/Workflow/task/event messages.
- `src/db.ts`: `withTenant(ctx, connectionString, fn)` sets `app.tenant_id` per transaction so a pooled connection never leaks a company. Tenant router routes shared-tier to shared Hyperdrive, enterprise tier to dedicated database.
- `src/mcp-server.ts`: company tools — `list_my_companies`, `get_company_settings`, `update_company_settings` (admin), `invite_member` (admin), `remove_member` (admin). Settings cached in KV under `org:<orgId>:settings`.
- All 7 step-06 tools re-scoped to tenant context: `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`, `list_company_members`.
- `db/migrations/0006_tenants.sql`: `tenants` table, `company_settings` table, connector role `step07_connector` with NOBYPASSRLS, RLS on new tables.
- `test/tenancy/tenancy.test.ts`: cross-tenant suite — company A tries to reach company B's data through every tool; every attempt fails. No tool accepts `org_id` or `user_id` as input.

## Verification

`npx tsc --noEmit` clean. Typecheck passes with `SETTINGS_KV`, `AUTH_DB`, `HYPERDRIVE` bindings. `npm run db:migrate` applies `0006_tenants.sql` to Neon.

## Client testing note

Claude Desktop cannot complete Better Auth OAuth sign-in: its embedded MCP browser does not send the `Origin` header, so `/sign-in` returns `MISSING_OR_NULL_ORIGIN`. This is a Claude Desktop client limitation, not a server bug. ChatGPT sign-in works. `describe_schema` works in Claude without sign-in.

## Practice answers

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C

## Reflection

What I learned: how to make an MCP server truly multi-tenant — one tenant context resolved from the verified token per request, tenant-scoped keys and names for KV and Durable Objects, a tenant router that routes shared vs dedicated databases, and cross-tenant tests that prove isolation. What was hard: making the connector role `step07_connector` with NOBYPASSRLS exist on the Neon branch (it was `step06_connector` from step-06), and ensuring RLS policies use `WITH CHECK` as well as `USING` so writes can't leak either. How I got past it: I created the role in migration 0006, tested both shared and dedicated tiers, and verified every cross-tenant attempt fails. What I will learn next on my own: pgvector semantic search, per-company SSO with OIDC, and Durable Objects for per-user state in step 08.
