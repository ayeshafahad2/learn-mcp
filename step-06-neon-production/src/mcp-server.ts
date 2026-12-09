import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Identity } from "./identity";
import {
  answerBusinessQuestion,
  answerQuestionInputSchema,
  answerQuestionOutputSchema,
  compareDesigns,
  compareDesignsInputSchema,
  compareDesignsOutputSchema,
  createOrder,
  createOrderInputSchema,
  createOrderOutputSchema,
  describeSchema,
  describeSchemaInputSchema,
  describeSchemaOutputSchema,
  formatRows,
  getSalesSummary,
  getSalesSummaryInputSchema,
  getSalesSummaryOutputSchema,
  listOrders,
  listOrdersInputSchema,
  listOrdersOutputSchema,
} from "./sales";

const listMembersInputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Maximum number of members to return. Defaults to 50, hard cap 100."),
});

const memberSchema = z.object({
  name: z.string(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string(),
});

const listMembersOutputSchema = z.object({
  members: z.array(memberSchema),
  count: z.number().int(),
});

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const writeTool = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

export function createServer(identity: Identity): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-06", version: "0.1.0" },
    {
      capabilities: {
        resources: { listChanged: true },
        prompts: { listChanged: true },
      },
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "List the tables, columns, data types and keys in Stockroom's sales database, including the flat staging spreadsheet and the normalized customers, categories, products, orders and order_items tables. Use this when the user asks how the data is organized, why a design is better, or before you explain a business answer. Returns structure only, never sample rows. Does not change data.",
      inputSchema: describeSchemaInputSchema,
      outputSchema: describeSchemaOutputSchema,
      annotations: readOnly,
    },
    async () => {
      try {
        const result = await describeSchema();
        const text =
          result.tables.length === 0
            ? "No sales tables are visible yet. Have the administrator apply the database migrations."
            : `${result.tables.length} table(s):\n${result.tables
                .map(
                  (table) =>
                    `${table.schema}.${table.table}: ${table.columns
                      .map(
                        (column) => `${column.name}${column.primaryKey ? " [PK]" : ""}${column.references ? ` -> ${column.references}` : ""}`,
                      )
                      .join(", ")}`,
                )
                .join("\n")}\n${result.note}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not read the schema: ${error instanceof Error ? error.message : String(error)}. Check that the migrations have been applied.`,
        );
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten named sales questions from the signed-in user's company data: monthly_revenue, top_products, best_customers, orders_per_month, average_order_value, category_revenue, units_sold, customer_cities, product_catalog or recent_orders. Each question runs fixed, reviewed SQL with the company taken from the verified token; the model never supplies SQL or a company ID. Pass a calendar year (default 2025) and an optional row limit. Use describe_schema first if the user asks how the numbers are derived. Does not change data.",
      inputSchema: answerQuestionInputSchema,
      outputSchema: answerQuestionOutputSchema,
      annotations: readOnly,
    },
    async ({ question, year, limit }) => {
      try {
        const result = await answerBusinessQuestion(identity, question, year, limit);
        const text = `${question} for ${year}:\n${formatRows(result.rows)}\n\n${result.note}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not answer ${question}: ${error instanceof Error ? error.message : String(error)}. Try describe_schema to check the database is ready.`,
        );
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized design",
      description:
        "Run the same question against the untidy staging.flat_sales spreadsheet and the normalized sales tables, then report the differences and the update, insert and delete anomalies the flat design causes. Choose one of monthly_revenue, top_products, best_customers or customer_cities. Use this when the user asks why normalization matters or why the old spreadsheet gave conflicting answers. Results are scoped to the signed-in user's company and no SQL is accepted from the model. Does not change data.",
      inputSchema: compareDesignsInputSchema,
      outputSchema: compareDesignsOutputSchema,
      annotations: readOnly,
    },
    async ({ question, year, limit }) => {
      try {
        const result = await compareDesigns(identity, question, year, limit);
        const text =
          `${question}: flat design vs normalized design\n\n` +
          `Flat rows:\n${formatRows(result.flatRows)}\n\n` +
          `Normalized rows:\n${formatRows(result.normalizedRows)}\n\n` +
          `Differences:\n${result.differences.map((item) => `- ${item}`).join("\n")}\n\n` +
          `Anomalies: ${result.anomalies.customersWithManyCities} customer(s) with conflicting cities, ` +
          `${result.anomalies.productsWithManyPrices} product(s) with conflicting prices, ` +
          `${result.anomalies.multiValueCells} cell(s) holding several products.`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not compare the designs: ${error instanceof Error ? error.message : String(error)}. Try describe_schema to check the database is ready.`,
        );
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders for your company",
      description:
        "Page through orders for the signed-in user's company, with optional filters (date range, customer, product). Returns a page of orders with a cursor for the next page. Does not change data.",
      inputSchema: listOrdersInputSchema,
      outputSchema: listOrdersOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await listOrders(identity, input);
        const text =
          result.orders.length === 0
            ? "No orders matched your filters."
            : `Orders for your company (page of ${result.count}):\n${formatRows(result.orders)}\n${result.nextCursor ? `Next cursor: ${result.nextCursor}` : "No more pages."}\n${result.note}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not list orders: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get sales summary for your company",
      description:
        "Return sales totals for the signed-in user's company, grouped by month, product or customer, with a total revenue figure. Does not change data.",
      inputSchema: getSalesSummaryInputSchema,
      outputSchema: getSalesSummaryOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await getSalesSummary(identity, input);
        const text =
          `Sales summary for your company, grouped by ${input.groupBy ?? "month"} (year ${input.year ?? 2025}):\n${formatRows(result.rows)}\nTotal revenue: ${result.totalRevenue}\n${result.note}`;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not get sales summary: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create a new order",
      description:
        "Create a new order for the signed-in user's company. Provide a customer id and one or more order lines (product id and quantity). The order and its lines are inserted in one transaction: all succeed or none are saved. The sale price is copied from the product's current list price.",
      inputSchema: createOrderInputSchema,
      outputSchema: createOrderOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      try {
        const result = await createOrder(identity, input);
        return {
          content: [
            {
              type: "text",
              text: `Order created: ${result.orderId}. Total: ${result.total}. ${result.note}`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        return toolError(
          `Could not create order: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Admin only. List the people in the signed-in user's company with their company role. Call this when an admin asks who belongs to their company or what role someone has. It never accepts a company ID: the company is read from the verified token. Members who call it receive a 403 error.",
      inputSchema: listMembersInputSchema,
      outputSchema: listMembersOutputSchema,
      annotations: readOnly,
    },
    async ({ limit }) => {
      if (identity.role !== "admin") {
        return toolError(
          "403 Forbidden: list_company_members requires the admin role in your company. Ask a company admin to check membership.",
        );
      }
      const rows = await env.AUTH_DB.prepare(
        "SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt FROM member m INNER JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY m.createdAt DESC LIMIT ?",
      )
        .bind(identity.orgId, limit)
        .all<{ name: string; email: string; role: string; joinedAt: string }>();
      const members = rows.results.map((row) => ({
        name: row.name,
        email: row.email,
        role: row.role,
        joinedAt: typeof row.joinedAt === "string" ? row.joinedAt : String(row.joinedAt),
      }));
      return {
        content: [
          {
            type: "text",
            text:
              members.length === 0
                ? "No members found for your company."
                : `${members.length} member(s) in your company:\n${members
                    .map((member) => `${member.email} [${member.role}] ${member.name}`)
                    .join("\n")}`,
          },
        ],
        structuredContent: { members, count: members.length },
      };
    },
  );

  return server;
}
