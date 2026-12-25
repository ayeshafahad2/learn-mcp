import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { tenantEnvelope, tenantKey, tenantObjectName } from "./tenant";
import { assertDatabaseConfigured, query, withTenant } from "./db";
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
  lookupCustomer,
  lookupProduct,
  searchSalesPolicy,
  searchSalesPolicyInputSchema,
  searchSalesPolicyOutputSchema,
  addPolicyDocument,
  addPolicyDocumentInputSchema,
  addPolicyDocumentOutputSchema,
} from "./sales";
import {
  WRITE_LIMIT_PER_MINUTE,
  type DraftOrder,
  type UserStateStub,
} from "./durable-objects";
import { REPORT_APPROVAL_EVENT } from "./workflow";
import { resolveTenant } from "./tenant";
import { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { createSkillSource } from "./skills";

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

export const draftItemSchema = z.object({
  productId: z.string(),
  name: z.string(),
  unitPrice: z.number(),
  quantity: z.number().int(),
});

export const draftSchema = z.object({
  draftId: z.string(),
  customerId: z.string().nullable(),
  items: z.array(draftItemSchema),
  total: z.number(),
  updatedAt: z.number(),
});

export const addToDraftInputSchema = z.object({
  productId: z
    .string()
    .min(1)
    .describe("Product ID from the catalog to add to the draft order."),
  quantity: z.number().int().min(1).max(100).default(1).describe("Quantity to add."),
  customerId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Customer ID for the order. Pass it on the first call, or to change the draft's customer. Omit it to keep the current customer.",
    ),
});

export const addToDraftOutputSchema = z.object({
  draft: draftSchema,
  note: z.string(),
});

export const viewDraftInputSchema = z.object({});

export const viewDraftOutputSchema = z.object({
  draft: draftSchema.nullable(),
  note: z.string(),
});

export const clearDraftInputSchema = z.object({});

export const clearDraftOutputSchema = z.object({
  note: z.string(),
});

export const submitDraftInputSchema = z.object({});

export const submitDraftOutputSchema = z.object({
  orderId: z.string(),
  total: z.number(),
  note: z.string(),
});

export const startSalesReportInputSchema = z.object({
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .optional()
    .describe(
      "Year to report on. Omit it to use the most recent year with orders in your company.",
    ),
  reportTitle: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe("Title for the report. Defaults to 'Yearly Sales Report'."),
});

export const startSalesReportOutputSchema = z.object({
  runId: z.string(),
  status: z.literal("processing"),
  year: z.number().int(),
  reportTitle: z.string(),
  note: z.string(),
});

export const getReportStatusInputSchema = z.object({
  runId: z.string().min(1).describe("The run ID returned by start_sales_report."),
});

export const reportSummarySchema = z.object({
  year: z.number().int(),
  totalOrders: z.number().int(),
  totalRevenue: z.number(),
  byMonth: z.array(
    z.object({ month: z.string(), orders: z.number().int(), revenue: z.number() }),
  ),
  byProduct: z.array(
    z.object({
      productId: z.string(),
      name: z.string(),
      units: z.number(),
      revenue: z.number(),
    }),
  ),
  byCustomer: z.array(
    z.object({
      customerId: z.string(),
      name: z.string(),
      orders: z.number().int(),
      revenue: z.number(),
    }),
  ),
  generatedAt: z.string(),
});

export const getReportStatusOutputSchema = z.object({
  runId: z.string(),
  status: z.enum([
    "not_found",
    "processing",
    "awaiting_approval",
    "published",
    "refused",
    "failed",
  ]),
  finished: z.boolean(),
  currentStep: z.string(),
  error: z.string().nullable(),
  refusalReason: z.string().nullable(),
  summary: reportSummarySchema.nullable(),
  note: z.string(),
});

export const approveReportInputSchema = z.object({
  runId: z.string().min(1).describe("The run ID returned by start_sales_report to approve."),
});

export const approveReportOutputSchema = z.object({
  runId: z.string(),
  status: z.literal("approval_sent"),
  note: z.string(),
});

function formatReportSummary(summary: z.infer<typeof reportSummarySchema>): string[] {
  const lines = [
    `Report for ${summary.year}: ${summary.totalOrders} order(s), revenue ${summary.totalRevenue.toFixed(2)}.`,
  ];
  if (summary.byMonth.length > 0) {
    lines.push("By month:");
    for (const month of summary.byMonth) {
      lines.push(`- ${month.month}: ${month.orders} order(s), ${month.revenue.toFixed(2)}`);
    }
  }
  if (summary.byProduct.length > 0) {
    lines.push("Top products:");
    for (const product of summary.byProduct.slice(0, 5)) {
      lines.push(
        `- ${product.name} (${product.productId}): ${product.units} unit(s), ${product.revenue.toFixed(2)}`,
      );
    }
  }
  if (summary.byCustomer.length > 0) {
    lines.push("Top customers:");
    for (const customer of summary.byCustomer.slice(0, 5)) {
      lines.push(
        `- ${customer.name} (${customer.customerId}): ${customer.orders} order(s), ${customer.revenue.toFixed(2)}`,
      );
    }
  }
  return lines;
}

function getUserState(ctx: TenantContext): UserStateStub {
  // The object name comes only from the verified company and user IDs.
  // No tool input can choose or change it.
  const id = env.USER_STATE.idFromName(tenantObjectName(ctx));
  return env.USER_STATE.get(id) as unknown as UserStateStub;
}

async function enforceWriteRateLimit(ctx: TenantContext) {
  try {
    const limit = await getUserState(ctx).checkRateLimit();
    if (limit.allowed) return null;
    return toolError(
      `RATE_LIMITED: You have reached the limit of ${WRITE_LIMIT_PER_MINUTE} write calls per minute for this user. ` +
        `Try again in ${limit.retryAfterSeconds} second(s), at ${new Date(limit.resetAt).toISOString()}. ` +
        "Retrying sooner will not work; wait until then before calling another write tool.",
    );
  } catch (error) {
    return toolError(
      `Could not check the write rate limit: ${error instanceof Error ? error.message : String(error)}. Try again shortly.`,
    );
  }
}

function draftTotal(draft: DraftOrder): number {
  const total = draft.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return Math.round(total * 100) / 100;
}

function draftView(draft: DraftOrder): z.infer<typeof draftSchema> {
  return {
    draftId: draft.draftId,
    customerId: draft.customerId,
    items: draft.items,
    total: draftTotal(draft),
    updatedAt: draft.updatedAt,
  };
}

export function createServer(ctx: TenantContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-13", version: "0.1.0" },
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

  // Serve skills through the MCP Skills extension (skills/list, skills/get, resources/read).
  // A fresh extension per request keeps the skill list and content bound to this tenant,
  // and every skill response carries cacheScope: "private".
  const skills = new SkillsExtension({
    source: createSkillSource(ctx),
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
  skills.attach(server);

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
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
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

  const lookupProductInputSchema = z.object({
    productId: z.string().min(1).describe("Product ID to look up."),
  });

  const lookupProductOutputSchema = z.object({
    productId: z.string(),
    name: z.string(),
    listPrice: z.number(),
  });

  const lookupCustomerInputSchema = z.object({
    customerId: z.string().min(1).describe("Customer ID to look up."),
  });

  const lookupCustomerOutputSchema = z.object({
    customerId: z.string(),
    name: z.string(),
  });

  server.registerTool(
    "lookup_product",
    {
      title: "Look up a product",
      description:
        "Look up one product by ID in the signed-in user's company. Returns the product ID, name and list price. Use this to get a valid product ID before adding an item to a draft. Does not change data.",
      inputSchema: lookupProductInputSchema,
      outputSchema: lookupProductOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const product = await lookupProduct(ctx, input.productId);
        if (!product) {
          return { content: [{ type: "text", text: `Product ${input.productId} not found for your company.` }], structuredContent: null };
        }
        const text = `Product: ${product.name} (${product.productId})\nList price: ${product.listPrice}`;
        return { content: [{ type: "text", text }], structuredContent: product };
      } catch (error) {
        return toolError(
          `Could not look up product: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "lookup_customer",
    {
      title: "Look up a customer",
      description:
        "Look up one customer by ID in the signed-in user's company. Returns the customer ID and name. Use this to get a valid customer ID before submitting a draft order. Does not change data.",
      inputSchema: lookupCustomerInputSchema,
      outputSchema: lookupCustomerOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const customer = await lookupCustomer(ctx, input.customerId);
        if (!customer) {
          return { content: [{ type: "text", text: `Customer ${input.customerId} not found for your company.` }], structuredContent: null };
        }
        const text = `Customer: ${customer.name} (${customer.customerId})`;
        return { content: [{ type: "text", text }], structuredContent: customer };
      } catch (error) {
        return toolError(
          `Could not look up customer: ${error instanceof Error ? error.message : String(error)}.`,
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
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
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

        assertDatabaseConfigured(env.HYPERDRIVE?.connectionString);
        const rows = await withTenant(ctx, env.HYPERDRIVE.connectionString, (client) =>
          query<{ settings: unknown }>(
            client,
            "SELECT settings FROM public.company_settings WHERE org_id = $1 LIMIT 1",
            [ctx.orgId],
          ),
        );

        const raw = rows[0]?.settings;
        const parsed = raw
          ? typeof raw === "string"
            ? (JSON.parse(raw) as unknown)
            : raw
          : {};
        const settings = companySettingsSchema.parse(parsed);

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
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: update_company_settings requires the admin role in your company.",
        );
      }
      try {
        const { settings } = input;
        assertDatabaseConfigured(env.HYPERDRIVE?.connectionString);
        await withTenant(ctx, env.HYPERDRIVE.connectionString, async (client) => {
          await query(
            client,
            "INSERT INTO public.company_settings (org_id, settings, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (org_id) DO UPDATE SET settings = excluded.settings, updated_at = now()",
            [ctx.orgId, JSON.stringify(settings)],
          );
        });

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
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return toolError(
          "403 Forbidden: update_company_playbook requires the admin role in your company.",
        );
      }
      try {
        const { settings } = input;
        assertDatabaseConfigured(env.HYPERDRIVE?.connectionString);
        await withTenant(ctx, env.HYPERDRIVE.connectionString, async (client) => {
          await query(
            client,
            "INSERT INTO public.company_settings (org_id, settings, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (org_id) DO UPDATE SET settings = excluded.settings, updated_at = now()",
            [ctx.orgId, JSON.stringify(settings)],
          );
        });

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
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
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
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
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

  server.registerTool(
    "add_to_draft",
    {
      title: "Add a product to your draft order",
      description:
        "Add a product to your personal draft order, which is remembered between tool calls and messages. Pass customerId on the first call (or to change the customer) and productId with a quantity. The draft expires after 24 hours untouched. Use view_draft to review it and submit_draft to place the order. Does not create an order yet.",
      inputSchema: addToDraftInputSchema,
      outputSchema: addToDraftOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      try {
        const state = getUserState(ctx);
        await state.expireStaleDraft();
        const existingDraft = await state.getDraft();

        let customerId = existingDraft?.customerId ?? null;
        if (input.customerId) {
          const customer = await lookupCustomer(ctx, input.customerId);
          if (!customer) {
            return toolError(
              `Customer ${input.customerId} was not found for your company. Use a customer ID from your company's orders and try again.`,
            );
          }
          customerId = customer.customerId;
        }

        const product = await lookupProduct(ctx, input.productId);
        if (!product) {
          return toolError(
            `Product ${input.productId} was not found for your company. Use find_products or answer_business_question with question product_catalog to find a valid product ID.`,
          );
        }

        const now = Date.now();
        const draft: DraftOrder = existingDraft
          ? {
              ...existingDraft,
              customerId,
              items: existingDraft.items.map((item) => ({ ...item })),
              updatedAt: now,
            }
          : { draftId: crypto.randomUUID(), customerId, items: [], updatedAt: now };

        const existingItem = draft.items.find((item) => item.productId === product.productId);
        if (existingItem) {
          if (existingItem.quantity + input.quantity > 100) {
            return toolError(
              `Adding ${input.quantity} would put ${product.productId} over the maximum quantity of 100 per line. Change the quantity or submit the draft first.`,
            );
          }
          existingItem.quantity += input.quantity;
          existingItem.name = product.name;
          existingItem.unitPrice = product.listPrice;
        } else {
          if (draft.items.length >= 50) {
            return toolError(
              "A draft can hold at most 50 order lines. Submit or clear this draft before adding more.",
            );
          }
          draft.items.push({
            productId: product.productId,
            name: product.name,
            unitPrice: product.listPrice,
            quantity: input.quantity,
          });
        }

        await state.setDraft(draft);
        const view = draftView(draft);
        const customerNote = view.customerId
          ? `Customer: ${view.customerId}.`
          : "No customer set yet: pass customerId on your next add_to_draft call before submitting.";
        return {
          content: [
            {
              type: "text",
              text: `Added ${input.quantity} x ${product.name} (${product.productId}) to your draft. Draft total: ${view.total}. ${customerNote}`,
            },
          ],
          structuredContent: {
            draft: view,
            note: "Draft saved in your UserState Durable Object; it persists across calls and expires after 24 hours untouched.",
          },
        };
      } catch (error) {
        return toolError(
          `Could not add to draft: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View your draft order",
      description:
        "Show your current draft order: customer, line items with prices, and total. Does not change data.",
      inputSchema: viewDraftInputSchema,
      outputSchema: viewDraftOutputSchema,
      annotations: readOnly,
    },
    async () => {
      try {
        const state = getUserState(ctx);
        await state.expireStaleDraft();
        const draft = await state.getDraft();
        if (!draft || draft.items.length === 0) {
          return {
            content: [
              { type: "text", text: "No draft order yet. Use add_to_draft to start one." },
            ],
            structuredContent: {
              draft: null,
              note: "No draft order found for this user.",
            },
          };
        }
        const view = draftView(draft);
        const customerText = view.customerId
          ? `Customer: ${view.customerId}`
          : "Customer: not set yet";
        const lines = view.items
          .map(
            (item) =>
              `- ${item.quantity} x ${item.name} (${item.productId}) at ${item.unitPrice} each`,
          )
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `Draft order ${view.draftId}\n${customerText}\n${lines}\nTotal: ${view.total}`,
            },
          ],
          structuredContent: {
            draft: view,
            note: "Draft read from your UserState Durable Object.",
          },
        };
      } catch (error) {
        return toolError(
          `Could not view draft: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear your draft order",
      description:
        "Delete your current draft order from your personal state. Placed orders are not affected. Use this to start over or abandon a draft.",
      inputSchema: clearDraftInputSchema,
      outputSchema: clearDraftOutputSchema,
      annotations: { ...writeTool, destructiveHint: true, idempotentHint: true },
    },
    async () => {
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      try {
        await getUserState(ctx).clearDraft();
        return {
          content: [{ type: "text", text: "Draft cleared." }],
          structuredContent: { note: "Draft cleared from your UserState Durable Object." },
        };
      } catch (error) {
        return toolError(
          `Could not clear draft: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit your draft order",
      description:
        "Turn your draft order into a real order for your company using the same transaction as create_order, then clear the draft. The draft must have a customer and at least one item. Retrying a submit that already saved returns the same order instead of creating a duplicate.",
      inputSchema: submitDraftInputSchema,
      outputSchema: submitDraftOutputSchema,
      annotations: { ...writeTool, idempotentHint: true },
    },
    async () => {
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      try {
        const state = getUserState(ctx);
        await state.expireStaleDraft();
        const draft = await state.getDraft();
        if (!draft || draft.items.length === 0) {
          return toolError(
            "No draft order to submit. Use add_to_draft to add a customer and at least one product first.",
          );
        }
        if (!draft.customerId) {
          return toolError(
            "The draft has no customer yet. Call add_to_draft with a customerId, then submit again.",
          );
        }
        const invalidItem = draft.items.find(
          (item) =>
            !item.productId ||
            !Number.isInteger(item.quantity) ||
            item.quantity < 1 ||
            item.quantity > 100,
        );
        if (invalidItem) {
          return toolError(
            `The draft has an invalid line item for ${invalidItem.productId || "an unknown product"}. Clear the draft and add the items again.`,
          );
        }

        const result = await createOrder(ctx, {
          customerId: draft.customerId,
          items: draft.items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
          })),
          // The draft id doubles as the order id, making a retry idempotent.
          orderId: draft.draftId,
        });

        // Clear only after the order is saved. If clearing fails, a retry
        // returns the already-saved order and clears the draft then.
        await state.clearDraft();

        return {
          content: [
            {
              type: "text",
              text: `Order ${result.orderId} created from your draft. Total: ${result.total}. The draft has been cleared. ${result.note}`,
            },
          ],
          structuredContent: {
            orderId: result.orderId,
            total: result.total,
            note: result.note,
          },
        };
      } catch (error) {
        return toolError(
          `Could not submit draft: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );


  server.registerTool(
    "start_sales_report",
    {
      title: "Start sales report",
      description:
        "Start a background Cloudflare Workflow that builds a year-end sales report from the signed-in user's company data. The Workflow reads a year of orders from Neon in pages, computes totals by month, product and customer, saves the report, and then waits for an admin's approval before publishing it. The tool returns the run ID immediately; use get_report_status to follow progress. The company comes from the verified token; no company or user ID is accepted from the caller.",
      inputSchema: startSalesReportInputSchema,
      outputSchema: startSalesReportOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      try {
        const connectionString = env.HYPERDRIVE?.connectionString;
        if (!connectionString) {
          return toolError("The sales database is not configured for this Worker.");
        }

        // Resolve the report year inside the tenant transaction. When no year
        // is supplied, use the most recent year that has orders for this company.
        const resolvedYear = await withTenant(ctx, connectionString, async (client) => {
          if (input.year) return input.year;
          const rows = await query<{ year: number | null }>(
            client,
            `select extract(year from max(o.order_date))::int as year
             from orders o
             where o.org_id = $1`,
            [ctx.orgId],
          );
          return rows[0]?.year ?? null;
        });
        if (!resolvedYear) {
          return toolError(
            "No orders found for your company yet, so there is no year to report on. Add or import orders first, or pass an explicit year.",
          );
        }

        const reportTitle = input.reportTitle ?? "Yearly Sales Report";
        const runId = `report-${crypto.randomUUID()}`;
        const envelope = tenantEnvelope(ctx, runId);

        await withTenant(ctx, connectionString, (client) =>
          query(
            client,
            `insert into reports (org_id, run_id, user_id, report_title, report_year, status, current_step)
             values ($1, $2, $3, $4, $5, 'processing', 'starting')`,
            [ctx.orgId, runId, ctx.userId, reportTitle, resolvedYear],
          ),
        );

        try {
          await env.REPORT_WORKFLOW.create({
            id: runId,
            params: {
              ...envelope,
              reportTitle,
              year: resolvedYear,
            },
          });
        } catch (error) {
          const reason = `Could not start report Workflow: ${error instanceof Error ? error.message : String(error)}`;
          await withTenant(ctx, connectionString, (client) =>
            query(
              client,
              `update reports
               set status = 'failed', current_step = 'failed', error = $3, updated_at = now()
               where org_id = $1 and run_id = $2`,
              [ctx.orgId, runId, reason.slice(0, 300)],
            ),
          );
          throw new Error(reason);
        }

        return {
          content: [
            {
              type: "text",
              text: `Report run ${runId} started for ${resolvedYear}. Use get_report_status with this run ID to follow progress; an admin then approves it with approve_report.`,
            },
          ],
          structuredContent: {
            runId,
            status: "processing",
            year: resolvedYear,
            reportTitle,
            note: "The Workflow is running in the background. It waits for an admin's approval after the report is built.",
          },
        };
      } catch (error) {
        return toolError(
          `Could not start sales report: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get report status",
      description:
        "Report the status of one of the signed-in user's background sales report runs: the current Workflow step, any error or refusal reason, and, when the report has been built, the short summary (totals by month, product and customer). Returns status reasons and next steps when a run failed or was refused. Does not change data.",
      inputSchema: getReportStatusInputSchema,
      outputSchema: getReportStatusOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const connectionString = env.HYPERDRIVE?.connectionString;
        if (!connectionString) {
          return toolError("The sales database is not configured for this Worker.");
        }

        const row = await withTenant(ctx, connectionString, async (client) => {
          const rows = await query<{
            status: string;
            current_step: string;
            error: string | null;
            refusal_reason: string | null;
            summary: unknown;
          }>(
            client,
            `select status, current_step, error, refusal_reason, summary
             from reports
             where org_id = $1 and run_id = $2 and user_id = $3`,
            [ctx.orgId, input.runId, ctx.userId],
          );
          return rows[0] ?? null;
        });

        if (!row) {
          const notFound: z.infer<typeof getReportStatusOutputSchema> = {
            runId: input.runId,
            status: "not_found",
            finished: false,
            currentStep: "",
            error: null,
            refusalReason: null,
            summary: null,
            note: "No report run with that ID belongs to your account.",
          };
          return {
            content: [
              { type: "text", text: `No report run found with ID ${input.runId} for your account.` },
            ],
            structuredContent: notFound,
          };
        }

        let status = row.status as
          | "processing"
          | "awaiting_approval"
          | "published"
          | "refused"
          | "failed";
        let currentStep = row.current_step;
        let error = row.error;

        // The Workflow platform can stop a run before its own code records a
        // failure (for example after all retries are used up). Reconcile the
        // stored status with the live instance so the model sees the error.
        if (status === "processing" || status === "awaiting_approval") {
          try {
            const instance = await env.REPORT_WORKFLOW.get(input.runId);
            const instanceStatus = await instance.status();
            if (instanceStatus.status === "errored") {
              status = "failed";
              currentStep = "failed";
              error = instanceStatus.error?.message ?? "The Workflow instance failed.";
            }
          } catch {
            // Keep the stored status if the instance cannot be inspected.
          }
        }

        const finished = status === "published" || status === "refused" || status === "failed";
        const parsedSummary = row.summary ? reportSummarySchema.safeParse(row.summary) : null;
        const summary = parsedSummary?.success ? parsedSummary.data : null;

        const lines = [
          `Report run ${input.runId}: ${status}. Current step: ${currentStep}.`,
        ];
        if (error) lines.push(`Error: ${error}`);
        if (row.refusal_reason) lines.push(`Refused: ${row.refusal_reason}`);
        if (summary) lines.push(...formatReportSummary(summary));
        if (status === "processing") {
          lines.push("The Workflow is still running in the background; check again shortly.");
        } else if (status === "awaiting_approval") {
          lines.push(
            "The report is built and waiting for an admin of the company to call approve_report with this run ID.",
          );
        } else if (status === "published") {
          lines.push("The report was approved and published.");
        } else if (status === "refused") {
          lines.push("The report was not published. Start a new report if you still need one.");
        } else if (status === "failed") {
          lines.push("The run failed. Check the error above, then start a new report.");
        }

        const note =
          status === "processing"
            ? "The Workflow is still processing."
            : status === "awaiting_approval"
              ? "Waiting for an admin's approval."
              : status === "published"
                ? "Report published."
                : status === "refused"
                  ? "Report refused; not published."
                  : "Report run failed.";

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            runId: input.runId,
            status,
            finished,
            currentStep,
            error,
            refusalReason: row.refusal_reason,
            summary,
            note,
          },
        };
      } catch (error) {
        return toolError(
          `Could not check report status: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve one of your company's finished sales report runs so its final publish step can run. Only an admin of the company may approve; the approver comes from the verified token, never from tool input. The tool checks that the run belongs to your company and is waiting for approval, sends the approval event to that Workflow instance, and the publish step then re-checks in the database that the approver is still an admin and the run's starter is still a member before publishing.",
      inputSchema: approveReportInputSchema,
      outputSchema: approveReportOutputSchema,
      annotations: writeTool,
    },
    async (input) => {
      const limited = await enforceWriteRateLimit(ctx);
      if (limited) return limited;
      try {
        // Re-check current membership and role right before sending the event,
        // because rights may have changed since the request began.
        const current = await resolveTenant(ctx.orgId, ctx.userId);
        if (!current || current.role !== "admin") {
          return toolError(
            "Only an admin of this company may approve a sales report. Ask a company admin to approve this run.",
          );
        }

        const connectionString = env.HYPERDRIVE?.connectionString;
        if (!connectionString) {
          return toolError("The sales database is not configured for this Worker.");
        }

        const run = await withTenant(ctx, connectionString, async (client) => {
          const rows = await query<{ status: string; user_id: string; run_id: string }>(
            client,
            `select run_id, user_id, status from reports
             where org_id = $1 and run_id = $2`,
            [ctx.orgId, input.runId],
          );
          return rows[0] ?? null;
        });
        if (!run) {
          return toolError(
            `No report run found with ID ${input.runId} in your company. Check the run ID with get_report_status.`,
          );
        }
        if (run.status !== "awaiting_approval") {
          const guidance =
            run.status === "processing"
              ? "The report is still being built. Check get_report_status again shortly, then approve it once it is waiting for approval."
              : run.status === "published"
                ? "The report is already published."
                : run.status === "refused"
                  ? "The run was already refused. Start a new report if you still need one."
                  : "The run has failed. Start a new report if you still need one.";
          return toolError(
            `Report run ${input.runId} is not waiting for approval (status: ${run.status}). ${guidance}`,
          );
        }

        try {
          const instance = await env.REPORT_WORKFLOW.get(input.runId);
          await instance.sendEvent({
            type: REPORT_APPROVAL_EVENT,
            payload: { orgId: ctx.orgId, approvedBy: ctx.userId },
          });
        } catch (error) {
          const reason = `Could not send approval event: ${error instanceof Error ? error.message : String(error)}`;
          await withTenant(ctx, connectionString, (client) =>
            query(
              client,
              `update reports
               set status = 'failed', current_step = 'failed', error = $3, updated_at = now()
               where org_id = $1 and run_id = $2 and status = 'awaiting_approval'`,
              [ctx.orgId, input.runId, reason.slice(0, 300)],
            ),
          );
          throw new Error(reason);
        }

        return {
          content: [
            {
              type: "text",
              text: `Approval sent for report run ${input.runId}. The publish step will re-check your admin role and the starter's membership, then publish. Use get_report_status to see the result.`,
            },
          ],
          structuredContent: {
            runId: input.runId,
            status: "approval_sent",
            note: "The publish step re-checks authority in the database before publishing.",
          },
        };
      } catch (error) {
        return toolError(
          `Could not approve report: ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    },
  );
  return server;
}
