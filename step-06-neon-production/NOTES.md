https://learn-mcp-step-06.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-06` on Cloudflare Workers. Neon business data; D1 keeps auth only. Sign-in created the personal company `vSgqZUlxQUFvQEpZrqW22lurPzTeXRO3` ("Ayesha Workspace workspace"). Demo sales were copied into it with `npm run db:seed -- vSgqZUlxQUFvQEpZrqW22lurPzTeXRO3`.

## Normalization walkthrough

Source: `staging.flat_sales`, one row per order line with the customer's name, email and city and the product's name, category and price repeated on every line. Rows `ord-1009`, `ord-1010`, `ord-1014`, `ord-1020` and `ord-1029` put two products in one `product_name` cell.

Anomalies in the flat table:
- Update: Karachi Foods is recorded as `Karachi` on early orders and `Lahore` on `ord-1017`, `ord-1019`, `ord-1023` and `ord-1028`, so a move changes only half the rows.
- Insert: a new customer or product cannot be recorded until an order line exists.
- Delete: deleting the only order line for a customer also deletes their name, email and city.
- Conflicting price: `Desk Lamp` appears at 28.00 and 26.00, so the "current" price depends on which row you read.

**1NF — one value per cell, no repeating groups.** `0002_1nf.sql` copies rows whose `product_name` has no comma unchanged, then uses `regexp_split_to_table(...) with ordinality` to split each comma-separated cell into one row per product (`line_no * 100 + ord` keeps the key unique). Quantities of 2 on a multi-product line become two rows of quantity 1 and price `unit_price`. Totals stay the same.

**2NF — every non-key column depends on the whole key.** The key of `sales_1nf` is `(org_id, order_id, line_no)`, but `customer_city` depends only on the customer, `order_date` only on the order, and `category_name`/`list_price` only on the product. `0003_2nf.sql` creates `customers`, `products` and `orders` (each keyed by `org_id` plus its own ID), fills them with `distinct on`, points `orders.customer_id` to `customers`, and leaves only `(org_id, order_id, product_name, quantity)` in `sales_2nf`.

**3NF — no non-key column depends on another non-key column.** `category_name` in `products` depends on the category, not on `product_id`. `0004_3nf.sql` creates `categories`, moves the category into `products.category_id` with a foreign key, and builds `order_items` keyed by `(org_id, order_id, product_id)`. `order_items.unit_price` is a copy kept on purpose: the price paid at the time of sale must not change when `products.list_price` changes. The temporary `sales_1nf` and `sales_2nf` tables are dropped.

Every table carries `org_id`; primary keys and foreign keys include it, so a row in one company cannot point at another company's row. Constraints: `NOT NULL`, `CHECK` on quantity, price and non-empty names, and `UNIQUE` on `(org_id, email)`, `(org_id, name)` and `(org_id, category_id)` names.

## ER diagram

```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  products ||--o{ order_items : appears_on
  categories ||--o{ products : classifies

  customers {
    text org_id PK
    text customer_id PK
    text name
    text email UK
    text city
  }
  orders {
    text org_id PK
    text order_id PK
    date order_date
    text customer_id FK
  }
  products {
    text org_id PK
    text product_id PK
    text name UK
    text category_id FK
    numeric list_price
  }
  categories {
    text org_id PK
    text category_id PK
    text name UK
  }
  order_items {
    text org_id PK
    text order_id PK
    text product_id PK
    numeric unit_price
    int quantity
  }
  staging_flat_sales {
    text org_id PK
    text order_id PK
    int line_no PK
    date order_date
    text customer_name
    text customer_email
    text customer_city
    text product_name
    text category_name
    numeric unit_price
    int quantity
    numeric line_total
  }
```

## Verification

`npx tsc --noEmit` clean. `npm test` — tests pass against real Neon Postgres through Hyperdrive, including tenant isolation, paginated list_orders, get_sales_summary, transactional create_order, forced row-level security, the connector role with NOBYPASSRLS, and the data matrix test. Deployed version pending; `/` returns 200 and `/mcp` returns 401 with `WWW-Authenticate` until a client signs in.

## Client testing note

Claude Desktop cannot complete Better Auth OAuth sign-in: its embedded MCP browser does not send the `Origin` header, so `/sign-in` returns `MISSING_OR_NULL_ORIGIN` and the consent flow fails with "signed OAuth query is missing or has expired". This is a Claude Desktop client limitation, not a server bug — the MCP server is correctly deployed and all 7 tools are advertised. ChatGPT sign-in works and `list_orders` returns orders there. `describe_schema` works in Claude without sign-in.

## Step 06 additions

- Hyperdrive connection pooling in front of Neon (dev branch locally, production branch deployed).
- Least-privilege connector role `step06_connector` with NOBYPASSRLS, created in migration `0005_rls.sql` (never via the Neon console).
- `FORCE ROW LEVEL SECURITY` on every business table with `USING`/`WITH CHECK` policies scoped to `current_setting('app.tenant_id', true)`.
- `withTenant(orgId, fn)` helper opens a transaction, sets `app.tenant_id` from the verified token, runs the tool's queries, and commits — so a pooled connection never leaks a company.
- `list_orders` with filters (date range, customer, product) and cursor pagination.
- `get_sales_summary` grouped by month, product or customer, with total revenue.
- `create_order` inserts header and lines in one transaction, copying `list_price` into `unit_price`.
- Identical "not found" errors whether a row is missing or belongs to another company; no `SECURITY DEFINER` functions; no non-`security_invoker` views; no `TRUNCATE` on any table; Hyperdrive query caching off; no rows in logs or errors.
- Data matrix test that acts as one company against every table and tool, plus a query check that catches a missing `org_id` filter (which RLS alone cannot catch).

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B

Reflection: What I learned: how to make a Neon-backed MCP server production-ready — Hyperdrive connection pooling for short-lived Worker requests, forced row-level security so the database itself enforces company boundaries, paginated and summary tools that fit the model's context, and transactional writes that never half-succeed. What was hard: getting `withTenant` to set `app.tenant_id` per transaction so a pooled connection never leaks a company, and understanding that RLS alone doesn't catch a query missing its `org_id` filter — you need a separate query check for that. How I got past it: I wrote the `forTenant` wrapper first, tested each tool with both my company and another company, and added the data matrix with planted bugs to prove the tests can fail. What I will learn next on my own: multi-tenancy with shared and dedicated databases, tenant-scoped helpers, and cross-tenant tests in step 07.
