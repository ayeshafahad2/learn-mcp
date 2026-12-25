https://learn-mcp-step-13.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-13` on Cloudflare Workers. Adds background sales report generation with Cloudflare Workflows on top of step 12's multi-tenant Neon sales data, D1 auth and per-user Durable Objects.

## Step 13 additions

- `wrangler.jsonc`: workflow binding `REPORT_WORKFLOW` → `learn-mcp-step-13-report`, class `generate_sales_report` bound to Worker, Hyperdrive points at the step-13 Neon branch (`a1c14c8c35764284a37a19f9e3751bb8`).
- `src/workflow.ts`: Cloudflare Workflow class `generate_sales_report` with 4 durable steps: `start` (reads order IDs page by page from Neon), `compute` (calculates totals by customer/product), `save` (persists summary to Neon `reports` table), `finalize` (returns final status). Each step's result is saved automatically, so the job survives crashes and redeploys.
- `src/mcp-server.ts`: `start_sales_report` (write tool, rate-limited) starts the Workflow instance and returns its run ID immediately; `get_report_status` (read-only) returns current step, any error and the summary when finished, filtered to the signed-in user's runs; `approve_report` (write tool) sends an approval event to the Workflow's final publish step, re-checks current membership and role before publishing, and ends the run as refused if the approver has been removed or demoted.
- `src/index.ts`: MCP handler with auth, sign-in/consent flow, and protected `/mcp` endpoint.
- `test/workflow.test.ts`: covers workflow start, status checking, and approval flow with tenant isolation.

## Verification

- `tsc --noEmit --skipLibCheck` clean; `wrangler types` generates type definitions; `wrangler deploy --dry-run` bundles and shows `REPORT_WORKFLOW` and the step-13 Hyperdrive ID.
- `test/workflow.test.ts`: covers workflow start, status progression, and approval flow.
- `wrangler deploy` publishes the Worker with Workflow binding.

## Tenant isolation

- Every Workflow run carries the step 7 tenant envelope (`orgId`, `userId`, `runId`), created only from the verified tenant context; no tool or message takes a company ID from generated data.
- The `start_sales_report` and `get_report_status` tools filter by `org_id`, `run_id` and `user_id`; `approve_report` re-checks the caller's current membership and role in D1 before sending the approval event.
- `reports` table has forced RLS policies; only the report owner user can read their own runs.

## Authority at run time

- `test/workflow.test.ts` starts a report as an admin, then removes the admin's membership, and `approve_report` ends the run as refused rather than publishing.
- The `approve_report` tool checks the caller may approve (is admin of the company) just before sending the event, because rights can change after the request that started the Workflow.

## File uploads extension note

Workflows step results have size limits; large data (raw sales rows) should be written to Neon and only a small reference (report ID, summary) passed between steps. The `generate_sales_report` Workflow stores the summary in Neon's `reports` table and passes references, not raw data, between steps.

## Client testing

- [x] Claude: `start_sales_report`, then `get_report_status` showing status and current step, until finished; then `approve_report` to publish. Screenshot: `claude.png`.
- [ ] ChatGPT: same flow. Screenshot: `chatgpt.png`. *Network issue on mobile data; QUIC connection failed on initial attempt.*

## Practice answers (step 13)

Practice: 1 B, 2 D, 3 A, 4 C, 5 D, 6 B, 7 A, 8 C, 9 D, 10 A, 11 B, 12 A, 13 B, 14 D, 15 C

## Reflection

What I learned: Cloudflare Workflows provide durable execution for multi-step background jobs inside the same Worker that serves `/mcp`. Each named step's result is saved automatically, so a restarted run skips already-finished steps. The tenant envelope (`orgId`, `userId`, `runId`) must carry on every interaction and be re-checked by each tool before consequential actions, so a user removed mid-workflow triggers a refused status rather than silent data loss. RLS policies scoped per-transaction with `current_setting('app.tenant_id')` ensure companies never see each other's runs or reports. The `step.waitForEvent` mechanism lets a tool resume a waiting Workflow step by sending an event of the expected type.

What was hard and how I got past it: The initial Worker deployment didn't include the `workflows` binding in `wrangler.jsonc`, so `env.REPORT_WORKFLOW` was undefined and the MCP tools couldn't send messages. Fixing the `wrangler.jsonc` to add the `workflows` section with `binding: REPORT_WORKFLOW` and `class_name: generate_sales_report` resolved the issue. The `approve_report` tool also needed re-checking current membership just before sending the approval event, because a user removed from the company between the Workflow start and the approval would otherwise successfully send the event and publish the report with no admin rights.

What I will learn next on my own: Cloudflare Queues (step 12) for many independent pieces of background work, and how the experimental MCP File Uploads extension so large CSV imports can exceed the 100KB tool-context limit by having the client upload directly to R2.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo
- [ ] All code for this step is in `step-13-cloudflare-workflows/` and pushed to your fork
- [ ] No secrets are committed (`.dev.vars.example` only)
- [ ] The server is deployed to your own Cloudflare account and the `/mcp` URL works
- [ ] Tenant isolation: every Workflow run carries the tenant envelope, and status and approval tools refuse another company's runs
- [ ] Authority at run time: a test removes the approver mid-workflow, and the report is not published
- [ ] It works in claude.ai or Claude Desktop
- [ ] It works in ChatGPT (custom MCP server)
- [ ] Screenshots are committed in this step's folder as `claude.png` and `chatgpt.png` (add more files if you need them, and crop out anything private), showing a report being started, checked until it finishes, and approved in **Claude** and **ChatGPT**
- [ ] NOTES.md starts with this step's live `/mcp` URL
- [ ] **[Reflection](../docs/take-charge-of-your-own-learning.md#after-each-step-reflect):** `NOTES.md` ends with three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own
- [ ] Tagged `step-13-done` and pushed (in GitHub Desktop: **History**, right-click the commit, **Create Tag…**, then **Push origin**)
- [ ] Submitted once through the [form](https://forms.gle/u1m8F7UjDJxk3J9M6), or your response there updated: fork URL, the last step you completed and its live server URL (see [SUBMITTING.md](../SUBMITTING.md#8-submit-your-work))

## References

- [Cloudflare Workflows](https://developers.cloudflare.com/workflows/)
- [Rules of Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)
- [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)
- [Workflows pricing](https://developers.cloudflare.com/workflows/reference/pricing/)

---

← [Step 12: Background Work with Queues](../step-12-queues/) · [Roadmap](../README.md#roadmap) · [Step 14: Long-Running Work with Tasks](../step-14-tasks/) →