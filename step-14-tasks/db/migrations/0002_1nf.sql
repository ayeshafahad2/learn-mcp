-- First normal form: one value per cell. The comma-separated product cells are
-- split into one row per product; totals stay the same as in the spreadsheet.
create table sales_1nf (
  org_id text not null,
  order_id text not null,
  line_no integer not null,
  order_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  product_name text not null,
  category_name text not null,
  unit_price numeric(10, 2) not null,
  quantity integer not null,
  line_total numeric(12, 2) not null,
  constraint sales_1nf_pkey primary key (org_id, order_id, line_no),
  constraint sales_1nf_quantity_check check (quantity > 0)
);

insert into sales_1nf (
  org_id, order_id, line_no, order_date, customer_name, customer_email,
  customer_city, product_name, category_name, unit_price, quantity, line_total
)
select org_id, order_id, line_no, order_date, customer_name, customer_email,
       customer_city, product_name, category_name, unit_price, quantity, line_total
from staging.flat_sales
where position(',' in product_name) = 0;

insert into sales_1nf (
  org_id, order_id, line_no, order_date, customer_name, customer_email,
  customer_city, product_name, category_name, unit_price, quantity, line_total
)
select f.org_id,
       f.order_id,
       f.line_no * 100 + parts.ord,
       f.order_date,
       f.customer_name,
       f.customer_email,
       f.customer_city,
       btrim(parts.product) as product_name,
       f.category_name,
       f.unit_price,
       1,
       f.unit_price
from staging.flat_sales f
cross join lateral regexp_split_to_table(f.product_name, ',') with ordinality as parts(product, ord)
where position(',' in f.product_name) > 0;
