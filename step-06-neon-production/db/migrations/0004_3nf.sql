-- Third normal form: category_name in products depends on the category, not on
-- the product key, so categories get their own table. unit_price is copied onto
-- each order line on purpose: a sale's price must not change with the catalog.
create table categories (
  org_id text not null,
  category_id text not null,
  name text not null,
  constraint categories_pkey primary key (org_id, category_id),
  constraint categories_name_key unique (org_id, name),
  constraint categories_name_check check (length(name) > 0)
);

create table order_items (
  org_id text not null,
  order_id text not null,
  product_id text not null,
  unit_price numeric(10, 2) not null,
  quantity integer not null,
  constraint order_items_pkey primary key (org_id, order_id, product_id),
  constraint order_items_order_fkey foreign key (org_id, order_id)
    references orders (org_id, order_id),
  constraint order_items_product_fkey foreign key (org_id, product_id)
    references products (org_id, product_id),
  constraint order_items_price_check check (unit_price >= 0),
  constraint order_items_quantity_check check (quantity > 0)
);

insert into categories (org_id, category_id, name)
select distinct on (org_id, category_name)
       org_id,
       regexp_replace(lower(category_name), '[^a-z0-9]+', '-', 'g'),
       category_name
from products
order by org_id, category_name;

alter table products add column category_id text;

update products p
set category_id = c.category_id
from categories c
where c.org_id = p.org_id and c.name = p.category_name;

alter table products alter column category_id set not null;
alter table products add constraint products_category_fkey foreign key (org_id, category_id)
  references categories (org_id, category_id);
alter table products drop column category_name;

insert into order_items (org_id, order_id, product_id, unit_price, quantity)
select s2.org_id, s2.order_id, p.product_id, max(s1.unit_price), s2.quantity
from sales_2nf s2
join products p on p.org_id = s2.org_id and p.name = s2.product_name
join sales_1nf s1 on s1.org_id = s2.org_id and s1.order_id = s2.order_id
                  and s1.product_name = s2.product_name
group by s2.org_id, s2.order_id, p.product_id, s2.quantity;

drop table sales_2nf;
drop table sales_1nf;
