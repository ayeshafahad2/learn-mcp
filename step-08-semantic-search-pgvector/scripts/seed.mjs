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
if (!connectionString) {
  throw new Error("Set DATABASE_URL in .dev.vars or the environment before seeding.");
}

const orgId = process.argv[2] ?? process.env.SEED_ORG_ID;
if (!orgId || !/^[A-Za-z0-9_-]{1,100}$/.test(orgId)) {
  throw new Error("Usage: npm run db:seed -- <your-org-id>  (letters, digits, - and _ only)");
}

const demo = "org-demo-stockroom";
const statements = [
  [
    "flat sales rows",
    `insert into staging.flat_sales (
       org_id, order_id, line_no, order_date, customer_name, customer_email,
       customer_city, product_name, category_name, unit_price, quantity, line_total
     )
     select $1, order_id, line_no, order_date, customer_name, customer_email,
            customer_city, product_name, category_name, unit_price, quantity, line_total
     from staging.flat_sales where org_id = $2
     on conflict (org_id, order_id, line_no) do nothing`,
  ],
  [
    "customers",
    `insert into customers (org_id, customer_id, name, email, city)
     select $1, customer_id, name, email, city from customers where org_id = $2
     on conflict (org_id, customer_id) do nothing`,
  ],
  [
    "categories",
    `insert into categories (org_id, category_id, name)
     select $1, category_id, name from categories where org_id = $2
     on conflict (org_id, category_id) do nothing`,
  ],
  [
    "products",
    `insert into products (org_id, product_id, name, category_id, list_price)
     select $1, product_id, name, category_id, list_price from products where org_id = $2
     on conflict (org_id, product_id) do nothing`,
  ],
  [
    "orders",
    `insert into orders (org_id, order_id, order_date, customer_id)
     select $1, order_id, order_date, customer_id from orders where org_id = $2
     on conflict (org_id, order_id) do nothing`,
  ],
  [
    "order items",
    `insert into order_items (org_id, order_id, product_id, unit_price, quantity)
     select $1, order_id, product_id, unit_price, quantity from order_items where org_id = $2
     on conflict (org_id, order_id, product_id) do nothing`,
  ],
];

const client = new Client({ connectionString });
client.on("error", (error) => console.error("Postgres client error:", error.message));

try {
  await client.connect();
  await client.query("begin");
  for (const [label, sql] of statements) {
    const result = await client.query(sql, [orgId, demo]);
    console.log(`${label}: ${result.rowCount ?? 0} row(s) inserted`);
  }
  await client.query("commit");
  console.log(`Demo sales data is now available to ${orgId}.`);
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  await client.end();
}
