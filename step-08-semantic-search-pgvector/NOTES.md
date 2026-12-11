https://learn-mcp-step-08.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-08` on Cloudflare Workers. Multi-tenant Neon business data with pgvector semantic search; D1 keeps auth only.

## Step 08 additions

- `db/migrations/0007_vectors.sql`: enables pgvector extension, creates `policy_documents` and `policy_passages` tables (org_id in every key, forced row-level security), adds `description` and `description_embedding` columns to `products`.
- `src/embed.ts`: `embed()` helper calls `@cf/baai/bge-m3` via the Workers AI `AI` binding, validates every vector has 1,024 dimensions, includes deterministic test embedder for CI (no network).
- `src/sales.ts`: three new tools — `search_sales_policy` (cite + abstain), `find_products` (meaning-based product search), `add_policy_document` (admin only, splits document into passages, embeds, stores in one transaction).
- `src/mcp-server.ts`: registers all 10 tools (7 from step-07 + 3 new search tools).
- `evals/retrieval.json`: 12 questions (6 per company: 5 answerable + 1 off-topic each), with expected document/line or abstain, threshold 0.3.
- `scripts/embed.mjs`: loads policy documents for two companies, embeds passages via Workers AI API.
- `scripts/eval-retrieval.mjs`: runs the retrieval question set, reports found-in-top-three and correct abstentions, fails if either drops.
- `test/tenancy/tenancy.test.ts`: extended with cross-tenant search tests — company A cannot see company B's passages and vice versa.

## Verification

`npx tsc --noEmit` clean. Typecheck passes with `SETTINGS_KV`, `AUTH_DB`, `HYPERDRIVE`, `AI` bindings. `npm run db:migrate` applies `0006_tenants.sql` and `0007_vectors.sql` to Neon.

## Client testing note

Claude Desktop cannot complete Better Auth OAuth sign-in: its embedded MCP browser does not send the `Origin` header, so `/sign-in` returns `MISSING_OR_NULL_ORIGIN`. This is a Claude Desktop client limitation, not a server bug. ChatGPT sign-in works. `describe_schema` works in Claude without sign-in.

## Practice answers (step 08)

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D, 11 D, 12 C, 13 C, 14 A, 15 A

## Reflection

What I learned: how to add semantic search to an MCP server using pgvector and Workers AI — splitting documents into passages, embedding with bge-m3 (1,024 dimensions), cosine distance search, citations with document and line numbers, and abstaining below a threshold. What was hard: ensuring every search stays inside the signed-in company under forced row-level security (the company comes from the token, never from tool input), and tuning the abstain threshold so answerable questions are found while off-topic questions abstain. How I got past it: I tested both shared and dedicated tiers, verified every cross-tenant search attempt fails, and tuned the threshold on the eval question set. What I will learn next on my own: generative UI with MCP Apps widgets, Durable Objects for per-user state, and background jobs with Queues in step 09.
