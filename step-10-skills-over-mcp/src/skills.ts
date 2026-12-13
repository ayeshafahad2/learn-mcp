import { env } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EXPECTED_DIMENSIONS = 1024;

type Embedder = (text: string) => Promise<number[]>;

let embedder: Embedder | undefined;

export function getEmbedder(): Embedder {
  if (embedder) return embedder;

  // Production: Workers AI through the AI binding
  if (!env.AI) {
    throw new Error("AI binding is not configured. Add it to wrangler.jsonc.");
  }
  embedder = async (text: string) => {
    const response = await env.AI.run(EMBEDDING_MODEL, { text });
    const data = response as { data?: number[][]; vector?: number[] };
    const vector = data.data?.[0] ?? data.vector;
    if (!vector || vector.length !== EXPECTED_DIMENSIONS) {
      throw new Error(
        `Embedding returned ${vector ? vector.length : 0} dimensions, expected ${EXPECTED_DIMENSIONS}. ` +
          "Check that the model is @cf/baai/bge-m3 (1,024 dimensions).",
      );
    }
    return vector;
  };
  return embedder;
}

export async function embed(text: string): Promise<number[]> {
  return getEmbedder()(text);
}

export async function embedMany(texts: string[]): Promise<number[][]> {
  const embedder = getEmbedder();
  const results: number[][] = [];
  for (const text of texts) {
    results.push(await embedder(text));
  }
  return results;
}

export function assertEmbeddingDimensions(vector: unknown[], context: string): void {
  if (!Array.isArray(vector) || vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(
      `${context}: expected ${EXPECTED_DIMENSIONS} dimensions, got ${
        Array.isArray(vector) ? vector.length : typeof vector
      }`,
    );
  }
}

export { EXPECTED_DIMENSIONS, EMBEDDING_MODEL };

export interface SkillInfo {
  name: string;
  description: string;
  mimeType: string;
  uri: string;
}

const SKILL_CONTENT: Record<string, string> = {
  "monthly-sales-review": `# Monthly Sales Review

## Purpose
Review monthly sales performance for your company using Stockroom's sales data.

## Steps
1. Call \`get_sales_summary\` with \`groupBy: "month"\` and the current year to get monthly revenue totals.
2. Call \`list_orders\` with optional date range filters to see recent orders.
3. Call \`get_sales_summary\` with \`groupBy: "product"\` to see top products.
4. Call \`get_sales_summary\` with \`groupBy: "customer"\` to see best customers.
5. Compare this month's revenue to last month's.
6. Write a summary with revenue, top products, best customers, order count, and recommendations.

## Output Format
Return a concise summary with:
- Total revenue for the month
- Total orders count
- Top 3 products by revenue
- Top 3 customers by revenue
- Month-over-month comparison
- Recommendations for next month

## Available Tools
- \`get_sales_summary\` - Get sales totals grouped by month, product, or customer
- \`list_orders\` - Page through orders with optional date range, customer, or product filters
- \`create_order\` - Create a new order (admin only)
- \`answer_business_question\` - Answer fixed business questions like monthly_revenue, top_products, best_customers
`,
};

export function listSkills(ctx: TenantContext): SkillInfo[] {
  const skills: SkillInfo[] = [
    {
      name: "monthly-sales-review",
      description: "Review monthly sales performance using sales data, orders, and summaries",
      mimeType: "text/markdown",
      uri: "skill://monthly-sales-review",
    },
  ];

  // Add company-specific skill - always listed for every company
  skills.push({
    name: "company-playbook",
    description: "Your company's sales playbook with targets, terms and sign-off rules",
    mimeType: "text/markdown",
    uri: "skill://company-playbook",
  });

  return skills;
}

export async function getSkill(ctx: TenantContext, name: string) {
  if (name === "company-playbook") {
    return await getCompanyPlaybook(ctx);
  }

  const content = SKILL_CONTENT[name];
  if (!content) return null;

  return {
    uri: `skill://${name}`,
    mimeType: "text/markdown",
    text: content,
  };
}

async function getCompanyPlaybook(ctx: TenantContext) {
  try {
    const row = await env.AUTH_DB.prepare(
      "SELECT settings FROM company_settings WHERE org_id = ? LIMIT 1"
    ).bind(ctx.orgId).first<{ settings: string }>();

    const settings = row ? JSON.parse(row.settings) : {
      currency: "USD",
      fiscalYearStart: 1,
      salesThreshold: 10000,
    };

    const content = `# Company Playbook

## Company Settings
- Currency: ${settings.currency}
- Fiscal Year Start: Month ${settings.fiscalYearStart}
- Sales Threshold: ${settings.salesThreshold} ${settings.currency}

## Sales Process
1. Review monthly sales using get_sales_summary
2. Check order volume with list_orders
3. Compare against sales threshold of ${settings.salesThreshold} ${settings.currency}
4. Follow up with top customers
5. Document any exceptions
`;

    return {
      uri: "skill://company-playbook",
      mimeType: "text/markdown",
      text: content,
    };
  } catch {
    return null;
  }
}
