import { McpServer, ProtocolError, ProtocolErrorCode, type CallToolResult } from "@modelcontextprotocol/server";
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
import { REPORT_APPROVAL_EVENT, REPORT_CONFIRMATION_EVENT } from "./workflow";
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
  endYear: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .optional()
    .describe(
      "End year for a multi-year report (inclusive). When set, the report covers [year .. endYear] rather than a single calendar year. Required for reports spanning more than a year.",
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
    "input_required",
    "cancelled",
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

// Wire shapes for the MCP Tasks extension (io.modelcontextprotocol/tasks).
// SDK v2 does not model task results as tool results yet, so tasks/get and
// create-task results are validated against schemas written from the
// extension's 2026-07-28 specification.
const taskInputRequestSchema = z.looseObject({
  method: z.string(),
  params: z.record(z.string(), z.unknown()),
});

const createTaskResultSchema = z.object({
  resultType: z.literal("task"),
  taskId: z.string(),
  status: z.enum(["working", "input_required"]),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().int().nullable(),
  pollIntervalMs: z.number().int().optional(),
  statusMessage: z.string().optional(),
  inputRequests: z.record(z.string(), taskInputRequestSchema).optional(),
});

// registerTool's callback type only accepts CallToolResult or
// InputRequiredResult, but a Tasks extension tool returns resultType "task".
// tools/call results are loose objects, so attach empty content (the SDK
// requires it) and cast at this boundary.
function taskCreatedResult(
  result: z.infer<typeof createTaskResultSchema>,
): CallToolResult {
  return { content: [], ...result } as unknown as CallToolResult;
}

const taskBaseShape = {
  taskId: z.string(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().int().nullable(),
  pollIntervalMs: z.number().int().optional(),
  statusMessage: z.string().optional(),
};

const getTaskResultSchema = z.union([
  z.object({
    resultType: z.literal("complete"),
    ...taskBaseShape,
    status: z.literal("working"),
  }),
  z.object({
    resultType: z.literal("complete"),
    ...taskBaseShape,
    status: z.literal("input_required"),
    inputRequests: z.record(z.string(), taskInputRequestSchema),
  }),
  z.object({
    resultType: z.literal("complete"),
    ...taskBaseShape,
    status: z.literal("completed"),
    result: z.record(z.string(), z.unknown()),
  }),
  z.object({
    resultType: z.literal("complete"),
    ...taskBaseShape,
    status: z.literal("failed"),
    error: z.object({
      code: z.number().int(),
      message: z.string(),
      data: z.unknown().optional(),
    }),
  }),
  z.object({
    resultType: z.literal("complete"),
    ...taskBaseShape,
    status: z.literal("cancelled"),
  }),
]);

// The SDK lifts the retry field `inputResponses` out of request params onto
// ctx.mcpReq.inputResponses before a handler runs, so params holds only taskId.
const taskUpdateParamsSchema = z.object({
  taskId: z.string(),
});

// One entry of inputResponses for the confirmation elicitation we requested.
const confirmationResponseSchema = z.looseObject({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.unknown()).optional(),
});

const taskAckResultSchema = z.object({
  resultType: z.literal("complete"),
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
    { name: "learn-mcp-step-14", version: "0.1.0" },
    {
      capabilities: {
        resources: { listChanged: true },
        prompts: { listChanged: true },
        extensions: {
          "io.modelcontextprotocol/tasks": {},
        },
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

  ;(server.registerResource as any)(
    "task-status",
    "ui://task-status",
    {
      name: "Task Status Widget",
      description: "Shows the status and result of a long-running task",
      mimeType: "text/html",
    },
    async () => ({
      contents: [
        {
          uri: "ui://task-status",
          mimeType: "text/html",
          text: `<!-- TaskStatus widget will be rendered by the client -->`,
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
        "Return sales totals for the signed-in user's company, grouped by month, product or customer, with a total revenue figure. Omit the year to use the most recent year with orders for the company. Does not change data.",
      inputSchema: getSalesSummaryInputSchema,
      outputSchema: getSalesSummaryOutputSchema,
      annotations: readOnly,
    },
    async (input) => {
      try {
        const result = await getSalesSummary(ctx, input);
        const text =
          `Sales summary for your company, grouped by ${input.groupBy ?? "month"} (year ${result.year}):\n${formatRows(result.rows)}\nTotal revenue: ${result.totalRevenue}\n${result.note}`;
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
      let companyName = ctx.orgId;
      try {
        const row = await env.AUTH_DB.prepare("SELECT name FROM organization WHERE id = ?")
          .bind(ctx.orgId)
          .first<{ name: string }>();
        if (row?.name) companyName = row.name;
      } catch {
        // Fall back to the org ID if the name cannot be read.
      }
      return {
        content: [
          {
            type: "text",
            text: `Your company: ${companyName} (id: ${ctx.orgId}, tier: ${ctx.tier})`,
          },
        ],
        structuredContent: {
          companies: [{ orgId: ctx.orgId, name: companyName, tier: ctx.tier }],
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
        "Start a background Cloudflare Workflow that builds a sales report from the signed-in user's company data. The Workflow reads orders from Neon in pages, computes totals by month, product and customer, saves the report, and then waits for an admin's approval before publishing it. If endYear is provided, the report covers [year .. endYear] and the task will pause for user confirmation before proceeding (to avoid unexpected costs for very large reports). The tool returns a task handle immediately; use tasks/get to track progress. The company comes from the verified token; no company or user ID is accepted from the caller.",
      inputSchema: startSalesReportInputSchema,
      // No outputSchema: this tool returns a CreateTaskResult (task handle) instead.
      // The SDK v2 wraps bare shapes; we register without outputSchema and emit
      // our own resultType:"task" CreateTaskResult from the handler.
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

        // Persist the report row so a retry upserts the same run. A multi-year
        // report starts as input_required so tasks/get shows the confirmation
        // prompt until tasks/update accepts or declines it.
        const initialStatus = input.endYear !== undefined ? "input_required" : "processing";
        const initialStep = input.endYear !== undefined ? "awaiting_confirmation" : "starting";
        await withTenant(ctx, connectionString, (client) =>
          query(
            client,
            `insert into reports (org_id, run_id, user_id, report_title, report_year, status, current_step)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [ctx.orgId, runId, ctx.userId, reportTitle, resolvedYear, initialStatus, initialStep],
          ),
        );

        // Build the Workflow params including optional endYear.
        const workflowParams = {
          ...envelope,
          reportTitle,
          year: resolvedYear,
          ...(input.endYear !== undefined ? { endYear: input.endYear } : {}),
        };

        try {
          await env.REPORT_WORKFLOW.create({
            id: runId,
            params: workflowParams,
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

        // If this is a multi-year report (endYear provided), we need to pause
        // and ask the user to confirm before the Workflow proceeds. We set the
        // task status to input_required with an elicitation form so the client
        // can show a confirmation UI.
        if (input.endYear !== undefined) {
          return taskCreatedResult({
            resultType: "task",
            taskId: runId,
            status: "input_required",
            createdAt: new Date().toISOString(),
            lastUpdatedAt: new Date().toISOString(),
            ttlMs: 600000, // 10 minutes
            pollIntervalMs: 5000,
            inputRequests: {
              confirmation: {
                method: "elicitation/create",
                params: {
                  mode: "form",
                  message: `This report covers ${resolvedYear} - ${input.endYear}, spanning ${input.endYear - resolvedYear + 1} year(s). Confirm to proceed?`,
                  requestedSchema: {
                    type: "object",
                    properties: {
                      confirmed: { type: "boolean" },
                    },
                    required: ["confirmed"],
                  },
                },
              },
            },
          });
        }

        // Single-year report: return the task handle immediately, the Workflow
        // runs in the background. The client can poll tasks/get for progress.
        return taskCreatedResult({
          resultType: "task",
          taskId: runId,
          status: "working",
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
          ttlMs: 86400000, // 24 hours
          pollIntervalMs: 15000,
        });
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
            cancellation_reason: string | null;
            summary: unknown;
          }>(
            client,
            `select status, current_step, error, refusal_reason, cancellation_reason, summary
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
          | "input_required"
          | "awaiting_approval"
          | "published"
          | "refused"
          | "failed"
          | "cancelled";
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

        const finished =
          status === "published" ||
          status === "refused" ||
          status === "failed" ||
          status === "cancelled";
        const parsedSummary = row.summary ? reportSummarySchema.safeParse(row.summary) : null;
        const summary = parsedSummary?.success ? parsedSummary.data : null;

        const lines = [
          `Report run ${input.runId}: ${status}. Current step: ${currentStep}.`,
        ];
        if (error) lines.push(`Error: ${error}`);
        if (row.refusal_reason) lines.push(`Refused: ${row.refusal_reason}`);
        if (row.cancellation_reason) lines.push(`Cancelled: ${row.cancellation_reason}`);
        if (summary) lines.push(...formatReportSummary(summary));
        if (status === "processing") {
          lines.push("The Workflow is still running in the background; check again shortly.");
        } else if (status === "input_required") {
          lines.push(
            "This multi-year report is waiting for your confirmation before the Workflow reads any orders.",
          );
        } else if (status === "awaiting_approval") {
          lines.push(
            "The report is built and waiting for an admin of the company to call approve_report with this run ID.",
          );
        } else if (status === "published") {
          lines.push("The report was approved and published.");
        } else if (status === "refused") {
          lines.push("The report was not published. Start a new report if you still need one.");
        } else if (status === "cancelled") {
          lines.push("The report was cancelled. Start a new report if you still need one.");
        } else if (status === "failed") {
          lines.push("The run failed. Check the error above, then start a new report.");
        }

        const note =
          status === "processing"
            ? "The Workflow is still processing."
            : status === "input_required"
              ? "Waiting for the user to confirm the multi-year report."
              : status === "awaiting_approval"
                ? "Waiting for an admin's approval."
                : status === "published"
                  ? "Report published."
                  : status === "refused"
                    ? "Report refused; not published."
                    : status === "cancelled"
                      ? "Report cancelled."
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
              : run.status === "input_required"
                ? "The multi-year report is waiting for the user's confirmation before it is built."
                : run.status === "published"
                  ? "The report is already published."
                  : run.status === "refused"
                    ? "The run was already refused. Start a new report if you still need one."
                    : run.status === "cancelled"
                      ? "The run was cancelled. Start a new report if you still need one."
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
  // Register Tasks extension handlers (tasks/get, tasks/update, tasks/cancel).
  // These are custom JSON-RPC methods introduced by the io.modelcontextprotocol/tasks
  // extension. They are not part of the core spec methods, but the SDK lifts
  // them through _customSchemaRequestMethods when the extension is declared.
  // We register them on the low-level protocol object with explicit params and
  // result schemas for the 2026-07-28 Tasks wire shapes.
  server.server.setRequestHandler(
    "tasks/get",
    { params: z.object({ taskId: z.string() }), result: getTaskResultSchema },
    async (params): Promise<z.infer<typeof getTaskResultSchema>> => {
      const { taskId } = params;
      // Look up the report row from the database to get the current status.
      const connectionString = env.HYPERDRIVE?.connectionString;
      if (!connectionString) {
        throw new Error("The sales database is not configured for this Worker.");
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
           where org_id = $1 and run_id = $2`,
          [ctx.orgId, taskId],
        );
        return rows[0] ?? null;
      });

      // Also check the live Workflow instance status.
      let liveStatus: { status: string } | null = null;
      let liveError: string | null = null;
      try {
        const instance = await env.REPORT_WORKFLOW.get(taskId);
        const instStatus = await instance.status();
        liveStatus = { status: instStatus.status };
        liveError = instStatus.error?.message ?? null;
      } catch {
        // If the instance can't be inspected, keep the stored status.
      }

      // A task in another company (or one that never existed) is refused with
      // the same error, so the caller learns nothing about other tenants.
      if (!row) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Reconcile: if the live instance is errored, override stored status.
      let status =
        row.status as
          | "processing"
          | "awaiting_approval"
          | "published"
          | "refused"
          | "failed"
          | "input_required"
          | "cancelled";
      let currentStep = row.current_step;
      let error = row.error;
      let refusalReason = row.refusal_reason;
      let summary: z.infer<typeof reportSummarySchema> | null = null;

      if (liveStatus?.status === "errored") {
        status = "failed";
        currentStep = "failed";
        error = liveError ?? "The Workflow instance failed.";
        refusalReason = null;
      } else if (row.summary) {
        const parsed = reportSummarySchema.safeParse(row.summary);
        if (parsed.success) summary = parsed.data;
      }

      const base = {
        resultType: "complete" as const,
        taskId,
        createdAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        ttlMs: 600000,
        pollIntervalMs: 15000,
      };

      // Map the stored report status to a DetailedTask status per the Tasks
      // extension (2026-07-28): working, input_required, completed, failed or
      // cancelled, with the status-specific fields each variant requires.
      switch (status) {
        case "processing":
        case "awaiting_approval":
          return {
            ...base,
            status: "working",
            ...(currentStep ? { statusMessage: currentStep } : {}),
          };
        case "input_required":
          return {
            ...base,
            status: "input_required",
            inputRequests: {
              confirmation: {
                method: "elicitation/create",
                params: {
                  mode: "form",
                  message: "This report requires confirmation. Confirm to proceed?",
                  requestedSchema: {
                    type: "object",
                    properties: { confirmed: { type: "boolean" } },
                    required: ["confirmed"],
                  },
                },
              },
            },
          };
        case "published":
          return {
            ...base,
            status: "completed",
            result: summary
              ? {
                  content: [
                    {
                      type: "text",
                      text: formatReportSummary(summary).join("\n"),
                    },
                  ],
                  structuredContent: summary,
                  isError: false,
                }
              : {
                  content: [
                    {
                      type: "text",
                      text: "The report was published, but no summary was saved.",
                    },
                  ],
                  isError: false,
                },
          };
        case "cancelled":
          return { ...base, status: "cancelled" };
        case "failed":
          return {
            ...base,
            status: "failed",
            error: { code: -32603, message: error ?? "The run failed." },
          };
        case "refused":
          return {
            ...base,
            status: "failed",
            error: {
              code: -32603,
              message: refusalReason ?? error ?? "The report was refused.",
            },
          };
        default:
          return {
            ...base,
            status: "failed",
            error: { code: -32603, message: error ?? "Unknown error." },
          };
      }
    },
  );

  server.server.setRequestHandler(
    "tasks/update",
    { params: taskUpdateParamsSchema, result: taskAckResultSchema },
    async (params, requestCtx) => {
      const { taskId } = params;

      // Ownership check: verify the caller belongs to the task's company and
      // owns it or has an allowed role (admin/owner), per practice Q15.
      const connectionString = env.HYPERDRIVE?.connectionString;
      if (!connectionString) {
        throw new Error("The sales database is not configured for this Worker.");
      }

      // Look up the report to verify ownership and current status.
      const row = await withTenant(ctx, connectionString, async (client) => {
        const rows = await query<{
          status: string;
          user_id: string;
          org_id: string;
          current_step: string;
        }>(
          client,
          `select status, user_id, org_id, current_step from reports where run_id = $1`,
          [taskId],
        );
        return rows[0] ?? null;
      });

      if (!row) {
        // Task not found; return identical error to a missing task (no existence leak).
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Check that the caller is a member of the same company.
      if (row.org_id !== ctx.orgId) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Check that the caller is the original user or has an allowed role.
      const callerIsStarter = row.user_id === ctx.userId;
      // Also allow admins/owners to manage tasks in their company.
      const membership = await env.AUTH_DB.prepare(
        "SELECT role FROM member WHERE userId = ? AND organizationId = ?",
      )
        .bind(ctx.userId, ctx.orgId)
        .first<{ role: string }>();
      const callerIsAdminOrOwner = membership?.role === "admin" || membership?.role === "owner";

      if (!callerIsStarter && !callerIsAdminOrOwner) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Handle input response for input_required tasks.
      // The inputResponses map key should match the outstanding inputRequest key.
      // Here we handle the "confirmation" key from the elicitation.
      if (row.status === "input_required") {
        const confirmation = confirmationResponseSchema.safeParse(
          requestCtx.mcpReq.inputResponses?.confirmation,
        );
        if (!confirmation.success) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            "Invalid params for tasks/update: inputResponses.confirmation is required",
          );
        }
        const confirmed = confirmation.data.action === "accept";

        if (confirmed) {
          // User accepted: move the Workflow forward. The Workflow itself
          // sets reading_orders on its next step and awaiting_approval later.
          await withTenant(ctx, connectionString, async (client) => {
            await query(
              client,
              `update reports set status = 'processing', current_step = 'starting', updated_at = now() where run_id = $1 and org_id = $2 and status = 'input_required'`,
              [taskId, ctx.orgId],
            );
          });

          // Wake the Workflow waiting at the confirmation event.
          try {
            const instance = await env.REPORT_WORKFLOW.get(taskId);
            await instance.sendEvent({
              type: REPORT_CONFIRMATION_EVENT,
              payload: { confirmed: true },
            });
          } catch (error) {
            // If sending the event fails, mark the report as failed.
            await withTenant(ctx, connectionString, async (client) => {
              await query(
                client,
                `update reports set status = 'failed', current_step = 'failed', error = $3, updated_at = now() where run_id = $1 and org_id = $2`,
                [taskId, ctx.orgId, error instanceof Error ? error.message : String(error)],
              );
            });
          }
        } else {
          // User declined or cancelled: cancel the report.
          await withTenant(ctx, connectionString, async (client) => {
            await query(
              client,
              `update reports set status = 'cancelled', current_step = 'cancelled', cancellation_reason = 'User declined the multi-year report confirmation.', cancelled_at = now(), updated_at = now() where run_id = $1 and org_id = $2`,
              [taskId, ctx.orgId],
            );
          });

          try {
            const instance = await env.REPORT_WORKFLOW.get(taskId);
            await instance.terminate();
          } catch {
            // Ignore termination errors.
          }
        }
      }

      // Acknowledge the update (resultType: "complete" per spec).
      return { resultType: "complete" as const };
    },
  );

  server.server.setRequestHandler(
    "tasks/cancel",
    { params: z.object({ taskId: z.string() }), result: taskAckResultSchema },
    async (params) => {
      const { taskId } = params;

      // Ownership check: verify the caller belongs to the task's company and
      // owns it or has an allowed role (admin/owner), per practice Q15.
      const connectionString = env.HYPERDRIVE?.connectionString;
      if (!connectionString) {
        throw new Error("The sales database is not configured for this Worker.");
      }

      // Look up the report to verify ownership.
      const row = await withTenant(ctx, connectionString, async (client) => {
        const rows = await query<{
          status: string;
          user_id: string;
          org_id: string;
        }>(
          client,
          `select status, user_id, org_id from reports where run_id = $1`,
          [taskId],
        );
        return rows[0] ?? null;
      });

      if (!row) {
        // Task not found; return identical error to a missing task (no existence leak).
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Check that the caller is a member of the same company.
      if (row.org_id !== ctx.orgId) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Check that the caller is the original user or has an allowed role.
      const callerIsStarter = row.user_id === ctx.userId;
      const membership = await env.AUTH_DB.prepare(
        "SELECT role FROM member WHERE userId = ? AND organizationId = ?"
      )
        .bind(ctx.userId, ctx.orgId)
        .first<{ role: string }>();
      const callerIsAdminOrOwner = membership?.role === "admin" || membership?.role === "owner";

      if (!callerIsStarter && !callerIsAdminOrOwner) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");
      }

      // Terminate the Workflow instance behind the task.
      try {
        const instance = await env.REPORT_WORKFLOW.get(taskId);
        await instance.terminate();
      } catch {
        // If termination fails (e.g., instance already done), continue.
      }

      // Update the report status to cancelled unless it already finished.
      if (row.status !== "published" && row.status !== "refused" && row.status !== "failed" && row.status !== "cancelled") {
        await withTenant(ctx, connectionString, async (client) => {
          await query(
            client,
            `update reports set status = 'cancelled', current_step = 'cancelled', cancellation_reason = 'Task cancelled by user.', cancelled_at = now(), updated_at = now() where run_id = $1 and org_id = $2`,
            [taskId, ctx.orgId],
          );
        });
      }

      // Acknowledge the cancellation (resultType: "complete" per spec).
      return { resultType: "complete" as const };
    },
  );

  return server;
}
