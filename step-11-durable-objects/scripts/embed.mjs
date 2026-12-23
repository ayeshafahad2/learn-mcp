import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

function loadDevVars() {
  try {
    for (const line of readFileSync(resolve(".dev.vars"), "utf8").split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
    }
  } catch {
    // A deployment environment supplies DATABASE_URL directly.
  }
}

loadDevVars();

const connectionString = process.env.DATABASE_URL;
const workersAiToken = process.env.WORKERS_AI_API_TOKEN;

if (!connectionString) {
  throw new Error("Set DATABASE_URL in .dev.vars or the environment before running embed.");
}
if (!workersAiToken) {
  throw new Error("Set WORKERS_AI_API_TOKEN in a git-ignored file before running embed.");
}

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EXPECTED_DIMENSIONS = 1024;

async function embedText(text) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${EMBEDDING_MODEL}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${workersAiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    },
  );
  const data = await response.json();
  if (!data.success) {
    throw new Error(`Workers AI error: ${JSON.stringify(data.errors)}`);
  }
  const vector = data.result?.data?.[0] ?? data.result?.vector;
  if (!vector || vector.length !== EXPECTED_DIMENSIONS) {
    throw new Error(
      `Embedding returned ${vector ? vector.length : 0} dimensions, expected ${EXPECTED_DIMENSIONS}`,
    );
  }
  return vector;
}

function splitIntoPassages(content) {
  const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
  return lines.map((content, index) => ({ line: index + 1, content: content.trim() }));
}

const companies = [
  {
    orgId: "org-company-a",
    name: "Company A (Shared)",
    tier: "shared",
    documents: [
      {
        documentId: "discounts.md",
        name: "Discount Policy",
        content: `1. New customers receive a 10% discount on their first order.
2. Returning customers receive a 15% discount on orders over $500.
3. Bulk orders of 10+ items receive a 20% discount.
4. Discounts cannot be combined with other promotions.
5. Free shipping is available on orders over $1000.`,
      },
      {
        documentId: "returns.md",
        name: "Return Policy",
        content: `1. Items can be returned within 30 days of purchase.
2. Opened items can be returned within 14 days with a 15% restocking fee.
3. Defective items can be returned within 90 days for a full refund.
4. Returned items can be exchanged for store credit within 30 days.
5. Refunds are issued to the original payment method within 5-7 business days.`,
      },
      {
        documentId: "credit.md",
        name: "Credit Terms",
        content: `1. Payment terms are net 30 days from invoice date.
2. Late payments incur a 1.5% monthly interest charge.
3. Credit limits are reviewed annually based on payment history.
4. New customers start with a $5000 credit limit.
5. Exceeding the credit limit suspends new orders until payment is received.`,
      },
    ],
  },
  {
    orgId: "org-company-b",
    name: "Company B (Enterprise)",
    tier: "enterprise",
    documents: [
      {
        documentId: "discounts.md",
        name: "Discount Policy",
        content: `1. New customers receive a 5% discount on their first order.
2. Returning customers receive a 10% discount on orders over $1000.
3. Bulk orders of 20+ items receive a 15% discount.
4. Discounts cannot be combined with other promotions.
5. Free shipping is available on orders over $2000.`,
      },
      {
        documentId: "returns.md",
        name: "Return Policy",
        content: `1. Items can be returned within 60 days of purchase.
2. Opened items can be returned within 30 days with a 10% restocking fee.
3. Defective items can be returned within 180 days for a full refund.
4. Returned items can be exchanged for store credit within 60 days.
5. Refunds are issued to the original payment method within 3-5 business days.`,
      },
      {
        documentId: "credit.md",
        name: "Credit Terms",
        content: `1. Payment terms are net 45 days from invoice date.
2. Late payments incur a 1% monthly interest charge.
3. Credit limits are reviewed quarterly based on payment history.
4. New customers start with a $25000 credit limit.
5. Exceeding the credit limit requires manager approval for new orders.`,
      },
    ],
  },
];

async function main() {
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("Postgres client error:", error.message));

  try {
    await client.connect();

    // Ensure the tenants table has entries for both companies.
    for (const company of companies) {
      await client.query(
        `insert into tenants (org_id, name, tier) values ($1, $2, $3)
         on conflict (org_id) do update set name = excluded.name, tier = excluded.tier, updated_at = now()`,
        [company.orgId, company.name, company.tier],
      );

      // Ensure customers, products exist for the companies (needed for foreign keys and product search).
      await client.query(
        `insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, $4, $5)
         on conflict (org_id, customer_id) do nothing`,
        [company.orgId, `customer-${company.orgId}`, "Test Customer", `test-${company.orgId}@example.com`, "Test City"],
      );
      await client.query(
        `insert into categories (org_id, category_id, name) values ($1, $2, $3)
         on conflict (org_id, category_id) do nothing`,
        [company.orgId, `category-${company.orgId}`, "Test Category"],
      );
      await client.query(
        `insert into products (org_id, product_id, name, category_id, list_price, description, description_embedding) values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (org_id, product_id) do nothing`,
        [
          company.orgId,
          `product-${company.orgId}`,
          "Test Product",
          `category-${company.orgId}`,
          1000,
          "A general purpose test product for the catalog.",
          JSON.stringify(await embedText("A general purpose test product for the catalog.")),
        ],
      );
    }

    // Load policy documents and passages for each company.
    for (const company of companies) {
      for (const doc of company.documents) {
        // Replace any existing version.
        await client.query(
          `delete from policy_passages where org_id = $1 and document_id = $2`,
          [company.orgId, doc.documentId],
        );
        await client.query(
          `delete from policy_documents where org_id = $1 and document_id = $2`,
          [company.orgId, doc.documentId],
        );

        await client.query(
          `insert into policy_documents (org_id, document_id, name, created_at, updated_at)
           values ($1, $2, $3, now(), now())`,
          [company.orgId, doc.documentId, doc.name],
        );

        const passages = splitIntoPassages(doc.content);
        for (const passage of passages) {
          const vector = await embedText(passage.content);
          await client.query(
            `insert into policy_passages (org_id, document_id, line, content, embedding)
             values ($1, $2, $3, $4, $5)`,
            [company.orgId, doc.documentId, passage.line, passage.content, JSON.stringify(vector)],
          );
        }
        console.log(`Embedded ${doc.documentId} for ${company.orgId}: ${passages.length} passage(s).`);
      }
    }

    console.log("Embedding complete for both companies.");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
