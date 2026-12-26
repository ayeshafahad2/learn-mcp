import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { query, withTenant } from "../src/db";
import type { TenantContext } from "../src/tenant";
import { mcpHandler } from "../src/index";
import {
  aggregatePageRows,
  buildReportSummary,
  checkPublishAuthority,
  REPORT_APPROVAL_EVENT,
} from "../src/workflow";
import { ensureAuthTables } from "./setup";

const MCP_URL = "https://learn-mcp-step-14.agent-run.workers.dev/mcp";
const testOrg = `org-workflow-${crypto.randomUUID().slice(0, 8)}`;
const memberUserId = `member-${testOrg}`;
const adminUserId = `admin-${testOrg}`;
const otherOrg = `org-workflow-other-${crypto.randomUUID().slice(0, 8)}`;
const otherAdminId = `admin-${otherOrg}`;
const testConnectionString = env.HYPERDRIVE?.connectionString ?? "";

type ToolResult = {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: ToolResult & { tools?: Array<{ name: string; annotations?: Record<string, unknown> }> };
  error?: { code: number; message: string };
};

function tenant(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    orgId: testOrg,
    userId: memberUserId,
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
        host: "learn-mcp-step-14.agent-run.workers.dev",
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

function textOf(result: ToolResult): string {
  return result.content?.map((item) => item.text ?? "").join("\n") ?? "";
}

async function waitForStatus(
  who: TenantContext,
  runId: string,
  wanted: string[],
  timeoutMs = 60_000,
): Promise<ToolResult> {
  const deadline = Date.now() + timeoutMs;
  let last: ToolResult = {};
  while (Date.now() < deadline) {
    last = await callTool(who, "get_report_status", { runId });
    const status = last.structuredContent?.status;
    if (typeof status === "string" && wanted.includes(status)) return last;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `Timed out waiting for report status ${wanted.join(" or ")}; last result: ${JSON.stringify(last)}`,
  );
}

async function seedTestOrg(): Promise<void> {
  await ensureAuthTables(env.AUTH_DB);
  const now = new Date().toISOString();
  for (const [id, name] of [
    [testOrg, testOrg],
    [otherOrg, otherOrg],
  ] as const) {
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
    )
      .bind(id, name, id, now)
      .run();
  }
  for (const [id, email] of [
    [memberUserId, `member-${testOrg}@example.com`],
    [adminUserId, `admin-${testOrg}@example.com`],
    [otherAdminId, `admin-${otherOrg}@example.com`],
  ] as const) {
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
    )
      .bind(id, "Workflow Test User", email, now, now)
      .run();
  }
  for (const [orgId, userId, role] of [
    [testOrg, memberUserId, "member"],
    [testOrg, adminUserId, "admin"],
    [otherOrg, otherAdminId, "admin"],
  ] as const) {
    await env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(`member-${userId}`, orgId, userId, role, now)
      .run();
  }

  await withTenant(tenant(), testConnectionString, async (client) => {
    await query(
      client,
      "insert into tenants (org_id, name, tier) values ($1, $2, 'shared') on conflict (org_id) do nothing",
      [testOrg, "Workflow Test Co"],
    );
    await query(
      client,
      "insert into tenants (org_id, name, tier) values ($1, $2, 'shared') on conflict (org_id) do nothing",
      [otherOrg, "Workflow Other Co"],
    );
    await query(
      client,
      "insert into customers (org_id, customer_id, name, email, city) values ($1, 'cust-wf-1', 'Workflow Customer', 'wf-customer@example.com', 'Lahore')",
      [testOrg],
    );
    await query(
      client,
      "insert into categories (org_id, category_id, name) values ($1, 'cat-wf-1', 'Workflow Category')",
      [testOrg],
    );
    await query(
      client,
      "insert into products (org_id, product_id, name, category_id, list_price) values ($1, 'prod-wf-1', 'Workflow Product One', 'cat-wf-1', 10.50), ($1, 'prod-wf-2', 'Workflow Product Two', 'cat-wf-1', 5.00)",
      [testOrg],
    );
    await query(
      client,
      "insert into orders (org_id, order_id, order_date, customer_id) values ($1, 'wf-o-1', '2025-01-15', 'cust-wf-1'), ($1, 'wf-o-2', '2025-02-20', 'cust-wf-1'), ($1, 'wf-o-old', '2024-12-31', 'cust-wf-1')",
      [testOrg],
    );
    await query(
      client,
      "insert into order_items (org_id, order_id, product_id, unit_price, quantity) values ($1, 'wf-o-1', 'prod-wf-1', 10.50, 2), ($1, 'wf-o-2', 'prod-wf-2', 5.00, 1), ($1, 'wf-o-old', 'prod-wf-1', 99.00, 1)",
      [testOrg],
    );
  });
}

async function removeTestOrg(): Promise<void> {
  await withTenant(tenant(), testConnectionString, async (client) => {
    for (const table of [
      "reports",
      "order_items",
      "orders",
      "products",
      "categories",
      "customers",
      "company_settings",
      "tenants",
    ]) {
      await query(client, `delete from ${table} where org_id = $1`, [testOrg]);
    }
  });
}

describe("sales report Workflow tools", () => {
  const member = tenant({ userId: memberUserId, role: "member" });
  const admin = tenant({ userId: adminUserId, role: "admin" });
  const otherCompanyAdmin = tenant({ orgId: otherOrg, userId: otherAdminId, role: "admin" });

  beforeAll(async () => {
    await seedTestOrg();
  });

  afterAll(async () => {
    await removeTestOrg();
  });

  it("advertises the workflow tools and their annotations", async () => {
    const message = await rpc(member, "tools/list");
    const tools = message.result?.tools ?? [];
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const name of ["start_sales_report", "get_report_status", "approve_report"]) {
      expect(byName.has(name)).toBe(true);
    }
    expect(byName.get("get_report_status")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("start_sales_report")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("approve_report")?.annotations?.readOnlyHint).toBe(false);
  });

  it("runs the Workflow, waits for an admin's approval and publishes the report", async () => {
    const started = await callTool(member, "start_sales_report", {
      year: 2025,
      reportTitle: "2025 Workflow Test Report",
    });
    expect(started.isError).toBeFalsy();
    const runId = String(started.structuredContent?.runId ?? "");
    expect(runId).toMatch(/^report-/);

    const waiting = await waitForStatus(member, runId, ["awaiting_approval"]);
    expect(waiting.structuredContent).toMatchObject({
      runId,
      status: "awaiting_approval",
      finished: false,
      summary: {
        year: 2025,
        totalOrders: 2,
        totalRevenue: 26,
        byMonth: [
          { month: "2025-01", orders: 1, revenue: 21 },
          { month: "2025-02", orders: 1, revenue: 5 },
        ],
      },
    });
    const summary = waiting.structuredContent?.summary as {
      byProduct: Array<{ productId: string; units: number; revenue: number }>;
      byCustomer: Array<{ customerId: string; orders: number; revenue: number }>;
    };
    expect(summary.byProduct[0]).toMatchObject({
      productId: "prod-wf-1",
      units: 2,
      revenue: 21,
    });
    expect(summary.byCustomer[0]).toMatchObject({
      customerId: "cust-wf-1",
      orders: 2,
      revenue: 26,
    });

    // Another company and another user in the same company can't read the run.
    const otherCompanyStatus = await callTool(otherCompanyAdmin, "get_report_status", { runId });
    expect(otherCompanyStatus.structuredContent).toMatchObject({ status: "not_found" });
    const wrongUserStatus = await callTool(admin, "get_report_status", { runId });
    expect(wrongUserStatus.structuredContent).toMatchObject({ status: "not_found" });

    // A member cannot approve, and another company's admin cannot approve.
    const memberApproval = await callTool(member, "approve_report", { runId });
    expect(memberApproval.isError).toBe(true);
    expect(textOf(memberApproval).toLowerCase()).toContain("admin");
    const otherCompanyApproval = await callTool(otherCompanyAdmin, "approve_report", { runId });
    expect(otherCompanyApproval.isError).toBe(true);
    expect(textOf(otherCompanyApproval)).toContain("No report run found");

    const approved = await callTool(admin, "approve_report", { runId });
    expect(approved.isError).toBeFalsy();
    expect(approved.structuredContent).toMatchObject({ runId, status: "approval_sent" });

    const published = await waitForStatus(member, runId, ["published", "refused", "failed"]);
    expect(published.structuredContent).toMatchObject({
      runId,
      status: "published",
      finished: true,
      refusalReason: null,
      error: null,
    });

    const rows = await withTenant(member, testConnectionString, (client) =>
      query<{ status: string; approved_by: string | null }>(
        client,
        "select status, approved_by from reports where org_id = $1 and run_id = $2",
        [testOrg, runId],
      ),
    );
    expect(rows[0]).toEqual({ status: "published", approved_by: adminUserId });
  }, 180_000);

  it("checks the approver's admin role and the starter's membership in D1", async () => {
    const ok = await checkPublishAuthority(env.AUTH_DB, testOrg, memberUserId, adminUserId);
    expect(ok).toEqual({ ok: true });

    const memberApprover = await checkPublishAuthority(env.AUTH_DB, testOrg, memberUserId, memberUserId);
    expect(memberApprover.ok).toBe(false);

    const wrongCompany = await checkPublishAuthority(env.AUTH_DB, testOrg, memberUserId, otherAdminId);
    expect(wrongCompany.ok).toBe(false);

    const missingStarter = await checkPublishAuthority(
      env.AUTH_DB,
      testOrg,
      "missing-starter-id",
      adminUserId,
    );
    expect(missingStarter.ok).toBe(false);
  });

  it("refuses the report when the approver is demoted before the publish step runs", async () => {
    const started = await callTool(member, "start_sales_report", {
      year: 2025,
      reportTitle: "Demoted Approver Report",
    });
    const runId = String(started.structuredContent?.runId ?? "");
    await waitForStatus(member, runId, ["awaiting_approval"]);

    try {
      await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?")
        .bind(adminUserId, testOrg)
        .run();

      // Send the approval event directly, as if it had been sent while the
      // approver was still an admin. The publish step must re-check in D1.
      const instance = await env.REPORT_WORKFLOW.get(runId);
      await instance.sendEvent({
        type: REPORT_APPROVAL_EVENT,
        payload: { orgId: testOrg, approvedBy: adminUserId },
      });

      const refused = await waitForStatus(member, runId, ["refused", "published", "failed"]);
      expect(refused.structuredContent).toMatchObject({
        runId,
        status: "refused",
        finished: true,
      });
      expect(String(refused.structuredContent?.refusalReason)).toContain("no longer an admin");

      const rows = await withTenant(member, testConnectionString, (client) =>
        query<{ status: string; approved_by: string | null }>(
          client,
          "select status, approved_by from reports where org_id = $1 and run_id = $2",
          [testOrg, runId],
        ),
      );
      expect(rows[0]).toEqual({ status: "refused", approved_by: null });
    } finally {
      await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?")
        .bind(adminUserId, testOrg)
        .run();
    }
  }, 180_000);

  it("refuses the report when the starter is removed before the publish step runs", async () => {
    const started = await callTool(member, "start_sales_report", {
      year: 2025,
      reportTitle: "Removed Starter Report",
    });
    const runId = String(started.structuredContent?.runId ?? "");
    await waitForStatus(member, runId, ["awaiting_approval"]);

    try {
      await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?")
        .bind(memberUserId, testOrg)
        .run();

      const approved = await callTool(admin, "approve_report", { runId });
      expect(approved.isError).toBeFalsy();

      const deadline = Date.now() + 60_000;
      let stored: { status: string; refusal_reason: string | null } | undefined;
      while (Date.now() < deadline) {
        const rows = await withTenant(admin, testConnectionString, (client) =>
          query<{ status: string; refusal_reason: string | null }>(
            client,
            "select status, refusal_reason from reports where org_id = $1 and run_id = $2",
            [testOrg, runId],
          ),
        );
        stored = rows[0];
        if (stored && stored.status !== "awaiting_approval" && stored.status !== "processing") break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(stored?.status).toBe("refused");
      expect(String(stored?.refusal_reason)).toContain("no longer a member");
    } finally {
      const now = new Date().toISOString();
      await env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)",
      )
        .bind(`member-${memberUserId}`, testOrg, memberUserId, now)
        .run();
    }
  }, 180_000);
});

describe("sales report Workflow helpers", () => {
  it("aggregates page rows and merges them into one summary", () => {
    const page = aggregatePageRows([
      {
        order_id: "o-1",
        month: "2025-01",
        customer_id: "c-1",
        customer_name: "Customer One",
        product_id: "p-1",
        product_name: "Product One",
        quantity: 2,
        unit_price: "10.50",
      },
      {
        order_id: "o-2",
        month: "2025-01",
        customer_id: "c-1",
        customer_name: "Customer One",
        product_id: "p-2",
        product_name: "Product Two",
        quantity: 1,
        unit_price: "5.00",
      },
    ]);
    expect(page.rowsRead).toBe(2);
    const summary = buildReportSummary(2025, [page]);
    expect(summary.totalOrders).toBe(2);
    expect(summary.totalRevenue).toBe(26);
    expect(summary.byMonth).toEqual([{ month: "2025-01", orders: 2, revenue: 26 }]);
    expect(summary.byProduct.map((product) => product.productId)).toEqual(["p-1", "p-2"]);
    expect(summary.byCustomer[0]).toMatchObject({ customerId: "c-1", orders: 2, revenue: 26 });
  });

  it("keeps each step result small by returning totals, not raw rows", () => {
    const page = aggregatePageRows([]);
    expect(page).toEqual({
      rowsRead: 0,
      revenue: 0,
      byMonth: {},
      byProduct: {},
      byCustomer: {},
      orderInfo: {},
    });
  });
});
