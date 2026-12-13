import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import {
  ordersTableWidgetHtml,
  salesChartWidgetHtml,
  orderFormWidgetHtml,
} from "./widgets";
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
  findProducts,
  findProductsInputSchema,
  findProductsOutputSchema,
  formatRows,
  getSalesSummary,
  getSalesSummaryInputSchema,
  getSalesSummaryOutputSchema,
  listOrders,
  listOrdersInputSchema,
  listOrdersOutputSchema,
  searchSalesPolicy,
  searchSalesPolicyInputSchema,
  searchSalesPolicyOutputSchema,
  addPolicyDocument,
  addPolicyDocumentInputSchema,
  addPolicyDocumentOutputSchema,
} from "./sales";
import { tenantKey } from "./tenant";
import { listSkills, getSkill } from "./skills";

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

// Company settings schemas
const companySettingsSchema = z.object({
  currency: z.string().min(3).max(3).default("USD").describe("ISO 4217 currency code."),
  fiscalYearStart: z
    .number()
    .int()
    .min(1)
    .max(12)
    .default(1)
    .describe("Month the fiscal year starts (1=January)."),
  salesThreshold: z
    .number()
    .min(0)
    .default(10000)
    .describe("Sales threshold for alerts."),
});

export const listMyCompaniesInputSchema = z.object({});

export const listMyCompaniesOutputSchema = z.object({
  companies: z.array(
    z.object({
      orgId: z.string(),
      name: z.string(),
      tier: z.string(),
    }),
  ),
  note: z.string(),
});

export const getCompanySettingsInputSchema = z.object({});

export const getCompanySettingsOutputSchema = z.object({
  settings: companySettingsSchema,
  note: z.string(),
});

export const updateCompanySettingsInputSchema = z.object({
  settings: companySettingsSchema,
});

export const updateCompanySettingsOutputSchema = z.object({
  settings: companySettingsSchema,
  note: z.string(),
});

export const updateCompanyPlaybookInputSchema = z.object({
  settings: companySettingsSchema,
});

export const updateCompanyPlaybookOutputSchema = z.object({
  settings: companySettingsSchema,
  note: z.string(),
});

const inviteMemberInputSchema = z.object({
  email: z.string().email().describe("Email of the person to invite."),
  role: z.enum(["member", "admin"]).default("member").describe("Role in the company."),
});

export const inviteMemberOutputSchema = z.object({
  email: z.string(),
  role: z.string(),
  note: z.string(),
});

const removeMemberInputSchema = z.object({
  email: z.string().email().describe("Email of the person to remove."),
});

export const removeMemberOutputSchema = z.object({
  email: z.string(),
  note: z.string(),
});

export function createServer(ctx: TenantContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-10", version: "0.1.0" },
    {
      capabilities: {
        resources: { listChanged: true },
        prompts: { listChanged: true },
      },
    },
  );

  // Register UI resources for MCP Apps widgets
  ;(server.registerResource as any)(
    "orders-table",
    "ui://orders-table",
    {
      name: "Orders Table Widget",
      description: "Displays orders as an interactive table",
      mimeType: "text/html",
    },
    async () => ({
      contents: [
        {
          uri: "ui://orders-table",
          mimeType: "text/html",
          text: ordersTableWidgetHtml,
        },
      ],
    }),
  );

  ;(server.registerResource as any)(
    "sales-chart",
    "ui://sales-chart",
    {
      name: "Sales Chart Widget",
      description: "Displays sales summary as a chart",
      mimeType: "text/html",
    },
    async () => ({
      contents: [
        {
          uri: "ui://sales-chart",
          mimeType: "text/html",
          text: salesChartWidgetHtml,
        },
      ],
    }),
  );

  ;(server.registerResource as any)(
    "order-form",
    "ui://order-form",
    {
      name: "Order Form Widget",
      description: "Create a new order with product and quantity",
      mimeType: "text/html",
    },
    async () => ({
      contents: [
        {
          uri: "ui://order-form",
          mimeType: "text/html",
          text: orderFormWidgetHtml,
        },
      ],
    }),
  );

  // Register skills resource for MCP Apps Skills extension
  ;(server.registerResource as any)(
    "skill://{name}",
    { uriTemplate: "skill://{name}" },
    {
      name: "MCP Skills",
      description: "Skills provided by this MCP server",
      mimeType: "text/markdown",
    },
    async ({ name }: { name: string }) => {
      const skill = await getSkill(ctx, name);
      if (!skill) {
        return { contents: [] };
      }
      return {
        contents: [
          {
            uri: skill.uri,
            mimeType: skill.mimeType,
            text: skill.text,
          },
        ],
      };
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
        const result = await describeSchema(ctx);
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
        const result = await answerBusinessQuestion(ctx, question, year, limit);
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
        const result = await compareDesigns(ctx, question, year, limit);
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
        const result = await listOrders(ctx, input);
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
        const result = await getSalesSummary(ctx, input);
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
        const result = await createOrder(ctx, input);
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
    "search_sales_policy",
    {
      title: "Search sales policy",
      description:
        "Search company sales policies by meaning. Returns up to three passages with document, line number, and similarity score. If nothing is close enough, returns abstained: true with a message telling the model to say the policies don't cover it. Use this when the user asks about discounts, returns, credit terms, or any company rule. Does not change data.",
      inputSchema: searchSalesPolicyInputSchema,
      outputSchema: searchSalesPolicyOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await searchSalesPolicy(ctx, input);
        if (result.abstained) {
          return {
            content: [{ type: "text", text: result.message }],
            structuredContent: result,
          };
        }
        const text =
          `Policy search results for your company (${result.passages.length} passage(s)):\n\n` +
          result.passages
            .map(
              (p) =>
                `Document: ${p.document}, Line: ${p.line}\n${p.content}\nSimilarity: ${(p.similarity * 100).toFixed(1)}%\n`,
            )
            .join("\n") +
          result.note;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not search sales policy: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products whose descriptions match the question in meaning (for example 'something for keeping vaccines cold'). Returns up to five products with similarity scores, scoped to the signed-in user's company. Does not change data.",
      inputSchema: findProductsInputSchema,
      outputSchema: findProductsOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await findProducts(ctx, input);
        const text =
          `Product search results for your company (${result.products.length} product(s)):\n\n` +
          result.products
            .map(
              (p) =>
                `Product: ${p.name} (${p.product_id})\n${p.description}\nPrice: ${p.list_price}\nSimilarity: ${(p.similarity * 100).toFixed(1)}%\n`,
            )
            .join("\n") +
          result.note;
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return toolError(
          `Could not find products: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add a policy document",
      description:
        "Admin only. Add a new policy document for your company. The document is split into one passage per rule, embedded, and stored. Replaces any previous version of the same document ID. Requires the admin role in your company.",
      inputSchema: addPolicyDocumentInputSchema,
      outputSchema: addPolicyDocumentOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: add_policy_document requires the admin role in your company.",
        );
      }
      try {
        const result = await addPolicyDocument(ctx, input);
        return {
          content: [
            {
              type: "text",
              text: `Policy document "${input.name}" added: ${result.passages} passage(s). ${result.note}`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        return toolError(
          `Could not add policy document: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  // ---- Company tools ----

  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the signed-in user belongs to, with each company's tier. Use this to see which companies you can work with. To work in a different company, sign in again and choose that company; no tool changes the company a token speaks for. Does not change data.",
      inputSchema: listMyCompaniesInputSchema,
      outputSchema: listMyCompaniesOutputSchema,
      annotations: readOnly,
    },
    async () => {
      return {
        content: [
          {
            type: "text",
            text: `Your company: ${ctx.orgId} (tier: ${ctx.tier})`,
          },
        ],
        structuredContent: {
          companies: [{ orgId: ctx.orgId, name: ctx.orgId, tier: ctx.tier }],
          note: "Company resolved from your verified sign-in token.",
        },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Read the signed-in user's company settings (currency, fiscal year start, sales threshold). Settings are cached in Workers KV under a tenant-scoped key. Does not change data.",
      inputSchema: getCompanySettingsInputSchema,
      outputSchema: getCompanySettingsOutputSchema,
      annotations: readOnly,
    },
    async () => {
      try {
        const cacheKey = tenantKey(ctx, "settings");
        const cached = await env.SETTINGS_KV.get(cacheKey);
        if (cached) {
          const settings = JSON.parse(cached);
          return {
            content: [{ type: "text", text: `Company settings for ${ctx.orgId}: currency=${settings.currency}, fiscal year starts month ${settings.fiscalYearStart}, sales threshold ${settings.salesThreshold}` }],
            structuredContent: { settings, note: "Settings read from KV cache." },
          };
        }

        const row = await env.AUTH_DB.prepare(
          "SELECT settings FROM company_settings WHERE org_id = ? LIMIT 1",
        )
          .bind(ctx.orgId)
          .first<{ settings: string }>();

        const settings = row ? JSON.parse(row.settings) : { currency: "USD", fiscalYearStart: 1, salesThreshold: 10000 };

        // Cache for 1 minute
        await env.SETTINGS_KV.put(cacheKey, JSON.stringify(settings), { expirationTtl: 60 });

        return {
          content: [{ type: "text", text: `Company settings for ${ctx.orgId}: currency=${settings.currency}, fiscal year starts month ${settings.fiscalYearStart}, sales threshold ${settings.salesThreshold}` }],
          structuredContent: { settings, note: "Settings read from database and cached in KV." },
        };
      } catch (error) {
        return toolError(
          `Could not get company settings: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Admin only. Update the signed-in user's company settings (currency, fiscal year start, sales threshold). Settings are stored in the database and the KV cache is cleared. Requires the admin role in your company.",
      inputSchema: updateCompanySettingsInputSchema,
      outputSchema: updateCompanySettingsOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: update_company_settings requires the admin role in your company.",
        );
      }
      try {
        const { settings } = input;
        await env.AUTH_DB.prepare(
          "INSERT INTO company_settings (org_id, settings, updated_at) VALUES (?, ?, now()) ON CONFLICT (org_id) DO UPDATE SET settings = excluded.settings, updated_at = now()",
        )
          .bind(ctx.orgId, JSON.stringify(settings))
          .run();

        // Clear KV cache
        const cacheKey = tenantKey(ctx, "settings");
        await env.SETTINGS_KV.delete(cacheKey);

        return {
          content: [{ type: "text", text: `Company settings updated for ${ctx.orgId}.` }],
          structuredContent: { settings, note: "Settings updated in database; KV cache cleared." },
        };
      } catch (error) {
        return toolError(
          `Could not update company settings: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Admin only. Update the signed-in user's company playbook settings (sales targets, product terms, sign-off steps). These settings are stored as data and served through the company-playbook skill. Requires the admin role in your company.",
      inputSchema: updateCompanyPlaybookInputSchema,
      outputSchema: updateCompanyPlaybookOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: update_company_playbook requires the admin role in your company.",
        );
      }
      try {
        const { settings } = input;
        await env.AUTH_DB.prepare(
          "INSERT INTO company_settings (org_id, settings, updated_at) VALUES (?, ?, now()) ON CONFLICT (org_id) DO UPDATE SET settings = excluded.settings, updated_at = now()",
        )
          .bind(ctx.orgId, JSON.stringify(settings))
          .run();

        // Clear KV cache for settings
        const cacheKey = tenantKey(ctx, "settings");
        await env.SETTINGS_KV.delete(cacheKey);

        return {
          content: [{ type: "text", text: `Company playbook settings updated for ${ctx.orgId}.` }],
          structuredContent: { settings, note: "Company playbook settings updated in database; KV cache cleared." },
        };
      } catch (error) {
        return toolError(
          `Could not update company playbook settings: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member to your company",
      description:
        "Admin only. Invite a person by email to join your company with a role. The invitee accepts on a signed-in page of the server; the server sends no email. Requires the admin role in your company.",
      inputSchema: inviteMemberInputSchema,
      outputSchema: inviteMemberOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: invite_member requires the admin role in your company.",
        );
      }
      try {
        // Write through Better Auth's database adapter inside the tenant context.
        // The caller's admin role is checked here; the invitee accepts on a signed-in page.
        await env.AUTH_DB.prepare(
          "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, now())",
        )
          .bind(`invite-${crypto.randomUUID()}`, ctx.orgId, input.email, input.role)
          .run();

        return {
          content: [{ type: "text", text: `Invited ${input.email} as ${input.role} to your company.` }],
          structuredContent: { email: input.email, role: input.role, note: "Invitee accepts on a signed-in page; no email is sent by the server." },
        };
      } catch (error) {
        return toolError(
          `Could not invite member: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member from your company",
      description:
        "Admin only. Remove a person by email from your company. A removed member loses access on their next call. Requires the admin role in your company.",
      inputSchema: removeMemberInputSchema,
      outputSchema: removeMemberOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: remove_member requires the admin role in your company.",
        );
      }
      try {
        await env.AUTH_DB.prepare(
          "DELETE FROM member WHERE organizationId = ? AND userId = ?",
        )
          .bind(ctx.orgId, input.email)
          .run();

        return {
          content: [{ type: "text", text: `Removed ${input.email} from your company.` }],
          structuredContent: { email: input.email, note: "Removed member loses access on their next call." },
        };
      } catch (error) {
        return toolError(
          `Could not remove member: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  return server;
}
