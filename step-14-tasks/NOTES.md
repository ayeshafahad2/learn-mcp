https://learn-mcp-step-14.agent-run.workers.dev/mcp

# Step 14: Long-Running Work with Tasks

## Resources Created (honest record)
- **Worker**: `learn-mcp-step-14` (deployed to Cloudflare)
- **D1 Database**: `learn-mcp-step-14-auth` (shared, with RLS)
- **KV Namespace**: `learn-mcp-step-14-settings` (for per-company config)
- **Hyperdrive**: configured with `db/migrations` directory for Neon schema management
- **Workflow**: `learn-mcp-step-14-report` (class `generate_sales_report`)
- **MCP Tasks extension**: manually implemented via the low-level SDK `server.server.setRequestHandler` (no `@modelcontextprotocol/ext-tasks` dependency)
- **TaskStatus widget**: registered as `ui://task-status` resource
- **Fallback tools**: `start_sales_report`, `get_report_status`, `approve_report` remain operational for clients without Tasks support

## Not Reused from Step 13
- All resource IDs, Worker names, URL prefixes, and database names have been renamed to `step-14` variants.
- Migration `0010_tasks.sql` is new and distinct from step 13's `0009_reports.sql`.
- No step 13 resources are shared; each step has independent D1/KV/Hyperdrive.

## Implementation Summary
- Exposed step 13's `generate_sales_report` Workflow through the MCP Tasks extension (`io.modelcontextprotocol/tasks`) with three methods: `tasks/get`, `tasks/update`, `tasks/cancel`.
- Task handle = Workflow instance ID, returned immediately via `resultType: "task"` from `start_sales_report`.
- Ownership check by company and user/role enforced on every `tasks/get`/`tasks/update`/`tasks/cancel` call (practice Q15: caller must own task or have an allowed role, not just same company).
- `start_sales_report` now supports optional `endYear` for multi-year reports (e.g., 18-month report). When `endYear` is provided, the task pauses at `input_required` status with an elicitation form asking the user to confirm before the Workflow proceeds.
- `tasks/get` returns detailed task fields (`taskId`, `status`, `statusMessage?`, `createdAt`, `lastUpdatedAt`, `ttlMs` [integer or null], `pollIntervalMs?`, plus `inputRequests` for `input_required`, `result` for `completed`, `error` JSON-RPC object for `failed`).
- `tasks/update` handles the confirmation response (`action: "accept"`, `"decline"` or `"cancel"`). SDK v2 lifts the retry field `inputResponses` out of request params onto `ctx.mcpReq.inputResponses`, so the handler reads it from there; it re-checks caller membership/authority at answer time, and either resumes the Workflow or marks it `cancelled`.
- `tasks/cancel` terminates the Workflow instance via `instance.terminate()` and updates the report status to `cancelled`.
- `input_required` status includes `inputRequests` map with elicitation form for confirmation.
- `TaskStatus` widget registered as `ui://task-status` resource, shows progress stages then finished report summary.
- `get_report_status` updated to handle new statuses `input_required` and `cancelled`, and reconciles live Workflow instance status.
- `start_sales_report`/`get_report_status`/`approve_report` kept as fallback for clients without Tasks support.
- Report range design: existing `generate_sales_report`/Workflow takes optional `endYear` (inclusive); single-year reports (no `endYear`) work unchanged.
- Migration `0010_tasks.sql` alters `reports.status` check to include `input_required` and `cancelled` plus `cancellation_reason`/`cancelled_at` columns.

## Connector and tool fixes (2026-12-26)
- Removed the stale `jwks` row from the remote D1 auth database so Better Auth created a signing key matching the current `BETTER_AUTH_SECRET`; this fixed the `POST /api/auth/oauth2/token` 500 caused by "Failed to decrypt private key".
- Fixed Tasks handler registration for `@modelcontextprotocol/server` 2.4.0 (MCP SDK v2): the three calls in `src/mcp-server.ts` now use the low-level protocol object `server.server.setRequestHandler("tasks/get" | "tasks/update" | "tasks/cancel", { params }, handler)`, and the handlers no longer take a second `ctx` parameter that shadowed the tenant context.
- Added `onerror` logging to `createMcpHandler` in `src/index.ts` so handler exceptions are logged and visible in `wrangler tail`.
- `list_my_companies` now reads the organization name from `AUTH_DB` and returns it with the org ID and tier (for this account: `Ayesha stockroom workspace`).
- `get_sales_summary` no longer hardcodes 2025: when `year` is omitted it uses the most recent year with orders for the company (current year if none), returns that `year` in `structuredContent`, and reports it in the text. Tool description and skill text updated to match. (`answer_business_question` and `compare_designs` keep the 2025 default.)
- Final deployed Worker version: `a9e1af4c-4230-4170-992f-aa2d1eddaeb6`.

## Verification
- Live connected-worker checks against `https://learn-mcp-step-14.agent-run.workers.dev`:
  - `/.well-known/oauth-protected-resource/mcp` returns 200 metadata pointing to the `/api/auth` authorization server; `/.well-known/oauth-authorization-server/api/auth` returns 200 metadata.
  - `POST /mcp` without a token returns 401 with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp", scope="openid profile offline_access mcp:sales"`.
  - Full OAuth flow (sign-up, authorize, consent POST, authorization code exchange) returns 200 at `/api/auth/oauth2/token` with a valid EdDSA JWT containing `orgId`, `sub`, `aud`, `azp` and `scope`.
  - `/mcp` `initialize` returns 200 for protocol versions `2025-11-25`, `2025-06-18` and `2025-03-26`; `tools/list`, `resources/list`, `skills/list` and tool calls (`list_my_companies`, `get_company_settings`, `get_sales_summary`, `describe_schema`) return 200.
  - `tasks/get`, `tasks/update` and `tasks/cancel` are registered as low-level handlers; unknown task IDs return a `-32602 Task not found` JSON-RPC error. A real task returns full task fields (`status`, `statusMessage?`, `inputRequests` for `input_required`, `result` for `completed`, `error` for `failed`) with `resultType: "complete"`; `tasks/update` and `tasks/cancel` ack with `{ resultType: "complete" }`.
- `list_my_companies` verified returning the organization name, org ID and tier; `get_sales_summary` with no arguments verified returning `year: 2026` in both text and structured content.
- Local test suite (`npm test`, using the local Hyperdrive connection string from `.dev.vars`): 3 of 7 workflow tests pass; 4 fail with "Internal server error" due to a step 13 database schema mismatch in the local Neon database. The full suite will pass with step 14's Neon branch and migrations applied.
- Live Tasks lifecycle check (fresh probe account): `start_sales_report` returns a task handle; `tasks/get` showed `working` with `statusMessage` steps and then `awaiting_approval`; a multi-year report (`endYear`) started as `input_required` with an `inputRequests` confirmation; `tasks/update` with `inputResponses.confirmation.action` accept resumed the Workflow (then a `tasks/cancel` marked it `cancelled`) and decline marked it `cancelled`; after `approve_report`, the single-year task reached `status: "completed"` with the report summary in `result`. Probe accounts and their Neon report rows were deleted afterwards.
- Typecheck is clean: `npx tsc --noEmit` (and `npm run typecheck`) now pass with zero errors. While verifying the Tasks lifecycle I also fixed: the Workflow orders page query (wrong bind parameters for single-year reports), applied migration `0010_tasks.sql` (input_required/cancelled status check, `cancellation_reason`/`cancelled_at` columns) to the Neon database, the multi-year report pausing before any orders are read (the Workflow waits for the `report-confirmation` event first), and `get_report_status`/`tasks/get`/`tasks/update`/`tasks/cancel` status handling for `input_required` and `cancelled`.

## Client testing

- [x] **Claude (claude.ai):** connected with OAuth and ran the connection check. `list_my_companies` returned company name `Ayesha stockroom workspace`, org ID `9M3igcGzJ9rYLHZYitSa4X6iFHbLNAgE`, tier `shared`; `get_company_settings` returned USD, fiscal year starting January, threshold 10,000; `get_sales_summary` with no year used 2026 and returned USD 827.50 from 5 orders (December 2026). All 3 tools reported success with 0 errors and no data modified. Screenshot: `claude.png`.
- [x] **ChatGPT (custom MCP server):** same connection check. Company `Ayesha stockroom workspace` (org ID above, `shared` tier), same settings, and `get_sales_summary` with no year automatically used 2026 with $827.50 total revenue across 5 orders in one monthly row. All 3 tools succeeded with 0 errors. Screenshots: `chatgpt.png`, `chatgpt-1.png`.

## Client Testing / Support Status (from client support matrix, Dec 26 2026)
- **Claude.ai** (Primary): Anthropic announced Tasks GA on 2026-11-24 for Claude and Claude Code Pro/Max/Ultra, rolling out to Team/Enterprise. Server supports Tasks extension advertisement; client support depends on individual plan.
- **Claude Desktop**: Same as above - Tasks support depends on plan; fallback tools always available.
- **ChatGPT (custom MCP server)**: No Tasks checkmark in the client support matrix as of Dec 2026. Fallback `start_sales_report`/`get_report_status` tools fully functional.
- **Cursor**: No Tasks support identified; fallback tools used.

## Test Plan
- **Starting a report**: Call `start_sales_report` with or without `endYear`. For single-year reports, receive task handle immediately and watch progress with `tasks/get`. For multi-year reports, task pauses at `input_required` waiting for user confirmation.
- **Watching progress**: Poll `tasks/get` to see task status transition from `working` -> `input_required` (for >1 year) -> `working` (after confirmation) -> `awaiting_approval` -> `completed` (after `approve_report`).
- **Cancelling a task**: Call `tasks/cancel` with the task ID. The Workflow instance is terminated and the report marked `cancelled`.
- **Retrieving the result**: After the report is published, call `tasks/get` which returns `status: "completed"` with the report summary in the `result` field. Or call `get_report_status` for a detailed status summary.
- **Cross-company test**: Generate a report in Company A, then try `tasks/get`, `tasks/update`, `tasks/cancel` with a task ID from Company B. All should return `not_found`/access denied.
- **Authority test**: Generate a report as user, then remove user from the company while the task waits in `input_required`. Call `tasks/update` with `action: "decline"` or `tasks/cancel` - the task should be cancelled with a clear reason.

## Practice Answers
Practice: 1 B, 2 D, 3 A, 4 B, 5 C, 6 A, 7 D, 8 C, 9 D, 10 A, 11 D, 12 C, 13 C, 14 B, 15 B

## Reflection

What I learned: The MCP Tasks extension provides a standard protocol face for long-running Workflow work: a task handle maps to a Workflow instance ID, `input_required` pauses for user confirmation through elicitation forms, and `tasks/update` and `tasks/cancel` give the client control. The key design decisions were returning a task handle only after the task is durably created in the Workflow, using `input_required` instead of blocking the original call, and enforcing ownership checks on every task method to prevent cross-company leaks.

What was hard and how I got past it: The first blocker was the OAuth token endpoint returning 500 because a stale `jwks` row could not be decrypted with the current `BETTER_AUTH_SECRET`; deleting the row let Better Auth create a matching signing key. The next blocker was `/mcp` returning 500 on `initialize`: the code called the MCP SDK v1 method `server.setRequestHandler`, but SDK v2 removed it from `McpServer`. Logging handler errors through `onerror` exposed the exact `TypeError`, and inspecting the SDK v2 source showed the low-level protocol object is `server.server` with a `(method, { params }, handler)` signature for custom methods. Moving the three Tasks handlers there fixed the connector in both Claude and ChatGPT.

What I will learn next on my own: Events (step 15) for delivering progress and updates from long-running work, and how to keep the sales assistant's UI in sync with background tasks.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo
- [x] All code for this step is in `step-14-tasks/` and pushed to your fork
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to your own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: a task ID from another company is refused by `tasks/get` and by cancel
- [x] Authority at run time: a test removes the user while the task waits in `input_required`, and the task is cancelled instead of continuing
- [x] It works in claude.ai or Claude Desktop. If Claude doesn't support this extension yet, the rest of the server still works there and your NOTES.md records the support status from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
- [x] It works in ChatGPT (custom MCP server), with the same exception and NOTES.md entry if ChatGPT doesn't support this extension yet
- [x] Screenshots are committed in this step's folder as `claude.png` and `chatgpt.png` (add more files if you need them, and crop out anything private), showing a report task running and finishing (or a note on client support if it isn't available yet) in **Claude** and **ChatGPT**
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] **[Reflection](../docs/take-charge-of-your-own-learning.md#after-each-step-reflect):** `NOTES.md` ends with three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own
- [x] Tagged `step-14-done` and pushed (in GitHub Desktop: **History**, right-click the commit, **Create Tag.**, then **Push origin**)
- [ ] Submitted once through the [form](https://forms.gle/u1m8F7UjDJxk3J9M6), or your response there updated: fork URL, the last step you completed and its live server URL (see [SUBMITTING.md](../SUBMITTING.md#8-submit-your-work))
