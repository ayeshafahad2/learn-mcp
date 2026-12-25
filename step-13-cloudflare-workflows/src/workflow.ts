import { env } from "cloudflare:workers";
import { query, withTenant } from "./db";
import type { TenantContext } from "./tenant";

/**
 * ReportStep represents one step of the sales report Workflow.
 * Each step's result is saved automatically by the platform,
 * so the job survives crashes and redeploys.
 */
export type ReportStep =
  | { kind: "read"; year: number; orderIds: string[] }
  | { kind: "compute"; totalOrders: number; totalRevenue: number; customerRevenue: Map<string, number>; productRevenue: Map<string, number> }
  | { kind: "save"; reportId: string; summary: string; finished: boolean }
  | { kind: "finalize"; reportId: string; status: string };

/**
 * generate_sales_report is the Cloudflare Workflow class
 * that processes sales report generation in named, durable steps.
 * The platform saves each step's result, so a restarted run
 * skips already-finished steps.
 */
export class generate_sales_report {
  /** Step 1: Read order IDs from the past year. */
  static async start(params: { orgId: string; userId: string; reportTitle: string }): Promise<ReportStep> {
    const { orgId, userId, reportTitle } = params;
    const year = new Date().getFullYear();
    const orderIds: string[] = [];

    const rows = await withTenant(
      { orgId, userId, role: "member", tier: "shared" } as TenantContext,
      env.HYPERDRIVE?.connectionString ?? "",
      async (client) => {
        return query(client, `
          select o.order_id
          from orders o
          where o.org_id = $1 and o.order_date >= make_date($2, 1, 1) and o.order_date < make_date($2 + 1, 1, 1)
          order by o.order_id
        `, [orgId, year]);
      },
    );

    for (const row of rows) {
      orderIds.push(row.order_id);
    }

    return { kind: "read", year, orderIds };
  }

  /** Step 2: Compute summaries from the order IDs. */
  static async compute(params: { orgId: string; userId: string; orderIds: string[] }): Promise<ReportStep> {
    const { orgId, userId, orderIds } = params;
    const customerRevenue = new Map<string, number>();
    const productRevenue = new Map<string, number>();
    let totalRevenue = 0;
    let totalOrders = 0;

    for (const orderId of orderIds) {
      const rows = await withTenant(
        { orgId, userId, role: "member", tier: "shared" } as TenantContext,
        env.HYPERDRIVE?.connectionString ?? "",
        async (client) => {
          return query(client, `
            select oi.product_id, oi.quantity, oi.unit_price, o.customer_id
            from order_items oi
            join orders o on o.org_id = oi.org_id and o.order_id = oi.order_id
            where oi.org_id = $1 and o.order_id = $2
          `, [orgId, orderId]);
        },
      );

      for (const row of rows) {
        totalOrders++;
        const quantity = row.quantity || 1;
        const unitPrice = Number(row.unit_price) || 0;
        const revenue = quantity * unitPrice;
        totalRevenue += revenue;

        const customerId = row.customer_id;
        const productId = row.product_id;

        customerRevenue.set(customerId, (customerRevenue.get(customerId) || 0) + revenue);
        productRevenue.set(productId, (productRevenue.get(productId) || 0) + revenue);
      }
    }

    return {
      kind: "compute",
      totalOrders,
      totalRevenue,
      customerRevenue,
      productRevenue,
    };
  }

  /** Step 3: Save the computed summary to Neon's reports table. */
  static async save(params: {
    orgId: string;
    userId: string;
    totalOrders: number;
    totalRevenue: number;
    customerRevenue: Map<string, number>;
    productRevenue: Map<string, number>;
  }): Promise<ReportStep> {
    const { orgId, userId, totalOrders, totalRevenue, customerRevenue, productRevenue } = params;
    const reportId = `report-${crypto.randomUUID()}`;
    const summary = JSON.stringify({
      totalOrders,
      totalRevenue,
      customerRevenue: Array.from(customerRevenue.entries()).map(([cid, rev]) => ({ customer_id: cid, total_spent: rev })),
      productRevenue: Array.from(productRevenue.entries()).map(([pid, rev]) => ({ product_id: pid, total_spent: rev })),
    });

    await withTenant(
      { orgId, userId, role: "member", tier: "shared" } as TenantContext,
      env.HYPERDRIVE?.connectionString ?? "",
      async (client) => {
        return query(client, `
          insert into reports (org_id, user_id, report_title, summary, generated_at)
          values ($1, $2, $3, $4, now())
          on conflict (org_id, user_id) do update set
            summary = $4,
            generated_at = now(),
            status = 'completed'
        `, [orgId, userId, "Yearly Sales Report", summary]);
      },
    );

    return {
      kind: "save",
      reportId,
      summary,
      finished: true,
    };
  }

  /** Step 4: Finalize and return the report status. */
  static async finalize(params: { reportId: string; status: string }): Promise<ReportStep> {
    const { reportId, status } = params;
    return { kind: "finalize", reportId, status };
  }
}