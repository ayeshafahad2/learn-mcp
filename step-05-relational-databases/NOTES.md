https://learn-mcp-step-05.agent-run.workers.dev/mcp

Working preferences: I am on mobile data. Use the internet only for necessary work (deploy, database, client testing, push). Prefer local file reads and batched commands; ask before any network-heavy step.

Live server: `learn-mcp-step-05` on Cloudflare Workers. Neon business data; D1 keeps auth only. Sign-in created the personal company `vSgqZUlxQUFvQEpZrqW22lurPzTeXRO3` ("Ayesha Workspace workspace"). Demo sales were copied into it with `npm run db:seed -- vSgqZUlxQUFvQEpZrqW22lurPzTeXRO3`.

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

`npx tsc --noEmit` clean. `npm test` — 2 files, 20 tests passed against real Neon Postgres, including tenant isolation, the four read-only tools, the anomaly comparison and the admin role check. Deployed version `c7c8976d`; `/` returns 200 and `/mcp` returns 401 with `WWW-Authenticate` until a client signs in.

Practice: 1 C, 2 A, 3 D, 4 B, 5 A, 6 C, 7 B, 8 D, 9 A, 10 C

Reflection: What I learned: how to design and manage a real business database on Neon Postgres, split a flat spreadsheet into 3NF tables (customers, categories, products, orders, order_items), keep each company's rows separate with org_id, and expose the schema through read-only MCP tools with fixed parameterized queries. What was hard: getting the foreign keys with org_id right so no row can point at another company's data, and running migrations against a real Neon database on mobile data. How I got past it: I wrote the migration walkthrough and ER diagram first, tested each normal form one at a time, and verified tenant isolation with real queries. What I will learn next on my own: Hyperdrive, paginated and transactional tools, and row-level security in step 06.
