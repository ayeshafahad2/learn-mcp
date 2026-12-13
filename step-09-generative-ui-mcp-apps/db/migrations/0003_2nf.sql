-- Second normal form: no fact depends on only part of the composite key.
-- Customer details depend on the order's customer, product facts on the
-- product, and the order date on the order, so each moves to its own table.
create table customers (
  org_id text not null,
  customer_id text not null,
  name text not null,
  email text not null,
  city text not null,
  constraint customers_pkey primary key (org_id, customer_id),
  constraint customers_email_key unique (org_id, email),
  constraint customers_name_check check (length(name) > 0),
  constraint customers_city_check check (length(city) > 0)
);

create table products (
  org_id text not null,
  product_id text not null,
  name text not null,
  category_name text not null,
  list_price numeric(10, 2) not null,
  constraint products_pkey primary key (org_id, product_id),
  constraint products_name_key unique (org_id, name),
  constraint products_price_check check (list_price >= 0)
);

create table orders (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_id text not null,
  constraint orders_pkey primary key (org_id, order_id),
  constraint orders_customer_fkey foreign key (org_id, customer_id)
    references customers (org_id, customer_id)
);

create table sales_2nf (
  org_id text not null,
  order_id text not null,
  product_name text not null,
  quantity integer not null,
  constraint sales_2nf_pkey primary key (org_id, order_id, product_name),
  constraint sales_2nf_order_fkey foreign key (org_id, order_id)
    references orders (org_id, order_id),
  constraint sales_2nf_product_fkey foreign key (org_id, product_name)
    references products (org_id, name),
  constraint sales_2nf_quantity_check check (quantity > 0)
);

insert into customers (org_id, customer_id, name, email, city)
select distinct on (org_id, customer_email)
       org_id,
       regexp_replace(lower(customer_name), '[^a-z0-9]+', '-', 'g'),
       customer_name,
       customer_email,
       customer_city
from sales_1nf
order by org_id, customer_email, order_date desc, line_no desc;

insert into products (org_id, product_id, name, category_name, list_price)
select org_id, product_id, name, category_name, list_price
from (
  select distinct on (org_id, product_name)
         org_id,
         regexp_replace(lower(product_name), '[^a-z0-9]+', '-', 'g') as product_id,
         product_name as name,
         category_name,
         unit_price as list_price
  from sales_1nf
  order by org_id, product_name, unit_price desc
) as catalog;

insert into orders (org_id, order_id, order_date, customer_id)
select distinct on (org_id, order_id)
       org_id,
       order_id,
       order_date,
       regexp_replace(lower(customer_name), '[^a-z0-9]+', '-', 'g')
from sales_1nf
order by org_id, order_id;

insert into sales_2nf (org_id, order_id, product_name, quantity)
select org_id, order_id, product_name, sum(quantity)::integer
from sales_1nf
group by org_id, order_id, product_name;
