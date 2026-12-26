import {
  WorkflowEntrypoint,
  env,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { Client } from "pg";
import { query, withTenant } from "./db";
import type { TenantContext } from "./tenant";

// Event type the approve_report tool sends to wake the waiting run.
export const REPORT_APPROVAL_EVENT = "report-approved";
// Event type sent when a user confirms a multi-year report that was paused
// in `input_required` / `awaiting_confirmation`.
export const REPORT_CONFIRMATION_EVENT = "report-confirmation";
// A run waits at most two days for a manager's approval, using no CPU while paused.
export const REPORT_APPROVAL_TIMEOUT = "2 days";
// A run waits at most 7 days for user confirmation of a multi-year report,
// using no CPU while paused.
export const REPORT_CONFIRMATION_TIMEOUT = "7 days";
// Small pages keep each saved step result well under the Workflows size limit.
export const REPORT_PAGE_SIZE = 100;

// The step 7 tenant envelope is carried in the Workflow's params. requestId is
// the run ID created by start_sales_report and also the Workflow instance ID.
export type ReportWorkflowParams = {
  orgId: string;
  userId: string;
  requestId: string;
  reportTitle: string;
  year: number;
  /** Optional end year for a multi-year report (inclusive). When set, the
   *  report covers [year .. endYear] rather than a single calendar year. */
  endYear?: number;
};

export type ReportApprovalPayload = {
  orgId: string;
  approvedBy: string;
};

export type ReportSummary = {
  year: number;
  totalOrders: number;
  totalRevenue: number;
  byMonth: Array<{ month: string; orders: number; revenue: number }>;
  byProduct: Array<{ productId: string; name: string; units: number; revenue: number }>;
  byCustomer: Array<{ customerId: string; name: string; orders: number; revenue: number }>;
  generatedAt: string;
};

export type ReportPageRow = {
  order_id: string;
  month: string;
  customer_id: string;
  customer_name: string | null;
  product_id: string;
  product_name: string | null;
  quantity: number;
  unit_price: string;
};

// Only these small aggregates leave a read step, never the raw rows.
export type ReportPageResult = {
  rowsRead: number;
  revenue: number;
  byMonth: Record<string, number>;
  byProduct: Record<string, { name: string; units: number; revenue: number }>;
  byCustomer: Record<string, { name: string; revenue: number }>;
  orderInfo: Record<string, { month: string; customerId: string; customerName: string }>;
};

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

// Pure function: aggregate one page of joined order rows into small totals.
// Keeping the arithmetic pure and deterministic makes a retried read step safe.
export function aggregatePageRows(rows: ReportPageRow[]): ReportPageResult {
  const result: ReportPageResult = {
    rowsRead: rows.length,
    revenue: 0,
    byMonth: {},
    byProduct: {},
    byCustomer: {},
    orderInfo: {},
  };

  for (const row of rows) {
    const quantity = Number(row.quantity) || 0;
    const unitPrice = Number(row.unit_price) || 0;
    const revenue = quantity * unitPrice;
    result.revenue += revenue;
    result.byMonth[row.month] = (result.byMonth[row.month] ?? 0) + revenue;

    const product = result.byProduct[row.product_id] ?? {
      name: row.product_name ?? row.product_id,
      units: 0,
      revenue: 0,
    };
    product.units += quantity;
    product.revenue += revenue;
    result.byProduct[row.product_id] = product;

    const customer = result.byCustomer[row.customer_id] ?? {
      name: row.customer_name ?? row.customer_id,
      revenue: 0,
    };
    customer.revenue += revenue;
    result.byCustomer[row.customer_id] = customer;

    result.orderInfo[row.order_id] = {
      month: row.month,
      customerId: row.customer_id,
      customerName: row.customer_name ?? row.customer_id,
    };
  }

  return result;
}

// Pure function: merge every saved page result into the final report summary.
export function buildReportSummary(year: number, pages: ReportPageResult[]): ReportSummary {
  let totalRevenue = 0;
  const monthRevenue: Record<string, number> = {};
  const productTotals = new Map<string, { name: string; units: number; revenue: number }>();
  const customerTotals = new Map<string, { name: string; revenue: number }>();
  const orders = new Map<string, { month: string; customerId: string; customerName: string }>();

  for (const page of pages) {
    totalRevenue += page.revenue;
    for (const [month, revenue] of Object.entries(page.byMonth)) {
      monthRevenue[month] = (monthRevenue[month] ?? 0) + revenue;
    }
    for (const [productId, product] of Object.entries(page.byProduct)) {
      const current = productTotals.get(productId) ?? { name: product.name, units: 0, revenue: 0 };
      current.units += product.units;
      current.revenue += product.revenue;
      productTotals.set(productId, current);
    }
    for (const [customerId, customer] of Object.entries(page.byCustomer)) {
      const current = customerTotals.get(customerId) ?? { name: customer.name, revenue: 0 };
      current.revenue += customer.revenue;
      customerTotals.set(customerId, current);
    }
    for (const [orderId, info] of Object.entries(page.orderInfo)) {
      orders.set(orderId, info);
    }
  }

  const monthOrders: Record<string, number> = {};
  const customerOrders = new Map<string, number>();
  for (const info of orders.values()) {
    monthOrders[info.month] = (monthOrders[info.month] ?? 0) + 1;
    customerOrders.set(info.customerId, (customerOrders.get(info.customerId) ?? 0) + 1);
  }

  const byMonth = Object.keys(monthRevenue)
    .sort()
    .map((month) => ({
      month,
      orders: monthOrders[month] ?? 0,
      revenue: roundMoney(monthRevenue[month]),
    }));

  const byProduct = [...productTotals.entries()]
    .map(([productId, product]) => ({
      productId,
      name: product.name,
      units: product.units,
      revenue: roundMoney(product.revenue),
    }))
    .sort((a, b) => b.revenue - a.revenue || a.productId.localeCompare(b.productId))
    .slice(0, 20);

  const byCustomer = [...customerTotals.entries()]
    .map(([customerId, customer]) => ({
      customerId,
      name: customer.name,
      orders: customerOrders.get(customerId) ?? 0,
      revenue: roundMoney(customer.revenue),
    }))
    .sort((a, b) => b.revenue - a.revenue || a.customerId.localeCompare(b.customerId))
    .slice(0, 20);

  return {
    year,
    totalOrders: orders.size,
    totalRevenue: roundMoney(totalRevenue),
    byMonth,
    byProduct,
    byCustomer,
    generatedAt: new Date().toISOString(),
  };
}

// Authority at run time: right before publishing, re-check in the database
// that the approver is still an admin of this company and the run's starter is
// still a member. Rights can change during the days a run waits.
export async function checkPublishAuthority(
  db: D1Database,
  orgId: string,
  starterId: string,
  approverId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!approverId) {
    return { ok: false, reason: "Report refused: the approval event has no approver." };
  }

  const approver = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(approverId, orgId)
    .first<{ role: string }>();
  if (!approver || (approver.role !== "admin" && approver.role !== "owner")) {
    return {
      ok: false,
      reason: "Report refused: the approver is no longer an admin of this company.",
    };
  }

  const starter = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(starterId, orgId)
    .first<{ role: string }>();
  if (!starter) {
    return {
      ok: false,
      reason: "Report refused: the user who started it is no longer a member of this company.",
    };
  }

  return { ok: true };
}

function databaseConnectionString(): string {
  const connectionString = env.HYPERDRIVE?.connectionString;
  if (!connectionString) {
    throw new Error("HYPERDRIVE is not configured for this Worker.");
  }
  return connectionString;
}

// A tenant context for this run's own scoped bookkeeping. RLS still limits
// every statement to orgId, and the statements also filter by run_id.
function scopedContext(orgId: string, userId: string): TenantContext {
  return { orgId, userId, role: "member", tier: "shared" };
}

type ReportUpdate = {
  status: "processing" | "awaiting_approval" | "published" | "refused" | "failed" | "input_required" | "cancelled";
  currentStep: string;
  summary?: ReportSummary | null;
  error?: string | null;
  refusalReason?: string | null;
  cancellationReason?: string | null;
  approvedBy?: string | null;
  published?: boolean;
};

async function updateReport(client: Client, runId: string, orgId: string, update: ReportUpdate): Promise<void> {
  const sets: string[] = ["status = $3", "current_step = $4", "updated_at = now()"];
  const values: unknown[] = [orgId, runId, update.status, update.currentStep];

  if (update.summary !== undefined) {
    values.push(update.summary === null ? null : JSON.stringify(update.summary));
    sets.push(`summary = $${values.length}::jsonb`);
  }
  if (update.error !== undefined) {
    values.push(update.error);
    sets.push(`error = $${values.length}`);
  }
  if (update.refusalReason !== undefined) {
    values.push(update.refusalReason);
    sets.push(`refusal_reason = $${values.length}`);
  }
  if (update.cancellationReason !== undefined) {
    values.push(update.cancellationReason);
    sets.push(`cancellation_reason = $${values.length}`, "cancelled_at = now()");
  }
  if (update.approvedBy !== undefined) {
    values.push(update.approvedBy);
    sets.push(`approved_by = $${values.length}`);
  }
  if (update.published) sets.push("published_at = now()");

  await query(
    client,
    `update reports set ${sets.join(", ")} where org_id = $1 and run_id = $2`,
    values,
  );
}

// One Workflow instance per report run. Each step's result is saved by the
// platform, so a crash or redeploy resumes at the next unfinished step.
export class generate_sales_report extends WorkflowEntrypoint<Env, ReportWorkflowParams> {
  async run(
    event: Readonly<WorkflowEvent<ReportWorkflowParams>>,
    step: WorkflowStep,
  ): Promise<unknown> {
    const params = event.payload;
    const { orgId, userId, requestId: runId, reportTitle, year } = params;
    const connectionString = databaseConnectionString();

    try {
      // Step 0: a report covering more than one year is large, so pause for
      // user confirmation before reading any orders. The report row was
      // stored as input_required by start_sales_report, and tasks/update
      // wakes this Workflow through the report-confirmation event.
      if (params.endYear !== undefined) {
        let confirmationEvent: { payload: { confirmed: boolean } } | null = null;
        try {
          confirmationEvent = await step.waitForEvent<{ confirmed: boolean }>(
            "wait-for-confirmation",
            {
              type: REPORT_CONFIRMATION_EVENT,
              timeout: "7 days",
            },
          );
        } catch {
          // The timeout fired before the user confirmed; cancel the report.
          await step.do(
            "record-confirmation-timeout",
            { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
            async () => {
              await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
                updateReport(client, runId, orgId, {
                  status: "cancelled",
                  currentStep: "cancelled",
                  cancellationReason:
                    "Report covering more than a year was not confirmed within 7 days and has been cancelled.",
                }),
              );
              return { status: "cancelled" };
            },
          );
          return {
            runId,
            status: "cancelled",
            reason: "User did not confirm the multi-year report within 7 days.",
          };
        }

        if (!confirmationEvent?.payload?.confirmed) {
          await step.do(
            "record-confirmation-declined",
            { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
            async () => {
              await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
                updateReport(client, runId, orgId, {
                  status: "cancelled",
                  currentStep: "cancelled",
                  cancellationReason: "User declined the multi-year report.",
                }),
              );
              return { status: "cancelled" };
            },
          );
          return { runId, status: "cancelled", reason: "User declined the multi-year report." };
        }
      }

      // Step 1: read orders from Neon a page at a time. Each page step returns
      // only small totals, so no step result carries raw rows.
      // The date filter uses the report year (and optional endYear for a
      // multi-year report).
      const pages: ReportPageResult[] = [];
      let pageNumber = 0;
      let rowsRead = 0;

      await step.do(
        "mark-reading-orders",
        { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
        async () => {
          await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
            updateReport(client, runId, orgId, { status: "processing", currentStep: "reading_orders" }),
          );
          return { ok: true };
        },
      );

      do {
        pageNumber += 1;
        const page = await step.do(
          `read-orders-page-${pageNumber}`,
          { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
          async (): Promise<ReportPageResult> => {
            return withTenant(scopedContext(orgId, userId), connectionString, async (client) => {
              const yearFilter = params.endYear
                ? `and o.order_date >= make_date($2, 1, 1) and o.order_date <= make_date($3 + 1, 1, 1)`
                : `and o.order_date >= make_date($2, 1, 1) and o.order_date < make_date($3 + 1, 1, 1)`;
              const rows = await query<ReportPageRow>(
                client,
                `select
                   o.order_id,
                   to_char(o.order_date, 'YYYY-MM') as month,
                   o.customer_id,
                   c.name as customer_name,
                   oi.product_id,
                   p.name as product_name,
                   oi.quantity,
                   oi.unit_price::text as unit_price
                 from orders o
                 join order_items oi on oi.org_id = o.org_id and oi.order_id = o.order_id
                 left join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
                 left join products p on p.org_id = oi.org_id and p.product_id = oi.product_id
                 where o.org_id = $1
                   ${yearFilter}
                 order by o.order_date, o.order_id, oi.product_id
                 limit $4 offset $5`,
                [orgId, params.year, params.endYear ?? params.year, REPORT_PAGE_SIZE, (pageNumber - 1) * REPORT_PAGE_SIZE],
              );
              return aggregatePageRows(rows);
            });
          },
        );

        pages.push(page);
        rowsRead += page.rowsRead;
      } while (rowsRead > 0 && pages[pages.length - 1]!.rowsRead === REPORT_PAGE_SIZE);

      // Step 2: merge the saved page totals into the report summary, by month,
      // product and customer. This step is pure and safe to retry.
      const summary = await step.do(
        "compute-report-summary",
        { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
        async (): Promise<ReportSummary> => buildReportSummary(year, pages),
      );

      // Step 3: save the human-readable summary to the reports table. Upserting
      // on (org_id, run_id) makes a retry idempotent: one report per run.
      await step.do(
        "save-report",
        { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
        async () => {
          await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
            query(
              client,
              `insert into reports (org_id, run_id, user_id, report_title, report_year, status, current_step, summary)
               values ($1, $2, $3, $4, $5, 'awaiting_approval', 'awaiting_approval', $6::jsonb)
               on conflict (org_id, run_id) do update set
                 report_title = excluded.report_title,
                 report_year = excluded.report_year,
                 status = 'awaiting_approval',
                 current_step = 'awaiting_approval',
                 summary = excluded.summary,
                 error = null,
                 updated_at = now()`,
              [orgId, runId, userId, reportTitle, year, JSON.stringify(summary)],
            ),
          );
          return { saved: true };
        },
      );

      // Step 4: wait for a manager's approval event. The run hibernates here
      // and costs nothing while it waits, up to the timeout.
      let approvalEvent: { payload: ReportApprovalPayload } | null = null;
      try {
        approvalEvent = await step.waitForEvent<ReportApprovalPayload>("wait-for-approval", {
          type: REPORT_APPROVAL_EVENT,
          timeout: REPORT_APPROVAL_TIMEOUT,
        });
      } catch {
        // The timeout fired before any admin approved.
        approvalEvent = null;
      }

      if (!approvalEvent) {
        const reason = `Approval timed out after ${REPORT_APPROVAL_TIMEOUT}. Start a new report and approve it sooner.`;
        await step.do(
          "record-approval-timeout",
          { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
          async () => {
            await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
              updateReport(client, runId, orgId, {
                status: "refused",
                currentStep: "refused",
                refusalReason: reason,
              }),
            );
            return { status: "refused" };
          },
        );
        return { runId, status: "refused", reason };
      }

      // Step 5: publish. Right before publishing, re-check authority in D1:
      // the approver must still be an admin and the starter still a member.
      return await step.do(
        "publish-report",
        { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
        async () => {
          const payload = approvalEvent.payload;
          let refusal: string | null = null;

          if (!payload || payload.orgId !== orgId) {
            refusal = "Report refused: the approval came from a different company.";
          } else {
            const authority = await checkPublishAuthority(env.AUTH_DB, orgId, userId, payload.approvedBy);
            if (!authority.ok) refusal = authority.reason;
          }

          await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
            updateReport(client, runId, orgId, {
              status: refusal ? "refused" : "published",
              currentStep: refusal ? "refused" : "published",
              refusalReason: refusal,
              error: null,
              approvedBy: refusal ? null : payload.approvedBy,
              published: !refusal,
            }),
          );

          return refusal ? { runId, status: "refused", reason: refusal } : { runId, status: "published" };
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        await step.do(
          "record-report-failure",
          { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "1 minute" },
          async () => {
            await withTenant(scopedContext(orgId, userId), connectionString, (client) =>
              updateReport(client, runId, orgId, {
                status: "failed",
                currentStep: "failed",
                error: message.slice(0, 300),
              }),
            );
            return { recorded: true };
          },
        );
      } catch {
        // If recording the failure also fails, the Workflow itself still marks
        // the instance as errored so the status tool and cf can report it.
      }
      throw error;
    }
  }
}
