https://learn-mcp-step-12.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-12` on Cloudflare Workers. Adds background order imports with Cloudflare Queues on top of step 11's multi-tenant Neon sales data, D1 auth and per-user Durable Objects.

## Step 12 additions

- `wrangler.jsonc`: queue producer `ORDER_IMPORT_QUEUE` -> `learn-mcp-step-12-order-imports`, consumer on that queue (`max_batch_size: 10`, `max_batch_timeout: 5`, `max_retries: 3`, dead-letter queue `learn-mcp-step-12-order-imports-dlq`) and a second consumer on the dead-letter queue. Hyperdrive points at the step-12 Neon branch (`a1c14c8c35764284a37a19f9e3751bb8`).
- `src/order-imports.ts`: CSV validation shared by the tool and the consumer (`order_date,customer_id,product_id,quantity`; exact header; max 500 data rows / 100,000 characters; batches of 50), the queue message schema (tenant envelope + `requestId` = import ID, `batchIndex`, rows), and the deterministic order ID `imp-<importId>-<rowNumber>`.
- `src/mcp-server.ts`: `bulk_import_orders` (write tool, rate-limited) validates the header and size limits, inserts an `imports` row for the signed-in company/user, splits rows into batches of 50 and sends them with the step 7 tenant envelope, then returns the import ID immediately. `get_import_status` (read-only) returns status, rows done, rows failed, the first 10 failed rows with reasons (and a truncation flag), refusal reason and whether the import finished, filtered to the signed-in company and user.
- `src/queues.ts`: the Worker's `queue()` handler for both the main queue and its dead-letter queue. On each batch it checks the import belongs to the company and user, re-checks the user's current membership and role in D1 (`resolveTenant`) before writing, marks the import `refused` with a reason if the user was removed, inserts valid orders/order_items in one RLS-scoped transaction (`withTenant`) and records failed rows in `import_failures`. Writes use `on conflict do nothing` with the deterministic order ID and `(org_id, import_id, import_row_number)` unique index, so a redelivered batch never creates duplicates. Unexpected database/network errors call `message.retry()`; row validation errors, refused imports and malformed message bodies are acknowledged with a recorded reason. The dead-letter consumer marks the failed batch's rows failed with a reason so the import finishes instead of staying `processing`.
- `db/migrations/0008_order_imports.sql`: `imports` and `import_failures` tables with forced RLS and `step11_connector` policies, plus `import_id`/`import_row_number` columns and a partial unique index on `orders`.

## Verification

- `tsc --noEmit` clean; `wrangler deploy --dry-run` bundles and shows `ORDER_IMPORT_QUEUE` and the step-12 Hyperdrive ID.
- `test/order-imports.test.ts`: CSV header, size, row validation and quoted-field tests pass offline.
- `test/queues.test.ts`: covers CSV validation before queuing, batching 51 rows into 2 batches, valid/bad rows with reasons, idempotent duplicate delivery, mid-import user removal (remaining batch refused, no extra order written), cross-company/cross-user isolation, and dead-letter failure marking.

## Tenant isolation

- Every queue message carries the step 7 tenant envelope (`orgId`, `userId`, `requestId` = import ID), created only from the verified tenant context; no tool or message takes a company ID from CSV data.
- The consumer scopes every read and write with `withTenant` (sets `app.tenant_id` per transaction), checks `imports.user_id` matches the envelope user, and re-checks membership in D1 with `resolveTenant` before consequential writes.
- `imports` and `import_failures` have forced RLS policies; `get_import_status` filters by `org_id`, `import_id` and `user_id`.

## Authority at run time

- `test/queues.test.ts` starts an import, processes batch 1, deletes the user's `member` row from D1, then processes batch 2: the import is marked `refused` with a reason and the second order is not written.

## File uploads extension note

`bulk_import_orders` currently takes CSV text inside the tool call, so it passes through the model's context and is limited to 500 rows / 100,000 characters. Once clients support MCP's experimental File Uploads extension, the tool could instead return an upload target (for example a pre-signed R2 URL under an `org:<orgId>:` key), the client would upload the file directly over HTTPS, and a queue message would tell the consumer where to read the file. The CSV validation and batch consumer would stay the same.

## Client testing

- [ ] Claude: `bulk_import_orders` with the sample CSV, then `get_import_status` showing status and failed rows. Screenshot: `claude.png`.
- [ ] ChatGPT: same flow. Screenshot: `chatgpt.png`.

## Practice answers (step 12)

Practice: [fill in your answers]

## Reflection

[What I learned]

[What was hard and how I got past it]

[What I will learn next on my own]
