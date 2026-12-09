import { env, exports } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query } from "../src/db";
import type { Identity } from "../src/identity";
import { mcpHandler } from "../src/index";
import { ensureAuthTables } from "./setup";

const MCP_URL = "https://learn-mcp-step-05.agent-run.workers.dev/mcp";
const DEMO_ORG = "org-demo-stockroom";
const testOrg = `org-test-${crypto.randomUUID().slice(0, 8)}`;

type TextContent = { type: string; text?: string };
type ToolResult = {
  content?: TextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: ToolResult & {
    tools?: ToolDefinition[];
  };
  error?: { code: number; message: string };
};
type ToolDefinition = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, boolean | string | undefined>;
};

function identity(overrides: Partial<Identity> = {}): Identity {
  return {
    orgId: testOrg,
    userId: `user-${crypto.randomUUID().slice(0, 8)}`,
    role: "member",
    ...overrides,
  };
}

function authInfo(who: Identity): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["openid", "mcp:sales"],
    extra: { identity: who },
  };
}

async function readJsonRpc(response: Response): Promise<JsonRpcResponse> {
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  const contentType = response.headers.get("content-type") ?? "";
  const body = await response.text();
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

async function rpc(who: Identity, method: string, params?: unknown): Promise<JsonRpcResponse> {
  const response = await mcpHandler.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        host: "learn-mcp-step-05.agent-run.workers.dev",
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
  return readJsonRpc(response);
}

async function callTool(who: Identity, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const message = await rpc(who, "tools/call", { name, arguments: args });
  if (message.error) throw new Error(`${name}: ${message.error.message}`);
  return message.result ?? {};
}

function textOf(result: ToolResult): string {
  return result.content?.map((item) => item.text ?? "").join("\n") ?? "";
}

const copyStatements = [
  `insert into staging.flat_sales (
     org_id, order_id, line_no, order_date, customer_name, customer_email,
     customer_city, product_name, category_name, unit_price, quantity, line_total
   )
   select $1, order_id, line_no, order_date, customer_name, customer_email,
          customer_city, product_name, category_name, unit_price, quantity, line_total
   from staging.flat_sales where org_id = $2`,
  `insert into customers (org_id, customer_id, name, email, city)
   select $1, customer_id, name, email, city from customers where org_id = $2`,
  `insert into categories (org_id, category_id, name)
   select $1, category_id, name from categories where org_id = $2`,
  `insert into products (org_id, product_id, name, category_id, list_price)
   select $1, product_id, name, category_id, list_price from products where org_id = $2`,
  `insert into orders (org_id, order_id, order_date, customer_id)
   select $1, order_id, order_date, customer_id from orders where org_id = $2`,
  `insert into order_items (org_id, order_id, product_id, unit_price, quantity)
   select $1, order_id, product_id, unit_price, quantity from order_items where org_id = $2`,
];

async function seedTestOrg(): Promise<void> {
  for (const sql of copyStatements) {
    await query(sql, [testOrg, DEMO_ORG]);
  }
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
  )
    .bind(testOrg, testOrg, testOrg, new Date().toISOString())
    .run();
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
  )
    .bind(testOrg, "Test Admin", `admin-${testOrg}@example.com`, now, now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(`member-${testOrg}`, testOrg, testOrg, "admin", new Date().toISOString())
    .run();
}

async function removeTestOrg(): Promise<void> {
  for (const table of [
    "order_items",
    "orders",
    "products",
    "categories",
    "customers",
  ]) {
    await query(`delete from ${table} where org_id = $1`, [testOrg]);
  }
  await query("delete from staging.flat_sales where org_id = $1", [testOrg]);
}

describe("sales tools over a real Postgres database", () => {
  const member = identity({ role: "member" });
  const admin = identity({ role: "admin" });
  const otherCompany = identity({ orgId: `org-other-${crypto.randomUUID().slice(0, 8)}` });

  beforeAll(async () => {
    await ensureAuthTables(env.AUTH_DB);
    await seedTestOrg();
  });

  afterAll(async () => {
    await removeTestOrg();
  });

  it("refuses /mcp requests without a token and points clients at discovery", async () => {
    const response = await exports.default.fetch(
      new Request(MCP_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          host: "learn-mcp-step-05.agent-run.workers.dev",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "tools/list" }),
      }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("advertises four read-only tools and never accepts SQL from the model", async () => {
    const message = await rpc(member, "tools/list");
    const tools = message.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
    ]);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(JSON.stringify(tool.inputSchema)).not.toContain('"sql"');
    }
  });

  it("describes the normalized tables and the flat spreadsheet with keys", async () => {
    const result = await callTool(member, "describe_schema");
    const tables = result.structuredContent?.tables as Array<{
      table: string;
      columns: Array<{ name: string; primaryKey: boolean; references: string }>;
    }>;
    expect(tables.map((table) => table.table).sort()).toEqual([
      "categories",
      "customers",
      "flat_sales",
      "order_items",
      "orders",
      "products",
    ]);
    const customers = tables.find((table) => table.table === "customers");
    expect(customers?.columns.some((column) => column.name === "org_id" && column.primaryKey)).toBe(true);
    const orderItems = tables.find((table) => table.table === "order_items");
    expect(orderItems?.columns.some((column) => column.references.includes("products"))).toBe(true);
  });

  it("answers a fixed business question with real rows from the caller's company", async () => {
    const result = await callTool(member, "answer_business_question", {
      question: "monthly_revenue",
      year: 2025,
    });
    expect(result.isError).toBeUndefined();
    const rows = result.structuredContent?.rows as Array<{ month: string; amount: number }>;
    expect(rows).toHaveLength(12);
    expect(rows[0].month).toBe("2025-01");
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBeGreaterThan(3000);
    expect(textOf(result)).toContain("unit_price");
  });

  it("returns no sales rows for another company", async () => {
    const result = await callTool(otherCompany, "answer_business_question", {
      question: "top_products",
      year: 2025,
    });
    expect(result.structuredContent?.rowCount).toBe(0);
  });

  it("shows the flat design's conflicting city and the normalized single city", async () => {
    const result = await callTool(member, "compare_designs", {
      question: "customer_cities",
      year: 2025,
    });
    expect(result.isError).toBeUndefined();
    const structured = result.structuredContent as {
      anomalies: { customersWithManyCities: number; productsWithManyPrices: number; multiValueCells: number };
      differences: string[];
      flatRows: Array<Record<string, unknown>>;
    };
    expect(structured.anomalies.customersWithManyCities).toBeGreaterThanOrEqual(1);
    expect(structured.anomalies.productsWithManyPrices).toBeGreaterThanOrEqual(1);
    expect(structured.anomalies.multiValueCells).toBeGreaterThanOrEqual(1);
    expect(structured.differences.join(" ")).toContain("more than one city");
    expect(structured.flatRows.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps revenue totals equal between the two designs", async () => {
    const result = await callTool(member, "compare_designs", {
      question: "monthly_revenue",
      year: 2025,
    });
    expect(textOf(result)).toContain("totals match");
  });

  it("does not leak comparison results to another company", async () => {
    const result = await callTool(otherCompany, "compare_designs", {
      question: "monthly_revenue",
      year: 2025,
    });
    const structured = result.structuredContent as { flatRows: unknown[]; normalizedRows: unknown[] };
    expect(structured.flatRows).toHaveLength(0);
    expect(structured.normalizedRows).toHaveLength(0);
  });

  it("gives a recoverable error for an unknown question", async () => {
    const message = await rpc(member, "tools/call", {
      name: "answer_business_question",
      arguments: { question: "drop_tables" },
    });
    expect(message.result?.isError ?? message.error).toBeTruthy();
  });

  it("lets an admin list company members but refuses members with a 403-style error", async () => {
    const denied = await callTool(member, "list_company_members", {});
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain("403");

    const allowed = await callTool(admin, "list_company_members", {});
    expect(allowed.isError).toBeUndefined();
    const members = allowed.structuredContent?.members as Array<{ email: string }>;
    expect(members.some((item) => item.email === `${testOrg}@example.com`)).toBe(false);
    expect((allowed.structuredContent?.count as number) ?? 0).toBeGreaterThanOrEqual(1);
  });
});
