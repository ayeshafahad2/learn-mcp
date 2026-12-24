import { env } from "cloudflare:workers";
import type { Client } from "pg";
import type { TenantContext } from "./tenant";
import { resolveTenant } from "./tenant";
import { query, withTenant } from "./db";
import {
  IMPORT_DLQ_NAME,
  OrderImportMessageSchema,
  importOrderId,
  parseOrderImportRow,
  type OrderImportMessage,
  type ParsedOrderImportRow,
} from "./order-imports";

// Both roles in a company may import orders (the same rule as create_order).
// The check still runs at run time from the database, so a removed user loses
// the right even after the import has started.
export function canImportOrders(role: TenantContext["role"]): boolean {
  return role === "member" || role === "admin";
}

function databaseConnectionString(): string {
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (!connectionString) {
    throw new Error("HYPERDRIVE is not configured for this Worker.");
  }
  return connectionString;
}

// A tenant context used only for scoped bookkeeping reads and updates when the
// user's current membership is not (or no longer) available. RLS still limits
// the rows to orgId, and the statements also filter by import_id.
function bookkeepingContext(orgId: string, userId: string): TenantContext {
  return { orgId, userId, role: "member", tier: "shared" };
}

function failureReason(reason: string): string {
  const clean = reason.replace(/[\r\n\t]+/g, " ").trim();
  return clean.length > 300 ? `${clean.slice(0, 300)}...` : clean;
}

async function recordFailure(
  client: Client,
  orgId: string,
  importId: string,
  rowNumber: number,
  reason: string,
): Promise<void> {
  await query(
    client,
    `insert into import_failures (org_id, import_id, row_number, reason)
     values ($1, $2, $3, $4)
     on conflict (org_id, import_id, row_number) do nothing`,
    [orgId, importId, rowNumber, failureReason(reason)],
  );
}

// Recompute progress from the tables themselves, so a redelivered batch or a
// retried row never double-counts.
async function refreshImportCounts(
  client: Client,
  orgId: string,
  importId: string,
): Promise<void> {
  const importRows = await query<{ total_rows: number; status: string }>(
    client,
    `select total_rows, status from imports where org_id = $1 and import_id = $2`,
    [orgId, importId],
  );
  if (importRows.length === 0) return;

  const countRows = await query<{ done: string; failed: string }>(
    client,
    `select
       (select count(*) from orders where org_id = $1 and import_id = $2)::text as done,
       (select count(*) from import_failures where org_id = $1 and import_id = $2)::text as failed`,
    [orgId, importId],
  );
  const done = Number(countRows[0]?.done ?? 0);
  const failed = Number(countRows[0]?.failed ?? 0);
  const finished = done + failed >= importRows[0].total_rows;
  const status =
    importRows[0].status === "refused" ? "refused" : finished ? "completed" : "processing";

  await query(
    client,
    `update imports
     set rows_done = $3, rows_failed = $4, status = $5, updated_at = now()
     where org_id = $1 and import_id = $2`,
    [orgId, importId, done, failed, status],
  );
}

async function refuseImport(
  orgId: string,
  userId: string,
  importId: string,
  reason: string,
): Promise<void> {
  await withTenant(
    bookkeepingContext(orgId, userId),
    databaseConnectionString(),
    async (client) => {
      await query(
        client,
        `update imports
         set status = 'refused', refusal_reason = $3, updated_at = now()
         where org_id = $1 and import_id = $2 and status <> 'refused'`,
        [orgId, importId, failureReason(reason)],
      );
    },
  );
}

// Consumer for the main queue. Reads the tenant envelope, checks that the
// import belongs to that company and user, re-checks the user's current
// membership and role, and writes valid rows through the tenant-scoped
// transaction. Validation failures are recorded per row; unexpected database
// errors throw so the message is retried (and eventually dead-lettered).
export async function processOrderImportBatch(message: OrderImportMessage): Promise<void> {
  const connectionString = databaseConnectionString();
  const { orgId, userId } = message;
  const importId = message.requestId;

  // 1. The import must belong to this company and have been started by this user.
  const importRows = await withTenant(
    bookkeepingContext(orgId, userId),
    connectionString,
    (client) =>
      query<{ user_id: string; status: string; total_rows: number }>(
        client,
        `select user_id, status, total_rows from imports
         where org_id = $1 and import_id = $2`,
        [orgId, importId],
      ),
  );
  if (importRows.length === 0) {
    console.error(`Import ${importId}: not found for org ${orgId}; ignoring message.`);
    return;
  }
  const importRecord = importRows[0];
  if (importRecord.user_id !== userId) {
    console.error(
      `Import ${importId}: belongs to user ${importRecord.user_id}, not ${userId}; ignoring message.`,
    );
    return;
  }
  if (importRecord.status === "refused") return;

  // 2. Re-check membership and role right before the consequential write.
  // Background work can run long after the request that started it.
  const tenant = await resolveTenant(orgId, userId);
  if (!tenant || !canImportOrders(tenant.role)) {
    await refuseImport(
      orgId,
      userId,
      importId,
      "Import refused: the user who started it is no longer a member of this company, or no longer has a role that may import orders.",
    );
    return;
  }

  // 3. Process the batch in one RLS-scoped transaction.
  await withTenant(tenant, connectionString, async (client) => {
    // Another batch may have refused the import while this message waited.
    const current = await query<{ status: string }>(
      client,
      `select status from imports where org_id = $1 and import_id = $2`,
      [orgId, importId],
    );
    if (current.length === 0 || current[0].status === "refused") return;

    // Validate rows first; a bad row is recorded and the rest still import.
    const parsed: Array<{ rowNumber: number; value: ParsedOrderImportRow }> = [];
    for (const row of message.rows) {
      const result = parseOrderImportRow(row.raw);
      if (!result.ok) {
        await recordFailure(client, orgId, importId, row.rowNumber, result.reason);
        continue;
      }
      parsed.push({ rowNumber: row.rowNumber, value: result.value });
    }

    // Look up referenced customers and products in this company only.
    const customerIds = [...new Set(parsed.map((row) => row.value.customerId))];
    const productIds = [...new Set(parsed.map((row) => row.value.productId))];
    const customers =
      customerIds.length === 0
        ? []
        : await query<{ customer_id: string }>(
            client,
            `select customer_id from customers where org_id = $1 and customer_id = any($2::text[])`,
            [orgId, customerIds],
          );
    const customerSet = new Set(customers.map((row) => row.customer_id));
    const products =
      productIds.length === 0
        ? []
        : await query<{ product_id: string; list_price: string }>(
            client,
            `select product_id, list_price::text as list_price from products
             where org_id = $1 and product_id = any($2::text[])`,
            [orgId, productIds],
          );
    const productPrice = new Map(
      products.map((row) => [row.product_id, Number(row.list_price)]),
    );

    for (const { rowNumber, value } of parsed) {
      if (!customerSet.has(value.customerId)) {
        await recordFailure(
          client,
          orgId,
          importId,
          rowNumber,
          `Customer "${value.customerId}" was not found in your company.`,
        );
        continue;
      }
      const unitPrice = productPrice.get(value.productId);
      if (unitPrice === undefined) {
        await recordFailure(
          client,
          orgId,
          importId,
          rowNumber,
          `Product "${value.productId}" was not found in your company.`,
        );
        continue;
      }

      const orderId = importOrderId(importId, rowNumber);
      // The unique (org_id, import_id, import_row_number) index and the order
      // primary key make a retried delivery a safe no-op.
      const inserted = await query<{ order_id: string }>(
        client,
        `insert into orders (org_id, order_id, order_date, customer_id, import_id, import_row_number)
         values ($1, $2, $3::date, $4, $5, $6)
         on conflict do nothing
         returning order_id`,
        [orgId, orderId, value.orderDate, value.customerId, importId, rowNumber],
      );
      if (inserted.length === 0) continue; // Already saved by an earlier delivery.

      await query(
        client,
        `insert into order_items (org_id, order_id, product_id, unit_price, quantity)
         values ($1, $2, $3, $4, $5)
         on conflict (org_id, order_id, product_id) do nothing`,
        [orgId, orderId, value.productId, unitPrice, value.quantity],
      );
    }

    await refreshImportCounts(client, orgId, importId);
    console.log(
      `Import ${importId}: processed batch ${message.batchIndex} (${message.rows.length} row(s)) for org ${orgId}.`,
    );
  });
}

// Consumer for the dead-letter queue. Messages arrive here after retries are
// exhausted. Mark their rows failed with a clear reason so the import still
// finishes instead of staying "processing" forever.
export async function processDeadLetterMessage(message: OrderImportMessage): Promise<void> {
  const connectionString = databaseConnectionString();
  const { orgId, userId } = message;
  const importId = message.requestId;

  await withTenant(
    bookkeepingContext(orgId, userId),
    connectionString,
    async (client) => {
      const importRows = await query<{ user_id: string; status: string }>(
        client,
        `select user_id, status from imports where org_id = $1 and import_id = $2`,
        [orgId, importId],
      );
      if (importRows.length === 0) {
        console.error(`Dead-letter message for missing import ${importId} in org ${orgId}; ignoring.`);
        return;
      }
      if (importRows[0].user_id !== userId) {
        console.error(
          `Dead-letter message for import ${importId}: user ${userId} does not own it; ignoring.`,
        );
        return;
      }
      if (importRows[0].status === "refused") return;

      for (const row of message.rows) {
        // Never overwrite a row that was actually saved on an earlier attempt.
        const existing = await query<{ order_id: string }>(
          client,
          `select order_id from orders
           where org_id = $1 and import_id = $2 and import_row_number = $3`,
          [orgId, importId, row.rowNumber],
        );
        if (existing.length > 0) continue;
        await recordFailure(
          client,
          orgId,
          importId,
          row.rowNumber,
          `Batch ${message.batchIndex} failed after all retries and was moved to the dead-letter queue, so this row was not imported. Check the row and import it again.`,
        );
      }

      await refreshImportCounts(client, orgId, importId);
    },
  );
}

// Same Worker, one queue handler: Cloudflare routes both the main queue and
// its dead-letter queue here, and the queue name tells them apart.
// Retry policy: unexpected errors (database down, network) retry the message;
// bad row data, missing membership and malformed message bodies are acked
// (with a recorded reason where possible) because retrying cannot fix them.
export default {
  async queue(
    batch: MessageBatch<unknown>,
    _env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const isDeadLetter = batch.queue === IMPORT_DLQ_NAME;

    for (const message of batch.messages) {
      let rawBody: unknown;
      try {
        rawBody = typeof message.body === "string" ? JSON.parse(message.body) : message.body;
      } catch (error) {
        // A body that is not even JSON can never succeed on retry, so ack it.
        console.error(
          `Queue ${batch.queue}: message ${message.id} is not valid JSON; dropping it:`,
          error instanceof Error ? error.message : String(error),
        );
        message.ack();
        continue;
      }
      try {
        const parsed = OrderImportMessageSchema.safeParse(rawBody);
        if (!parsed.success) {
          console.error(
            `Queue ${batch.queue}: message ${message.id} has an invalid shape: ${parsed.error.message}`,
          );
          message.ack();
          continue;
        }

        if (isDeadLetter) {
          await processDeadLetterMessage(parsed.data);
        } else {
          await processOrderImportBatch(parsed.data);
        }
        message.ack();
      } catch (error) {
        console.error(
          `Queue ${batch.queue}: message ${message.id} failed and will be retried:`,
          error instanceof Error ? error.message : String(error),
        );
        message.retry();
      }
    }
  },
};
