https://learn-mcp-step-10.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-10` on Cloudflare Workers. Multi-tenant Neon business data with pgvector semantic search; D1 keeps auth only. Deployed version `a32139fd-cbc3-4048-9e81-c1864b0f3f3c` (debug logging used during diagnosis removed before commit; redeploy optional since it is console.log only).

## Step 10 additions

- `src/skills.ts`: serves skills through the MCP Skills extension (`@modelcontextprotocol/server/ext/skills`) instead of a single `skill://{name}` resource. `createSkillSource(ctx)` is built per request from the tenant context, so `skills/list`, `skills/get` and `resources/read` only ever expose that caller's skills.
- Shared skill `monthly-sales-review` (`skill://monthly-sales-review/SKILL.md`) written inline and versioned at `src/skills/monthly-sales-review.skill.md`, with `name`/`description` frontmatter so the client can list it before loading.
- Per-company skill `company-playbook` (`skill://company-playbook/SKILL.md`) built on every call from the signed-in company's `company_settings` row (currency, fiscal year start, sales threshold; defaults USD / month 1 / 10000). Settings are rendered as quoted JSON data under a fixed heading, never as instructions to the model.
- `src/mcp-server.ts`: attaches a per-request `SkillsExtension` with `cacheHint: { ttlMs: 0, cacheScope: "private" }`, so per-company skill lists and contents are never cached publicly. `skillEntry` computes a sha256 digest of each `SKILL.md`, so changing playbook settings changes the digest and the client asks for approval again. Admin-only `update_company_playbook` stores the settings and clears the KV cache.
- `src/sales.ts`: fixed `top_products` (`join orders o on o.order_id = oi.order_id`; the old `o.order_id = o.order_id` self-comparison caused a cartesian product that inflated revenue) and removed the duplicate `join orders o` in `getSalesSummary` for the product/customer groupings (which errored with `table name "o" specified more than once`). Top products now sum to the 3,892.5 year total.
- Auth fixes so Claude connects: CORS headers and OPTIONS preflight on `/api/auth/*` and other browser-facing routes, and a dedicated `learn-mcp-step-10-auth` D1 database (own `BETTER_AUTH_SECRET`), with the existing user, account, organization and owner membership copied across.

## Verification

- `npx tsc --noEmit` clean.
- `skillEntry` builds both skills with valid frontmatter, digests and URIs (`skill://monthly-sales-review/SKILL.md`, `skill://company-playbook/SKILL.md`).
- `npm test` cannot run here because of the pre-existing vite 5.4.9 / vitest 5.1.2 package mismatch (`ERR_PACKAGE_PATH_NOT_EXPORTED: './module-runner'`), the same as step 09; not fixed in this step.
- Deployed with `npx wrangler deploy`; the top-products and grouped-summary queries were verified through Claude/ChatGPT after the deploy.

## Tenant isolation

- The shared `monthly-sales-review` skill contains no company data and only names the company-scoped tools.
- `company-playbook` is built from `company_settings` for the org in the verified token; the tenant comes from the token, never from tool input, and each request gets its own skill source.
- All skill responses use `cacheScope: "private"` with `ttlMs: 0`.
- `update_company_playbook` requires the admin role and re-checks it on every call.

## Client testing

- Connected and signed in to `https://learn-mcp-step-10.agent-run.workers.dev/mcp` in Claude and ChatGPT; all 15 tools work in both (orders and sales summaries returned in each).
- Skills over MCP support status from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix): Claude supports the extension as a public beta (on by default for Pro, Max and Ultra plans; enabled by an admin on Team plans; Enterprise to follow). ChatGPT has partial support.
- Skill prompts tested after the Skills extension fix (screenshots in this folder as `claude.png` and `chatgpt.png`):
  - Claude: the `skills/list` extension was never requested by the client (verified in Worker logs: only `tools/call`, `tools/list`, `resources/list`, `server/discover`), so `monthly-sales-review` and `company-playbook` were not surfaced. Claude answered using Stockroom tools instead — December 2025 figures ($571 revenue, 4 orders) correct — which shows the server and tools work; the skill listing is gated client-side by plan/feature availability (reconnect the connector in a new chat if your plan includes the beta).
  - ChatGPT: did not surface the MCP skills either (partial support per the matrix); tools work.
- The earlier note that Claude Desktop could not sign in is resolved: the auth endpoints now send CORS headers and step 10 uses its own D1 database.

**Project defence video:** [add your screen-recording link here]

## Practice answers (step 10)

Practice: 1 B, 2 C, 3 D, 4 B, 5 C, 6 A, 7 D, 8 B, 9 C, 10 A, 11 C, 12 A, 13 A, 14 D, 15 D

## Reflection

What I learned: how the MCP Skills extension lets a server publish a shared `monthly-sales-review` skill plus a per-company `company-playbook` through `skills/list`, `skills/get` and skill resource URIs, with frontmatter metadata, private caching and content digests so clients re-approve changed skills. What was hard: making Claude's connector complete sign-in and getting the skill to be discoverable at all — I traced the token endpoint error to a mismatched secret across D1 databases, added the missing CORS headers, gave step 10 its own auth D1, and replaced the hand-written resource with the real Skills extension while also fixing two inflated/rejected sales SQL joins. How I got past it: checked the Worker logs during sign-in, read the SDK's skills source, retested with targeted prompts in both clients, and kept company settings as data inside a fixed template. What I will learn next on my own: Durable Objects for per-user state in step 11.
