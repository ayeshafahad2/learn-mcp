import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query, withTenant } from "../src/db";
import type { TenantContext } from "../src/tenant";
import { mcpHandler } from "../src/index";
import {
  IMPORT_BATCH_SIZE,
  IMPORT_CSV_HEADER,
  importOrderId,
  type OrderImportMessage,
} from "../src/order-imports";
import { processDeadLetterMessage, processOrderImportBatch } from "../src/queues";
import { ensureAuthTables } from "./setup";

const MCP_URL = "https://learn-mcp-step-12.agent-run.workers.dev/mcp";
const testConnectionString = env.HYPERDRIVE?.connectionString ?? "";

const testOrg = `org-queue-${crypto.randomUUID().slice(0, 8)}`;
const otherOrg = `org-queue-other-${crypto.randomUUID().slice(0, 8)}`;
const userId = `queue-user-${testOrg}`;
const otherUserId = `queue-user-${otherOrg}`;

type ToolResult = {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: ToolResult & { tools?: Array<{ name: string }> };
  error?: { code: number; message: string };
};

function tenant(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    orgId: testOrg,
    userId,
    role: "member",
    tier: "shared",
    ...overrides,
  };
}

function authInfo(who: TenantContext): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["openid", "mcp:sales"],
    extra: { identity: who },
  };
}

async function rpc(who: TenantContext, method: string, params?: unknown): Promise<JsonRpcResponse> {
  const response = await mcpHandler.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        host: "learn-mcp-step-12.agent-run.workers.dev",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method,
        ...(params === undefined ? {} : { params }),
      }),
    }),
    { authInfo: authInfo(who) },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  const body = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const events = body
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(events[events.length - 1]) as JsonRpcResponse;
  }
  return JSON.parse(body) as JsonRpcResponse;
}

async function callTool(
  who: TenantContext,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const message = await rpc(who, "tools/call", { name, arguments: args });
  if (message.error) throw new Error(`${name}: ${message.error.message}`);
  return message.result ?? {};
}

function messageFor(
  importId: string,
  rows: Array<{ rowNumber: number; raw: string }>,
  overrides: Partial<OrderImportMessage> = {},
): OrderImportMessage {
  return {
    orgId: testOrg,
    userId,
    requestId: importId,
    batchIndex: 0,
    rows,
    ...overrides,
  };
}

async function seedImport(importId: string, totalRows: number, ownerId = userId): Promise<void> {
  await withTenant(tenant(), testConnectionString, (client) =>
    query(
      client,
      `insert into imports (org_id, import_id, user_id, status, total_rows)
       values ($1, $2, $3, 'queued', $4)`,
      [testOrg, importId, ownerId, totalRows],
    ),
  );
}

async function seedCompanies(): Promise<void> {
  const now = new Date().toISOString();
  await withTenant(tenant(), testConnectionString, async (client) => {
    for (const [orgId, customerId, productId] of [
      [testOrg, "cust-1", "prod-1"],
      [otherOrg, "cust-other", "prod-other"],
    ] as const) {
      await query(
        client,
        "insert into tenants (org_id, name, tier) values ($1, $2, 'shared') on conflict (org_id) do nothing",
        [orgId, orgId],
      );
      await query(
        client,
        `insert into categories (org_id, category_id, name) values ($1, 'cat-1', 'General')
         on conflict (org_id, category_id) do nothing`,
        [orgId],
      );
      await query(
        client,
        `insert into customers (org_id, customer_id, name, email, city)
         values ($1, $2, $2 || ' Customer', $2 || '@example.com', 'Karachi')
         on conflict (org_id, customer_id) do nothing`,
        [orgId, customerId],
      );
      await query(
        client,
        `insert into products (org_id, product_id, name, category_id, list_price)
         values ($1, $2, $2 || ' Product', 'cat-1', 25.50)
         on conflict (org_id, product_id) do nothing`,
        [orgId, productId],
      );
    }
  });

  for (const [orgId, id, email] of [
    [testOrg, userId, `${userId}@example.com`],
    [otherOrg, otherUserId, `${otherUserId}@example.com`],
  ] as const) {
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
    )
      .bind(orgId, orgId, orgId, now)
      .run();
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
    )
      .bind(id, "Queue Test User", email, now, now)
      .run();
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)",
    )
      .bind(`member-${id}`, orgId, id, now)
      .run();
  }
  // A second member of testOrg, to prove one user cannot read another user's import.
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)",
  )
    .bind(`member-${otherUserId}-in-${testOrg}`, testOrg, otherUserId, now)
    .run();
}

async function cleanup(): Promise<void> {
  await env.AUTH_DB.prepare("DELETE FROM member WHERE userId IN (?, ?)")
    .bind(userId, otherUserId)
    .run();
  await env.AUTH_DB.prepare("DELETE FROM user WHERE id IN (?, ?)")
    .bind(userId, otherUserId)
    .run();
  await env.AUTH_DB.prepare("DELETE FROM organization WHERE id IN (?, ?)")
    .bind(testOrg, otherOrg)
    .run();
  await withTenant(tenant(), testConnectionString, async (client) => {
    for (const table of [
      "import_failures",
      "imports",
      "order_items",
      "orders",
      "products",
      "categories",
      "customers",
      "company_settings",
      "tenants",
    ]) {
      await query(client, `delete from ${table} where org_id = any($1::text[])`, [
        [testOrg, otherOrg],
      ]);
    }
  });
}

describe("step 12 order-import queue consumer", () => {
  beforeAll(async () => {
    await ensureAuthTables(env.AUTH_DB);
    await seedCompanies();
  });

  afterAll(async () => {
    await cleanup();
  });

  it("advertises bulk_import_orders and get_import_status with schemas", async () => {
    const message = await rpc(tenant(), "tools/list");
    const tools = message.result?.tools ?? [];
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("bulk_import_orders");
    expect(names).toContain("get_import_status");
    expect(names).not.toContain("enqueue_sales_import");
  });

  it("validates the CSV before recording or queuing anything", async () => {
    const result = await callTool(tenant(), "bulk_import_orders", {
      csv: "order_date,customer_id,product_id\n2025-01-01,cust-1,prod-1",
    });
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain("Invalid CSV header");

    const empty = await callTool(tenant(), "bulk_import_orders", {
      csv: `${IMPORT_CSV_HEADER}\n`,
    });
    expect(empty.isError).toBe(true);
    expect(empty.content?.[0]?.text).toContain("no data rows");
  });

  it(
    "accepts valid CSV, records the import, and queues batches of 50",
    async () => {
      const csv = [
        IMPORT_CSV_HEADER,
        ...Array.from({ length: IMPORT_BATCH_SIZE + 1 }, () => "2025-01-05,cust-1,prod-1,2"),
      ].join("\n");
      const result = await callTool(tenant(), "bulk_import_orders", { csv });
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({
        totalRows: IMPORT_BATCH_SIZE + 1,
        batchesQueued: 2,
      });
      const importId = result.structuredContent?.importId as string;
      const stored = await withTenant(tenant(), testConnectionString, (client) =>
        query<{ status: string; total_rows: number; user_id: string }>(
          client,
          "select status, total_rows, user_id from imports where org_id = $1 and import_id = $2",
          [testOrg, importId],
        ),
      );
      expect(stored).toEqual([{ status: "queued", total_rows: IMPORT_BATCH_SIZE + 1, user_id: userId }]);
    },
    180_000,
  );

  it(
    "imports valid rows, records bad rows, and stays idempotent when a batch is delivered twice",
    async () => {
    const importId = crypto.randomUUID();
    await seedImport(importId, 3);
    const batch = messageFor(importId, [
      { rowNumber: 1, raw: "2025-03-01,cust-1,prod-1,2" },
      { rowNumber: 2, raw: "2025-02-30,cust-1,prod-1,1" },
      { rowNumber: 3, raw: "2025-03-02,cust-1,missing-product,1" },
    ]);

    await processOrderImportBatch(batch);

    let status = await callTool(tenant(), "get_import_status", { importId });
    expect(status.isError).toBeUndefined();
    expect(status.structuredContent).toMatchObject({
      status: "completed",
      finished: true,
      totalRows: 3,
      rowsDone: 1,
      rowsFailed: 2,
    });
    const failedRows = status.structuredContent?.failedRows as Array<{
      rowNumber: number;
      reason: string;
    }>;
    expect(failedRows.map((row) => row.rowNumber)).toEqual([2, 3]);
    expect(failedRows[0].reason).toContain("order_date");
    expect(failedRows[1].reason).toContain("not found");

    // Check the order and its copied list price.
    const stored = await withTenant(tenant(), testConnectionString, (client) =>
      query<{ order_id: string; customer_id: string; unit_price: string; quantity: number }>(
        client,
        `select o.order_id, o.customer_id, oi.unit_price::text as unit_price, oi.quantity
         from orders o
         join order_items oi on oi.org_id = o.org_id and oi.order_id = o.order_id
         where o.org_id = $1 and o.import_id = $2`,
        [testOrg, importId],
      ),
    );
    expect(stored).toEqual([
      {
        order_id: importOrderId(importId, 1),
        customer_id: "cust-1",
        unit_price: "25.50",
        quantity: 2,
      },
    ]);

    // Deliver the same batch again: no duplicate order, no duplicate failures.
    await processOrderImportBatch(batch);
    const counts = await withTenant(tenant(), testConnectionString, (client) =>
      query<{ done: string; failed: string }>(
        client,
        `select
           (select count(*) from orders where org_id = $1 and import_id = $2)::text as done,
           (select count(*) from import_failures where org_id = $1 and import_id = $2)::text as failed`,
        [testOrg, importId],
      ),
    );
    expect(counts).toEqual([{ done: "1", failed: "2" }]);
    status = await callTool(tenant(), "get_import_status", { importId });
    expect(status.structuredContent).toMatchObject({ rowsDone: 1, rowsFailed: 2 });
  }, 180_000);

  it("refuses remaining batches when the user is removed mid-import", async () => {
    const importId = crypto.randomUUID();
    await seedImport(importId, 2);

    await processOrderImportBatch(
      messageFor(importId, [{ rowNumber: 1, raw: "2025-04-01,cust-1,prod-1,1" }]),
    );

    // Remove the user's membership from the auth database after batch 1.
    const removed = await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?",
    )
      .bind(testOrg, userId)
      .run();
    expect(removed.meta.changes).toBeGreaterThan(0);

    await processOrderImportBatch(
      messageFor(importId, [{ rowNumber: 2, raw: "2025-04-02,cust-1,prod-1,1" }], {
        batchIndex: 1,
      }),
    );

    // The removed user can no longer call tools, so check the stored import directly.
    const storedImport = await withTenant(tenant(), testConnectionString, (client) =>
      query<{ status: string; rows_done: number; refusal_reason: string | null }>(
        client,
        `select status, rows_done, refusal_reason from imports
         where org_id = $1 and import_id = $2`,
        [testOrg, importId],
      ),
    );
    expect(storedImport[0]).toMatchObject({ status: "refused", rows_done: 1 });
    expect(String(storedImport[0]?.refusal_reason)).toContain("no longer a member");

    const orderRows = await withTenant(tenant(), testConnectionString, (client) =>
      query<{ n: string }>(
        client,
        "select count(*)::text as n from orders where org_id = $1 and import_id = $2",
        [testOrg, importId],
      ),
    );
    expect(orderRows[0]?.n).toBe("1");

    // Restore membership for the remaining tests.
    const now = new Date().toISOString();
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)",
    )
      .bind(`member-${userId}`, testOrg, userId, now)
      .run();
  }, 180_000);

  it("does not let another company or another user read or write an import", async () => {
    const importId = crypto.randomUUID();
    await seedImport(importId, 1);

    const otherCompany = await callTool(
      tenant({ orgId: otherOrg, userId: otherUserId }),
      "get_import_status",
      { importId },
    );
    expect(otherCompany.structuredContent).toMatchObject({ status: "not_found" });

    const wrongUser = await callTool(tenant({ userId: otherUserId }), "get_import_status", {
      importId,
    });
    expect(wrongUser.structuredContent).toMatchObject({ status: "not_found" });

    // A message claiming another company must not write into that company's data.
    await processOrderImportBatch(
      messageFor(
        importId,
        [{ rowNumber: 1, raw: "2025-05-01,cust-other,prod-other,1" }],
        { orgId: otherOrg, userId: otherUserId },
      ),
    );
    const orders = await withTenant(tenant(), testConnectionString, (client) =>
      query<{ n: string }>(
        client,
        "select count(*)::text as n from orders where org_id = $1 and import_id = $2",
        [otherOrg, importId],
      ),
    );
    expect(orders[0]?.n).toBe("0");
  }, 180_000);

  it("marks dead-lettered batch rows failed so the import still finishes", async () => {
    const importId = crypto.randomUUID();
    await seedImport(importId, 2);
    const message = messageFor(importId, [
      { rowNumber: 1, raw: "2025-06-01,cust-1,prod-1,1" },
      { rowNumber: 2, raw: "2025-06-02,cust-1,prod-1,1" },
    ]);

    await processDeadLetterMessage(message);
    await processDeadLetterMessage(message); // duplicate DLQ delivery

    const status = await callTool(tenant(), "get_import_status", { importId });
    expect(status.structuredContent).toMatchObject({
      status: "completed",
      finished: true,
      rowsDone: 0,
      rowsFailed: 2,
    });
    const failedRows = status.structuredContent?.failedRows as Array<{ reason: string }>;
    expect(failedRows.every((row) => row.reason.includes("dead-letter queue"))).toBe(true);
  }, 180_000);
});
