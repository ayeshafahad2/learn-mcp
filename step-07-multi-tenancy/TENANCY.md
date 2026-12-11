# Tenancy Decision Record — Step 07

## Stockroom's ask

Stockroom is signing many small distributors on a shared plan and one large retailer that insists on its own database and its own sign-in. One deployment must serve them all, and a single leak between them would end Stockroom's business.

## Isolation models compared

| Model | Isolation | Cost | Migrations | Noisy neighbours | Compliance | Best for |
|-------|-----------|------|------------|------------------|------------|----------|
| **Shared schema + RLS** | Rows filtered by `org_id` at the database level | Low (one database) | Simple (one set of migrations) | One tenant's load affects all | Moderate | Most small distributors |
| **Schema per tenant** | Separate Postgres schema per company | Medium | Moderate (migrate each schema) | Moderate | Moderate | Mid-size customers |
| **Database per tenant** | Separate Neon database (or project) per company | High | Complex (migrate each database) | Low (full isolation) | High | Enterprise retailer |

## Decision

**Shared schema with row-level security (RLS) for most companies, dedicated Neon database for the enterprise tier.**

### Rationale

- Most customers are small distributors who don't need dedicated infrastructure. Shared schema + RLS keeps cost low and migrations simple.
- The enterprise retailer requires its own database for compliance. A dedicated Neon database behind its own Hyperdrive config gives full isolation.
- The choice is hidden behind a **tenant router**: tools never know which tier they use. Shared-tier companies route through the shared Hyperdrive config with `app.tenant_id` set per transaction. Enterprise companies route through their own Hyperdrive config to their own Neon database.

## How tenant context works

1. The company comes **only from the verified OAuth token** — never from tool input.
2. `resolveTenant(orgId, userId)` re-checks membership and role against the D1 database on **every request**. A removed or demoted user loses access on the next call.
3. `withTenant(ctx, connectionString, fn)` opens a transaction, calls `set_config('app.tenant_id', $1, true)` with the company from the token, runs the tool's queries, and commits. A pooled connection never leaks a company.
4. Row-level security policies on every business table use `USING (org_id = current_setting('app.tenant_id', true))` and `WITH CHECK` with the same expression. A query with no tenant set sees nothing.
5. `FORCE ROW LEVEL SECURITY` is enabled, so even table owners cannot bypass policies.

## Tenant-scoped naming

- KV keys: `org:<orgId>:settings` (via `tenantKey(ctx, "settings")`)
- Durable Object names: `org:<orgId>:user:<userId>` (via `tenantObjectName(ctx)`)
- Tenant envelope: `{ orgId, userId, requestId }` (via `tenantEnvelope(ctx, requestId)`)

## Company lifecycle

- `list_my_companies` — lists companies the user belongs to (no tool changes a token's company; the user reconnects to switch)
- `get_company_settings` — reads settings from Neon, cached in KV under tenant-scoped key
- `update_company_settings` — admin only, updates database and clears KV cache
- `invite_member` — admin only, writes through Better Auth's database adapter
- `remove_member` — admin only, removed member loses access on next call

## Per-company SSO

Per-company single sign-on is optional in this step. Using Better Auth's SSO plugin, one company's OIDC provider can be linked to its organization so staff sign in through their own IdP and land in the right company.

## What RLS does not cover (closed gaps)

- Every "not found" error is identical whether the row is missing or belongs to another company
- No `SECURITY DEFINER` functions
- No views unless `security_invoker`
- No `TRUNCATE` right for either role
- Hyperdrive query caching is **off** (a cache keyed on query text could hand one company another's rows)
- No rows or company data in logs or error messages

## Cross-tenant test suite

`test/tenancy/tenancy.test.ts` tests two companies (one shared, one dedicated/enterprise). Company A tries to reach company B's data through every tool: `answer_business_question`, `list_orders`, `create_order`. Every attempt must fail. The suite also verifies that no tool accepts `org_id` or `user_id` as input.

**Result: All cross-tenant tests pass. No data leaks between companies.**
