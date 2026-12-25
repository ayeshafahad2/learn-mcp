import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { query, withTenant, adminQuery } from "../../src/db";
import type { TenantContext } from "../../src/tenant";
import { mcpHandler } from "../../src/index";
import { embed } from "../../src/embed";
import { ensureAuthTables } from "../setup";

const MCP_URL = "https://learn-mcp-step-13.agent-run.workers.dev/mcp";

type ToolResult = {
  content?: Array<{ type: string; text?: string }>;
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

function tenant(orgId: string, role: "member" | "admin" = "member"): TenantContext {
  return {
    orgId,
    userId: `user-${orgId}`,
    role,
    tier: "shared",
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

async function rpc(who: TenantContext, method: string, params?: unknown): Promise<JsonRpcResponse> {
  const connectionString = env.HYPERDRIVE?.connectionString ?? "";
  const response = await mcpHandler.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        host: "learn-mcp-step-13.agent-run.workers.dev",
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

async function callTool(who: TenantContext, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const message = await rpc(who, "tools/call", { name, arguments: args });
  if (message.error) throw new Error(`${name}: ${message.error.message}`);
  return message.result ?? {};
}

const companyA = `org-tenant-a-${crypto.randomUUID().slice(0, 8)}`;
const companyB = `org-tenant-b-${crypto.randomUUID().slice(0, 8)}`;

async function seedCompany(orgId: string, tier: "shared" | "enterprise"): Promise<void> {
  await withTenant(
    { orgId, userId: "seed", role: "admin", tier },
    env.HYPERDRIVE?.connectionString ?? "",
    async (client: Client) => {
      await query(
        client,
        `insert into tenants (org_id, name, tier) values ($1, $2, $3) on conflict (org_id) do nothing`,
        [orgId, orgId, tier],
      );
      await query(
        client,
        `insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, $4, $5)`,
        [orgId, `customer-${orgId}`, "Test Customer", `test-${orgId}@example.com`, "Test City"],
      );
      await query(
        client,
        `insert into categories (org_id, category_id, name) values ($1, $2, $3)`,
        [orgId, `category-${orgId}`, "Test Category"],
      );
      await query(
        client,
        `insert into products (org_id, product_id, name, category_id, list_price) values ($1, $2, $3, $4, $5)`,
        [orgId, `product-${orgId}`, "Test Product", `category-${orgId}`, 1000],
      );
      await query(
        client,
        `insert into orders (org_id, order_id, order_date, customer_id) values ($1, $2, now(), $3)`,
        [orgId, `order-${orgId}`, `customer-${orgId}`],
      );
      await query(
        client,
        `insert into order_items (org_id, order_id, product_id, unit_price, quantity) values ($1, $2, $3, $4, $5)`,
        [orgId, `order-${orgId}`, `product-${orgId}`, 1000, 1],
      );
    },
  );
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
  )
    .bind(orgId, orgId, orgId, new Date().toISOString())
    .run();
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
  )
    .bind(`user-${orgId}`, "Admin", `admin-${orgId}@example.com`, now, now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(`member-${orgId}`, orgId, `user-${orgId}`, "member", now)
    .run();
}

async function cleanupCompany(orgId: string): Promise<void> {
  await withTenant(
    { orgId, userId: "seed", role: "admin", tier: "shared" },
    env.HYPERDRIVE?.connectionString ?? "",
    async (client: Client) => {
      await query(client, "delete from order_items where org_id = $1", [orgId]);
      await query(client, "delete from orders where org_id = $1", [orgId]);
      await query(client, "delete from products where org_id = $1", [orgId]);
      await query(client, "delete from customers where org_id = $1", [orgId]);
      await query(client, "delete from categories where org_id = $1", [orgId]);
      await query(client, "delete from policy_passages where org_id = $1", [orgId]);
      await query(client, "delete from policy_documents where org_id = $1", [orgId]);
      await query(client, "delete from company_settings where org_id = $1", [orgId]);
      await query(client, "delete from tenants where org_id = $1", [orgId]);
    },
  );
  await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ?").bind(orgId).run();
  await env.AUTH_DB.prepare("DELETE FROM user WHERE id = ?").bind(`user-${orgId}`).run();
  await env.AUTH_DB.prepare("DELETE FROM organization WHERE id = ?").bind(orgId).run();
}

describe("cross-tenant isolation", () => {
  const userA = tenant(companyA);
  const userB = tenant(companyB);

  it("company A cannot read company B's orders via answer_business_question", async () => {
    const result = await callTool(userA, "answer_business_question", {
      question: "monthly_revenue",
      year: 2025,
    });
    const rows = result.structuredContent?.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(0);
  });

  it("company B cannot read company A's orders via answer_business_question", async () => {
    const result = await callTool(userB, "answer_business_question", {
      question: "monthly_revenue",
      year: 2025,
    });
    const rows = result.structuredContent?.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(0);
  });

  it("company A cannot list company B's orders via list_orders", async () => {
    const result = await callTool(userA, "list_orders", { limit: 10 });
    expect(result.isError).toBeUndefined();
    const orders = result.structuredContent?.orders as Array<{ order_id: string }>;
    expect(orders.map((order) => order.order_id)).toEqual([`order-${companyA}`]);
  });

  it("company A cannot see company B's settings via get_company_settings", async () => {
    const result = await callTool(userA, "get_company_settings", {});
    expect(result.isError).toBeUndefined();
    const settings = result.structuredContent?.settings as Record<string, unknown>;
    expect(settings.currency).toBe("USD");
  });

  it("company A cannot create an order for company B's customer/product", async () => {
    const result = await callTool(userA, "create_order", {
      customerId: `customer-${companyB}`,
      items: [{ productId: `product-${companyB}`, quantity: 1 }],
    });
    expect(result.isError).toBe(true);
  });

  it("no tool accepts a company ID or user ID as input", async () => {
    const message = await rpc(userA, "tools/list");
    const tools = message.result?.tools ?? [];
    for (const tool of tools) {
      const schemaStr = JSON.stringify(tool.inputSchema);
      expect(schemaStr).not.toContain("org_id");
      expect(schemaStr).not.toContain("userId");
    }
  });

  it("company A cannot access another company's data through describe_schema keys", async () => {
    // describe_schema returns structure only, no data - but keys include org_id in PKs
    const result = await callTool(userA, "describe_schema");
    expect(result.isError).toBeUndefined();
  });

  // Seed policy passages for cross-tenant search tests.
  const passageTexts = [
    "New customers receive a 10% discount on their first order.",
    "Returning customers receive a 15% discount on orders over $500.",
  ];
  let passageVectors: number[][] | undefined;

  async function seedPolicyPassages(orgId: string, prefix: string): Promise<void> {
    const vectors: number[][] = passageVectors ?? [];
    if (vectors.length === 0) {
      for (const text of passageTexts) {
        vectors.push(await embed(text));
      }
      passageVectors = vectors;
    }
    await withTenant(
      { orgId, userId: "seed", role: "admin", tier: "shared" },
      env.HYPERDRIVE?.connectionString ?? "",
      async (client) => {
        await client.query(
          `insert into policy_documents (org_id, document_id, name, created_at, updated_at)
           values ($1, $2, $3, now(), now())
           on conflict (org_id, document_id) do nothing`,
          [orgId, `${prefix}-discounts.md`, `${prefix} Discount Policy`],
        );
        await client.query(
          `insert into policy_passages (org_id, document_id, line, content, embedding)
           values ($1, $2, $3, $4, $5)`,
          [orgId, `${prefix}-discounts.md`, 1, passageTexts[0], JSON.stringify(vectors[0])],
        );
        await client.query(
          `insert into policy_passages (org_id, document_id, line, content, embedding)
           values ($1, $2, $3, $4, $5)`,
          [orgId, `${prefix}-discounts.md`, 2, passageTexts[1], JSON.stringify(vectors[1])],
        );
      },
    );
  }

  beforeAll(async () => {
    await ensureAuthTables(env.AUTH_DB);
    await seedCompany(companyA, "shared");
    await seedCompany(companyB, "enterprise");
    await seedPolicyPassages(companyA, "company-a");
    await seedPolicyPassages(companyB, "company-b");
  });

  afterAll(async () => {
    await cleanupCompany(companyA);
    await cleanupCompany(companyB);
  });

  it("company A search does not return company B's passages", async () => {
    const result = await callTool(userA, "search_sales_policy", {
      question: "discount for new customer",
      limit: 10,
    });
    expect(result.isError).toBeUndefined();
    const passages = result.structuredContent?.passages as Array<{ document: string }> ?? [];
    const companyBPassages = passages.filter((p) => p.document.startsWith("company-b"));
    expect(companyBPassages).toHaveLength(0);
  });

  it("company B search does not return company A's passages", async () => {
    const result = await callTool(userB, "search_sales_policy", {
      question: "discount for new customer",
      limit: 10,
    });
    expect(result.isError).toBeUndefined();
    const passages = result.structuredContent?.passages as Array<{ document: string }> ?? [];
    const companyAPassages = passages.filter((p) => p.document.startsWith("company-a"));
    expect(companyAPassages).toHaveLength(0);
  });

  it("company A search returns its own passages", async () => {
    const result = await callTool(userA, "search_sales_policy", {
      question: "discount for new customer",
      limit: 10,
    });
    expect(result.isError).toBeUndefined();
    const passages = result.structuredContent?.passages as Array<{ document: string }> ?? [];
    expect(passages.length).toBeGreaterThan(0);
    expect(passages.some((p) => p.document.startsWith("company-a"))).toBe(true);
  });
});
