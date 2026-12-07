# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.agent-run.workers.dev/mcp

## What this step adds

The step 3 notes server is now an OAuth-protected resource. Better Auth is the authorization server and Cloudflare D1 holds only auth data; notes stay in Workers KV.

- `mcp()` from `@better-auth/mcp` is the OAuth 2.1 provider (no second `oauthProvider()` plugin).
- `jwt()` signs access tokens and publishes `/api/auth/jwks`; its `/token` route and `set-auth-jwt` header are disabled.
- `cimd()` accepts Client ID Metadata Documents with the `mcp-2026-07-28` profile. DCR is kept only as a fallback for older clients.
- `organization()` gives every new user a personal company. The creator is an `owner`, which this server treats as admin-level.
- Access tokens carry a signed `orgId` claim added by `customAccessTokenClaims`. On every request the server re-reads membership and role from D1 (`member` joined to `user`), so removal or demotion takes effect on the next call. The company and user never come from a tool argument.
- `/mcp` is wrapped in `requireMcpAuth`; missing tokens get a JSON-RPC 401 with `WWW-Authenticate: Bearer resource_metadata=...`. Verified claims become MCP SDK `AuthInfo`, and the factory builds a fresh server per request with that identity.
- Notes are stored under `org:<orgId>:user:<userId>:note:<time>:<id>` with an `...:id:<id>` lookup key. `list_notes`, `get_note`, `delete_note`, `resources/list` and `resources/read` are all scoped to these prefixes.
- `list_company_members` is admin-only; members and callers from other companies get a 403-style tool error.

## Resources created on my own Cloudflare account

```bash
npx wrangler kv namespace create learn-mcp-step-04-notes
npx wrangler d1 create learn-mcp-step-04-auth
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local
npm run deploy
```

`migrations/0001_better_auth.sql` was generated with `npx auth generate --config ./auth.config.ts --output ./migrations/schema.sql --yes` and renamed to a numbered migration. `auth.config.ts` is a CLI-only config backed by in-memory SQLite; the running Worker uses the D1 binding in `src/auth.ts`. No secret is committed: `.dev.vars.example` holds placeholders and `.dev.vars` is git-ignored.

## Run, test, deploy

```bash
npm install
npm run dev        # local server at http://localhost:8787/mcp
npm test           # 22 tests in the Workers runtime
npm run typecheck  # wrangler types && tsc
npm run deploy     # https://learn-mcp-step-04.agent-run.workers.dev
```

All 22 tests pass and typecheck is clean. Tests cover the 401 challenge, the five tools and their annotations, KV key prefixes, cross-user and cross-company isolation, the admin role check, note resources, the prompt, identity lookup after demotion/removal, and the CIMD transport's redirect and 304 behaviour.

## Live verification

Checked against the deployed Worker:

- `GET /` returns the plain-text health check.
- `GET /.well-known/oauth-protected-resource` and `GET /api/auth/.well-known/oauth-authorization-server` return valid discovery documents; `/api/auth/jwks` answers 200.
- `POST /mcp` without a token answers 401 with the RFC 9728 challenge.
- A full authorization-code + PKCE flow was run with a dynamically registered public client: authorize → `/sign-in` (email/password sign-up) → `/consent` → callback with code → `/api/auth/oauth2/token` → `tools/list`, `create_note` and `list_company_members` with the issued bearer token. The company owner can list one member, as expected.
- `https://chatgpt.com/oauth/client.json` was fetched successfully by the deployed Worker's CIMD transport, and the same ChatGPT client reached the consent screen. Its token endpoint requires `private_key_jwt`, so a public DCR client was used for the token smoke test.

## Security review

- Tokens are verified locally against the auth instance's JWKS; issuer, audience (`RESOURCE_URL`) and expiry are checked by `requireMcpAuth`.
- `BETTER_AUTH_SECRET` is a Wrangler secret, never in code. `.dev.vars` is ignored by git.
- The custom CIMD fetcher requires HTTPS, refuses credentials, loopback/private hosts and every non-GET/HEAD method, uses `redirect: "manual"`, rejects 301/302/303/307/308 and opaque redirects, and lets a 304 through with `If-None-Match`. Workers cannot pin a DNS answer after resolution, so this enforces the application-layer part of the CIMD contract only; that limitation is recorded here rather than hidden.
- The consent page verifies the signed OAuth query with `verifyOAuthQueryParams` before rendering, shows the `client_id` host and redirect host, and treats client-supplied names as untrusted text. It does not hotlink client logos.
- CORS is limited to localhost, this Worker's hostname, claude.ai and the two ChatGPT hosts; the 401 response exposes `WWW-Authenticate` to those origins.
- `refreshTokenReuseInterval` is set to `0` so a rotated refresh token cannot be replayed inside a grace window.
- Admin authorization is checked in the tool handler on every call, not by hiding the tool from `tools/list`.

## Client testing

Connected `https://learn-mcp-step-04.agent-run.workers.dev/mcp` in Claude and ChatGPT, signed in, and tested: create a meeting note, list notes, read a note, list company members, and summarize meeting notes. Screenshots were captured and saved as `test-1` and `test-2`: rename/copy them to `claude.png` and `chatgpt.png` in this folder before committing, cropping out anything private. ChatGPT was tried against the deployed URL (its CIMD fetch from local `wrangler dev` can hit a bot-check page).

**Project defence video:** _add the link here before committing._ i will add in some time . 

## Practice questions

Practice: 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A


## Reflection
- **What I learned:** I learned how MCP servers implement OAuth 2.1 discovery via `401` `WWW-Authenticate` headers, enforce strict multi-tenant data isolation using scoped KV prefixes (`org:<orgId>:user:<userId>:`), re-verify organization membership on every request, and restrict sensitive tools like `list_company_members` with RBAC.

- **What was hard and how I got past it:** Understanding the exact OAuth discovery handshake and why client-supplied user/org IDs can never be trusted over server-verified token claims was challenging at first, so I traced the live sign-in flow and worked through scenario questions step by step.

- **What I will learn next on my own:** Next, I will move to Step 5 to replace KV note storage with Neon Postgres and relational SQL queries while preserving tenant isolation.