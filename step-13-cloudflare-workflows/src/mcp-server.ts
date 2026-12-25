import { z } from "zod";
import { env } from "cloudflare:workers";
import { HYPERDRIVE } from "cloudflare:workers";
import { generate_sales_report, type ReportStep } from "./workflow";
import { tenantEnvelope, tenantKey } from "./tenant";
import { mcpHandler } from "./index";

// --- Schemas ---

export const startSalesReportInputSchema = z.object({
  reportTitle: z.string().optional().default("Yearly Sales Report"),
});

export const startSalesReportOutputSchema = z.object({
  runId: z.string(),
  status: z.enum(["processing", "completed", "refused"]),
  note: z.string(),
});

export const getReportStatusInputSchema = z.object({
  runId: z.string().min(1).describe("The run ID returned by start_sales_report."),
});

export const getReportStatusOutputSchema = z.object({
  runId: z.string(),
  status: z.enum(["processing", "completed", "refused"]),
  currentStep: z.string(),
  finished: z.boolean(),
  summary: z.string().nullable(),
  note: z.string(),
});

export const approveReportInputSchema = z.object({
  runId: z.string().min(1).describe("The run ID to approve."),
  approvedBy: z.string().min(1).describe("The user ID of the admin approving the report."),
});

export const approveReportOutputSchema = z.object({
  runId: z.string(),
  status: z.enum(["approved", "refused"]),
  note: z.string(),
});

// --- Tools ---

server.registerTool(
  "start_sales_report",
  {
    title: "Start sales report",
    description:
      "Start a background Workflow to generate a year-end sales report. The Workflow reads a year of Neon sales data in pages, computes summaries, and saves the finished report. Returns a run ID immediately; use get_report_status to check progress.",
    inputSchema: startSalesReportInputSchema,
    outputSchema: startSalesReportOutputSchema,
    annotations: { rateLimit: 5 },
  },
  async (input) => {
    const limited = await enforceWriteRateLimit?.();
    if (limited) return limited;
    try {
      const connectionString = env.HYPERDRIVE?.connectionString;
      if (!connectionString) {
        return toolError("The sales database is not configured for this Worker.");
      }

      const envelope = tenantEnvelope(ctx, input.runId ?? crypto.randomUUID());
      const runId = envelope.requestId;

      // Start the Workflow instance
      await env.REPORT_WORKFLOW.send(
        {
          orgId: ctx.orgId,
          userId: ctx.userId,
          runId,
          reportTitle: input.reportTitle,
        } as ConstructorParameters<typeof generate_sales_report>[0][1],
      );

      return {
        content: [
          {
            type: "text",
            text: `Report Workflow started: ${runId}. Use get_report_status to follow progress.`,
          },
        ],
        structuredContent: {
          runId,
          status: "processing",
          currentStep: "initializing",
          finished: false,
          note: "Workflow is starting in the background.",
        },
      };
    } catch (error) {
      return toolError(
        `Could not start report: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
);

server.registerTool(
  "get_report_status",
  {
    title: "Get report status",
    description:
      "Report the status of a background sales report Workflow. Returns the current step, any error, and the summary when finished. Only the signed-in user's runs are returned.",
    inputSchema: getReportStatusInputSchema,
    outputSchema: getReportStatusOutputSchema,
    annotations: { readOnly: true },
  },
  async (input) => {
    try {
      const connectionString = env.HYPERDRIVE?.connectionString;
      if (!connectionString) {
        return toolError("The sales database is not configured for this Worker.");
      }

      const result = await withTenant(
        ctx,
        connectionString,
        async (client) => {
          const rows = await query<{
            status: string;
            current_step: string;
            finished: boolean;
            summary: string | null;
          }>(client, `
            select status, current_step, finished, summary
            from report_runs
            where org_id = $1 and run_id = $2 and user_id = $3
          `, [ctx.orgId, input.runId, ctx.userId]);

          if (rows.length === 0) {
            const notFound: z.infer<typeof getReportStatusOutputSchema> = {
              runId: input.runId,
              status: "not_found",
              currentStep: "",
              finished: false,
              summary: null,
              note: "No report run found with that ID for your account.",
            };
            return { content: [{ type: "text", text: `No report run found with ID ${input.runId}.` }], structuredContent: notFound };
          }

          const row = rows[0];
          const summary = row.summary
            ? JSON.parse(row.summary)
            : null;

          const finished = row.finished === true;
          const status = finished ? "completed" : row.status === "refused" ? "refused" : "processing";

          return {
            content: [
              {
                type: "text",
                text: `Run ${input.runId}: ${status}. Current step: ${row.current_step}. ${finished ? "Report ready." : "Still processing."}`,
              },
            ],
            structuredContent: {
              runId: input.runId,
              status: status as "processing" | "completed" | "refused",
              currentStep: row.current_step,
              finished,
              summary,
              note: finished ? "Report finished." : "The Workflow is still processing.",
            },
          };
        },
      );

      if (!result) return; // already sent error response

      return result;
    } catch (error) {
      return toolError(
        `Could not check report status: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
);

server.registerTool(
  "approve_report",
  {
    title: "Approve report",
    description:
      "Send an approval event to a report Workflow's final publish step. Only an admin of the company may approve. Re-checks current membership and role before publishing; if the approver has been removed or demoted, the run ends as refused.",
    inputSchema: approveReportInputSchema,
    outputSchema: approveReportOutputSchema,
    annotations: {},
  },
  async (input) => {
    try {
      // Re-check that the approver is still an admin of this company
      const membership = await env.AUTH_DB.prepare(
        "SELECT m.role AS role FROM member m INNER JOIN user u ON u.id = m.userId WHERE m.userId = ? AND m.organizationId = ?",
      )
        .bind(input.approvedBy, ctx.orgId)
        .first<{ role: string }>();

      if (!membership || (membership.role !== "admin" && membership.role !== "owner")) {
        // Mark the run as refused if the approver no longer has rights
        await withTenant(
          ctx,
          env.HYPERDRIVE?.connectionString ?? "",
          async (client) => {
            return query(client, `
              update report_runs
              set status = 'refused', refusal_reason = $3, updated_at = now()
              where org_id = $1 and run_id = $2 and user_id = $3
            `, [ctx.orgId, input.runId, input.approvedBy]);
          });
        return {
          content: [
            {
              type: "text",
              text: `Approval refused: user ${input.approvedBy} is no longer an admin of this company.`,
            },
          ],
          structuredContent: {
            runId: input.runId,
            status: "refused",
            note: "Approver no longer has admin rights.",
          },
        };
      }

      // Send the approval event to resume the Workflow
      await env.REPORT_WORKFLOW.waitForEvent(input.runId, "approved", {
        orgId: ctx.orgId,
        approvedBy: input.approvedBy,
      });

      return {
        content: [
          {
            type: "text",
            text: `Report ${input.runId} approved. The publish step will now run.`,
          },
        ],
        structuredContent: {
          runId: input.runId,
          status: "approved",
          note: "Approval sent; publish step resuming.",
        },
      };
    } catch (error) {
      return toolError(
        `Could not approve report: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
);

// Helper: enforce write rate limit (simple in-process counter)
let writeCount = 0;
let lastReset = Date.now();
function enforceWriteRateLimit(ctx: any) {
  const now = Date.now();
  if (now - lastReset > 60000) {
    writeCount = 0;
    lastReset = now;
  }
  writeCount++;
  if (writeCount > 5) {
    return toolError("Write rate limit exceeded. Try again in a minute.");
  }
  return null;
}