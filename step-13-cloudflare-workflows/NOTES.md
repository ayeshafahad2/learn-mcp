https://learn-mcp-step-13.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-13` on Cloudflare Workers. Adds background year-end sales report generation with Cloudflare Workflows on top of step 12's multi-tenant Neon sales data, D1 auth, Durable Objects and widgets.

## Step 13 additions

- `wrangler.jsonc`: Workflow binding `REPORT_WORKFLOW` -> workflow `learn-mcp-step-13-report`, class `generate_sales_report`. The Worker is `learn-mcp-step-13` with `BETTER_AUTH_URL` pointing at its own URL and the `BETTER_AUTH_SECRET` Worker secret set. It reuses step 12's D1 (`AUTH_DB`), KV (`SETTINGS_KV`) and Hyperdrive (`HYPERDRIVE`, Neon database `a1c14c8c35764284a37a19f9e3751bb8`) resources.
- `db/migrations/0009_reports.sql`: `reports` table keyed by `(org_id, run_id)`, with `user_id`, `report_title`, `report_year`, `status` (processing, awaiting_approval, published, refused, failed), `current_step`, `error`, `refusal_reason`, `summary jsonb`, `approved_by` and timestamps. Forced RLS scoped to `current_setting('app.tenant_id', true)` and least-privilege grants to `step11_connector` (no truncate).
- `src/workflow.ts`: `generate_sales_report` extends `WorkflowEntrypoint<Env, ReportWorkflowParams>`. Steps: `mark-reading-orders`; `read-orders-page-N` reads 100 joined order rows at a time for the report year through `withTenant` and saves only small per-page totals, not raw rows; `compute-report-summary` is a pure merge into totals by month, top products and top customers; `save-report` upserts on `(org_id, run_id)` so a retry cannot duplicate the report; `wait-for-approval` uses `step.waitForEvent` for the `report-approved` event with a two-day timeout and records `refused` if it times out; `publish-report` re-checks in D1 that the approver is still an admin and the starter is still a member, then sets `published` or ends as `refused` with a clear reason. Unexpected errors are recorded as `failed` before the Workflow rethrows.
- `src/mcp-server.ts`: `start_sales_report` (write tool, rate-limited) resolves the year (input or latest year with orders) inside the tenant transaction, inserts a `reports` row, creates the Workflow instance with ID = run ID and the step 7 tenant envelope as params, and returns the run ID immediately. `get_report_status` (read-only) returns stored status, current step, error/refusal reason and a validated short summary, filtered by `org_id`, `run_id` and `user_id`, and reconciles with the live Workflow instance when it errored. `approve_report` (write tool, rate-limited) re-checks the caller's current admin role, verifies the run belongs to their company and is `awaiting_approval`, then sends the `report-approved` event to that instance.
- `src/index.ts`: the real MCP handler (`requireMcpAuth` from `@better-auth/mcp`, `createMcpHandler`, OAuth sign-in and consent pages) and exports `generate_sales_report` alongside `UserState`.
- `test/workflow.test.ts`: unit tests for page aggregation/summary and `checkPublishAuthority`; integration tests in the Workers runtime with local Workflows and Neon covering start -> awaiting approval -> admin approval -> published, cross-company and cross-user isolation, refusal after the approver is demoted, and refusal after the starter is removed. Step 12's queue-specific tests (`order-imports.test.ts`, `queues.test.ts`) were removed for this step.

## Verification

- `npx tsc --noEmit` clean.
- `npm test` (with `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` set from `.dev.vars`): 5 test files, 47 tests passed, including 7 in `test/workflow.test.ts`.
- `npm run db:migrate` applied `0009_reports.sql` (8 earlier migrations skipped).
- `npx wrangler deploy --dry-run` and `npx wrangler deploy` succeeded with `REPORT_WORKFLOW (generate_sales_report)` bound; `BETTER_AUTH_SECRET` set on the deployed Worker.
- Live checks: `/` returns 200; `POST /mcp` without a token returns 401 with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-13.agent-run.workers.dev/.well-known/oauth-protected-resource/mcp"`; that metadata URL returns the resource metadata; `/sign-in` returns 200.

## Tenant isolation

- Every Workflow run carries the step 7 tenant envelope (`orgId`, `userId`, `requestId` = run ID) in its params, created only from the verified tenant context; no tool or Workflow takes a company ID from input.
- Every Workflow step queries Neon through `withTenant` (which sets `app.tenant_id` per transaction) and the `reports` table also filters by `org_id` and `run_id`.
- `get_report_status` filters by `org_id`, `run_id` and `user_id`, so another company or another user in the same company gets `not_found`. `approve_report` checks the caller's current membership and admin role in D1 and looks up the run only inside the caller's company.
- `reports` has forced RLS with `step11_connector` policies; migration 0009 grants only select/insert/update/delete and revokes truncate.

## Authority at run time

- `approve_report` re-checks that the caller is still an admin at call time before sending the event.
- The `publish-report` Workflow step re-checks in D1, after receiving the event and right before publishing, that the approver is still an admin of the run's company and the run's starter is still a member; otherwise it marks the run `refused` with a clear reason and does not publish.
- `test/workflow.test.ts` proves both cases: approver demoted before publish ends `refused` ("no longer an admin", `approved_by` null); starter removed before publish ends `refused` ("no longer a member").

## Client testing

- [x] Claude: start a report, check status until awaiting approval, approve it, check status until published. Run `report-d3e4ce96-5cb9-48d4-ba83-7ed241cab12e` reached `awaiting_approval`, approval was sent, and it ended `published` with 5 orders and 827.50 revenue. Screenshots: `claude.png`, `claude-2.png`.
- [x] ChatGPT: same flow. Run `report-4bf16cf6-ea81-4b41-bc95-9963c5d6a741` went `processing` -> `awaiting_approval` -> `approval_sent` -> `published` with the same 5 orders and 827.50 revenue. Screenshots: `chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`.

## Practice answers (step 13)

Practice: 1 C, 2 B, 3 A, 4 D, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C, 11 C, 12 A, 13 D, 14 B, 15 D

## Reflection

What I learned: Cloudflare Workflows give durable execution for ordered multi-step jobs inside the same Worker that serves `/mcp`. Each named `step.do` result is saved, so a resumed run skips finished steps, and `step.waitForEvent` lets a run wait for an approval for days without using CPU. Steps must be idempotent (an upsert keyed by the run ID) and should return small references or aggregates rather than raw rows.

What was hard and how I got past it: After copying step 12, the deployed `/mcp` endpoint returned a placeholder response instead of the OAuth-protected MCP handler, so Claude and ChatGPT rejected the connector. Restoring the real `requireMcpAuth`/`createMcpHandler`/OAuth sign-in flow from step 12, exporting a real `WorkflowEntrypoint` class instead of a plain class, adding the missing `BETTER_AUTH_SECRET` Worker secret, and applying the new `reports` migration fixed it. Testing the authority rule needed the publish step to re-check both the approver's admin role and the starter's membership in D1 after the approval event.

What I will learn next on my own: Long-running work with MCP Tasks (step 14) built on the same Workflow engine, and events (step 15).

## Submission checklist

- [x] Your fork is synced with the bootcamp repo
- [x] All code for this step is in `step-13-cloudflare-workflows/` and pushed to your fork
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to your own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: every Workflow run carries the tenant envelope, and status and approval tools refuse another company's runs
- [x] Authority at run time: a test demotes the approver between approval and publish, and the report is not published
- [x] It works in claude.ai or Claude Desktop
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder as `claude.png` and `chatgpt.png` (add more files if you need them, and crop out anything private), showing a report being started, checked until it finishes, and approved in **Claude** and **ChatGPT**
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] **[Reflection](../docs/take-charge-of-your-own-learning.md#after-each-step-reflect):** `NOTES.md` ends with three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own
- [x] Tagged `step-13-done` and pushed (in GitHub Desktop: **History**, right-click the commit, **Create Tag.**, then **Push origin**)
- [x] Submitted once through the [form](https://forms.gle/u1m8F7UjDJxk3J9M6), or your response there updated: fork URL, the last step you completed and its live server URL (see [SUBMITTING.md](../SUBMITTING.md#8-submit-your-work))

## References

- [Cloudflare Workflows](https://developers.cloudflare.com/workflows/)
- [Rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)
- [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)
- [Workflows pricing](https://developers.cloudflare.com/workflows/reference/pricing/)
