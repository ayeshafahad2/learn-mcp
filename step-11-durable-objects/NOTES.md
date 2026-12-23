https://learn-mcp-step-11.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-11` on Cloudflare Workers. Multi-tenant Neon business data with pgvector semantic search; D1 keeps auth only. Step 11 adds a `UserState` Durable Object for per-user draft orders and write rate limits.

## Step 11 additions

- `src/durable-objects.ts`: `UserState` Durable Object (`extends DurableObject<Env>`, SQLite-backed storage), bound as `USER_STATE` in the same Worker that serves `/mcp`. Stored state is loaded in the constructor inside `ctx.blockConcurrencyWhile`, so a restarted object reads its storage rather than starting from memory.
  - Draft: `{ draftId, customerId, items: { productId, name, unitPrice, quantity }[], updatedAt }` under the storage key `draft`. `setDraft` persists it and sets one alarm at `updatedAt + 24h`; `clearDraft` deletes the draft and clears the alarm; `alarm()` (and `expireStaleDraft(now)`) clears a draft untouched for 24 hours, or reschedules if the draft was touched since. The draft tools also call `expireStaleDraft()` before reading, so a late alarm never serves an expired draft.
  - Rate limit: `{ count, resetAt }` under `rateLimit`, a fixed 60-second window of 20 write calls per user per minute. `checkRateLimit()` returns `{ allowed, remaining, resetAt, retryAfterSeconds }`. One object handles one user's calls in turn, so simultaneous calls cannot both read a stale count.
- `wrangler.jsonc`: added the `durable_objects` binding `USER_STATE` → `UserState` and `migrations: [{ tag: "v1", new_sqlite_classes: ["UserState"] }]`. `compatibility_date` is `2026-12-15`, the newest date the installed local `workerd` (`1.20261201.1`) supports so tests run locally.
- `src/index.ts`: exports `UserState` from the Worker entry module (Durable Object classes must be exported there). `/mcp` stays served by the stateless `createMcpHandler`.
- `src/mcp-server.ts`: added the draft tools `add_to_draft`, `view_draft`, `clear_draft` and `submit_draft`. The object is always `env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName(ctx)))` = `org:<orgId>:user:<userId>`, built from the verified tenant context and never from tool input.
  - `add_to_draft` takes `productId`, `quantity` (1–100, default 1) and an optional `customerId`. It validates the product and customer in the caller's company and stores the real product name and list price. Re-adding the same product increases its line quantity (up to 100 per line).
  - `view_draft` is read-only and returns the draft with a computed total (or `null`). `clear_draft` deletes the draft. `submit_draft` requires a customer and valid items, calls the existing `createOrder` transaction using the draft id as the order id, and clears the draft only after the order is saved.
  - Retrying `submit_draft` is idempotent: if the order for that draft id already exists (for example the client retried after the order saved but before the draft was cleared), `createOrder` returns the saved order and does not insert a duplicate.
  - Annotations: `add_to_draft` write, `view_draft` read-only, `clear_draft` write + destructive + idempotent, `submit_draft` write + idempotent.
- Rate limit on every write tool (`create_order`, `add_policy_document`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_to_draft`, `clear_draft`, `submit_draft`): checked first; over the limit returns a recoverable error: `RATE_LIMITED: ... Try again in N second(s), at <ISO time>. Retrying sooner will not work; wait until then before calling another write tool.`
- `src/sales.ts`: `createOrder` accepts an internal optional `orderId` (not in `createOrderInputSchema`, so the model cannot choose it) and returns the existing order when it already exists for the org; inserted rows use the draft id as `order_id` with `on conflict (org_id, order_id) do nothing`. Added `lookupProduct` and `lookupCustomer`, both tenant-scoped through `withTenant` and `org_id`.
- Synced step 10 fixes that had been missing from the step 11 copy: `SkillsExtension` with `cacheHint: { ttlMs: 0, cacheScope: "private" }`, CORS and OPTIONS preflight headers, `codeExpiresIn: 3600`, fixed `top_products` and grouped summary joins.
- Test tooling fix: `package.json` pinned `vite` 5.4.9 (and an unused `@vitejs/plugin-react`) with `vitest` 5.1.2, which needs Vite 6.4 or newer. Updated to `vite` 8.4.1 and regenerated `package-lock.json` offline from the local package cache, so `npm test` starts.

## Verification

- `tsc --noEmit` clean.
- `vitest run test/durable-objects.test.ts`: 6 tests pass (offline, with `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` set only so the local Workers runtime starts):
  - the same user ID in two companies gets different object names/IDs and never shares a draft;
  - a draft persists across fresh stubs for the same object name;
  - 25 truly simultaneous `checkRateLimit()` calls → exactly 20 allowed, 5 denied with positive retry-after (proves the limit under parallel calls);
  - alarm is scheduled at `updatedAt + 24h`, stale draft cleared at 24h, fresh draft kept with alarm rescheduled, alarm removed with the draft;
  - `view_draft` returns the caller's own draft and `null` for the same user ID in another company;
  - the 21st write tool call in a minute returns the `RATE_LIMITED` error telling the model when to retry and not to retry sooner.
- `wrangler deploy --dry-run` bundles cleanly and lists `env.USER_STATE (UserState)`.
- Neon branch `step-11` migrated through `0007_vectors.sql` and seeded for the signed-in company; D1 `learn-mcp-step-11-auth` migrated and seeded with the step 10 user/organization/member/account rows; Hyperdrive points at the `step-11` branch.
- Full `vitest run` with Hyperdrive pointed at the `step-11` Neon branch: 4 files, 40 tests pass (including `test/sales.test.ts` and the cross-tenant suite `test/tenancy/tenancy.test.ts`, with live AI embeddings for policy search).
- Test-harness fixes made while running the suite: deterministic org/user IDs seeded into D1 so `resolveTenant` finds each test caller's membership; default `limit` applied in `sales.ts` as its schema describes; `resolveIdentity` falls back to the user's earliest membership when the token has no `orgId` claim; test policy vectors use real 1024-dimension embeddings; harmless pg-cloudflare socket-closed teardown log filtered in `src/db.ts`; `company_settings` reads/writes moved to Neon `public.company_settings` (it was still looking in D1).
- Deployed `learn-mcp-step-11` with `wrangler deploy` (version `55add73f-036b-4e22-bc11-f2570f574b98`); bindings include `USER_STATE (UserState)`, `AUTH_DB`, `HYPERDRIVE`, `SETTINGS_KV`, `AI`.
- Live check: `/.well-known/oauth-protected-resource` returns 200 with the step 11 resource metadata, and `/mcp` without a token returns 401. `wrangler secret list` is still empty, so `BETTER_AUTH_SECRET` must be set from the learner's own terminal before signing in: `npx wrangler secret put BETTER_AUTH_SECRET`.

## Tenant isolation

- Every draft and rate-limit counter lives in one `UserState` object per `org:<orgId>:user:<userId>`, built only from the verified tenant context (`tenantObjectName`); no tool takes a company or user ID as input.
- `add_to_draft` validates `productId` and `customerId` against the caller's company before storing them; `submit_draft` writes through `createOrder`'s tenant-scoped, RLS-protected transaction.
- All draft tools derive the object from the token, so the same user ID in another company reaches a different object. Covered by `test/durable-objects.test.ts`.
- Rate limits are per user per company, so one company's usage cannot spend another's calls.

## Client testing

- [x] Deployed `learn-mcp-step-11` (version `ee8cac98-5bb6-48f8-bd6a-9b6644cd63c9`) at `https://learn-mcp-step-11.agent-run.workers.dev/mcp`; `BETTER_AUTH_SECRET` set in production.
- [x] Claude: built a draft over several messages (`add_to_draft`, `view_draft`), submitted it (`submit_draft` → order `f907988f-86cf-487c-9dc8-d215c83e1427`, draft cleared after save), triggered the `RATE_LIMITED` error. Screenshot: `claude.png`.
- [x] ChatGPT: same flow (draft build → submit → rate limit). Screenshot: `chatgpt.png`.
- [x] Confirm the cross-tenant suite with Neon available (`npx vitest run test/sales.test.ts test/tenancy/tenancy.test.ts`) - passed on the step-11 Neon branch (40 tests total).

## Practice answers (step 11)

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 D, 7 A, 8 B, 9 C, 10 C, 11 D, 12 B, 13 A, 14 C, 15 D

## Reflection

What I learned: Durable Objects give each user their own consistent state — a draft order and a write rate limit — right next to the MCP server, so the stateless /mcp handler stays stateless while the object holds per-user state.

What was hard and how I got past it: Step 11 was difficult to cover. I got through it by wiring the UserState Durable Object, adding the draft and rate-limit tools, connecting it to Neon through Hyperdrive, and testing the draft flow and rate limit end to end in Claude and ChatGPT.

What I will learn next: How to add more tools that fulfil client requirements, and how background work with Queues and Workflows fits into the MCP server.
