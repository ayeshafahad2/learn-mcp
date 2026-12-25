-- The untidy spreadsheet Stockroom receives. One row per order line, with the
-- customer's and product's details copied onto every row. A few cells hold two
-- products, which is what first normal form will fix.
create schema if not exists staging;

create table staging.flat_sales (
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
  constraint flat_sales_pkey primary key (org_id, order_id, line_no),
  constraint flat_sales_quantity_check check (quantity > 0),
  constraint flat_sales_price_check check (unit_price >= 0)
);

insert into staging.flat_sales (
  org_id, order_id, line_no, order_date, customer_name, customer_email,
  customer_city, product_name, category_name, unit_price, quantity, line_total
) values
  ('org-demo-stockroom', 'ord-1001', 1, '2025-01-05', 'Karachi Foods', 'buy@karachifoods.example', 'Karachi', 'Laptop Stand', 'Workspace', 45.00, 2, 90.00),
  ('org-demo-stockroom', 'ord-1002', 1, '2025-01-18', 'Lahore Textiles', 'orders@lahoretextiles.example', 'Lahore', 'Notebook Set', 'Stationery', 12.00, 5, 60.00),
  ('org-demo-stockroom', 'ord-1003', 1, '2025-01-27', 'Islamabad Electronics', 'sales@islamabadelectronics.example', 'Islamabad', 'Thermal Printer', 'Equipment', 189.00, 1, 189.00),
  ('org-demo-stockroom', 'ord-1004', 1, '2025-02-04', 'Karachi Foods', 'buy@karachifoods.example', 'Karachi', 'USB-C Hub', 'Workspace', 32.50, 3, 97.50),
  ('org-demo-stockroom', 'ord-1005', 1, '2025-02-12', 'Rawalpindi Books', 'hello@rawalpindibooks.example', 'Rawalpindi', 'Notebook Set', 'Stationery', 12.00, 10, 120.00),
  ('org-demo-stockroom', 'ord-1006', 1, '2025-02-25', 'Multan Ceramics', 'orders@multanceramics.example', 'Multan', 'Shipping Boxes', 'Packaging', 8.50, 20, 170.00),
  ('org-demo-stockroom', 'ord-1007', 1, '2025-03-06', 'Lahore Textiles', 'orders@lahoretextiles.example', 'Lahore', 'Desk Lamp', 'Workspace', 28.00, 4, 112.00),
  ('org-demo-stockroom', 'ord-1008', 1, '2025-03-14', 'Islamabad Electronics', 'sales@islamabadelectronics.example', 'Islamabad', 'USB-C Hub', 'Workspace', 32.50, 2, 65.00),
  ('org-demo-stockroom', 'ord-1009', 1, '2025-03-21', 'Karachi Foods', 'buy@karachifoods.example', 'Karachi', 'Notebook Set, Pen Set', 'Stationery', 12.00, 2, 24.00),
  ('org-demo-stockroom', 'ord-1010', 1, '2025-03-29', 'Multan Ceramics', 'orders@multanceramics.example', 'Multan', 'Shipping Boxes, Packing Tape', 'Packaging', 8.50, 2, 17.00),
  ('org-demo-stockroom', 'ord-1011', 1, '2025-04-03', 'Karachi Foods', 'buy@karachifoods.example', 'Karachi', 'Thermal Printer', 'Equipment', 189.00, 1, 189.00),
  ('org-demo-stockroom', 'ord-1012', 1, '2025-04-17', 'Rawalpindi Books', 'hello@rawalpindibooks.example', 'Rawalpindi', 'Desk Lamp', 'Workspace', 28.00, 2, 56.00),
  ('org-demo-stockroom', 'ord-1013', 1, '2025-05-08', 'Lahore Textiles', 'orders@lahoretextiles.example', 'Lahore', 'Laptop Stand', 'Workspace', 45.00, 6, 270.00),
  ('org-demo-stockroom', 'ord-1014', 1, '2025-05-19', 'Islamabad Electronics', 'sales@islamabadelectronics.example', 'Islamabad', 'Notebook Set, Pen Set', 'Stationery', 12.00, 2, 24.00),
  ('org-demo-stockroom', 'ord-1015', 1, '2025-06-02', 'Karachi Foods', 'buy@karachifoods.example', 'Karachi', 'Desk Lamp', 'Workspace', 28.00, 3, 84.00),
  ('org-demo-stockroom', 'ord-1016', 1, '2025-06-23', 'Multan Ceramics', 'orders@multanceramics.example', 'Multan', 'Thermal Printer', 'Equipment', 189.00, 2, 378.00),
  ('org-demo-stockroom', 'ord-1017', 1, '2025-07-07', 'Karachi Foods', 'buy@karachifoods.example', 'Lahore', 'USB-C Hub', 'Workspace', 32.50, 4, 130.00),
  ('org-demo-stockroom', 'ord-1018', 1, '2025-07-16', 'Rawalpindi Books', 'hello@rawalpindibooks.example', 'Rawalpindi', 'Shipping Boxes', 'Packaging', 8.50, 15, 127.50),
  ('org-demo-stockroom', 'ord-1019', 1, '2025-08-04', 'Karachi Foods', 'buy@karachifoods.example', 'Lahore', 'Laptop Stand', 'Workspace', 45.00, 2, 90.00),
  ('org-demo-stockroom', 'ord-1020', 1, '2025-08-21', 'Lahore Textiles', 'orders@lahoretextiles.example', 'Lahore', 'Shipping Boxes, Packing Tape', 'Packaging', 8.50, 2, 17.00),
  ('org-demo-stockroom', 'ord-1021', 1, '2025-09-09', 'Islamabad Electronics', 'sales@islamabadelectronics.example', 'Islamabad', 'Thermal Printer', 'Equipment', 189.00, 1, 189.00),
  ('org-demo-stockroom', 'ord-1022', 1, '2025-09-26', 'Multan Ceramics', 'orders@multanceramics.example', 'Multan', 'Desk Lamp', 'Workspace', 26.00, 5, 130.00),
  ('org-demo-stockroom', 'ord-1023', 1, '2025-10-05', 'Karachi Foods', 'buy@karachifoods.example', 'Lahore', 'Notebook Set', 'Stationery', 12.00, 8, 96.00),
  ('org-demo-stockroom', 'ord-1024', 1, '2025-10-19', 'Rawalpindi Books', 'hello@rawalpindibooks.example', 'Rawalpindi', 'Thermal Printer', 'Equipment', 189.00, 1, 189.00),
  ('org-demo-stockroom', 'ord-1025', 1, '2025-11-03', 'Lahore Textiles', 'orders@lahoretextiles.example', 'Lahore', 'USB-C Hub', 'Workspace', 32.50, 7, 227.50),
  ('org-demo-stockroom', 'ord-1026', 1, '2025-11-14', 'Islamabad Electronics', 'sales@islamabadelectronics.example', 'Islamabad', 'Laptop Stand', 'Workspace', 45.00, 3, 135.00),
  ('org-demo-stockroom', 'ord-1027', 1, '2025-11-28', 'Sialkot Sports', 'team@sialkotsports.example', 'Sialkot', 'Laptop Stand', 'Workspace', 45.00, 1, 45.00),
  ('org-demo-stockroom', 'ord-1028', 1, '2025-12-06', 'Karachi Foods', 'buy@karachifoods.example', 'Lahore', 'Desk Lamp', 'Workspace', 26.00, 4, 104.00),
  ('org-demo-stockroom', 'ord-1029', 1, '2025-12-15', 'Multan Ceramics', 'orders@multanceramics.example', 'Multan', 'Notebook Set, Pen Set', 'Stationery', 12.00, 2, 24.00),
  ('org-demo-stockroom', 'ord-1030', 1, '2025-12-20', 'Rawalpindi Books', 'hello@rawalpindibooks.example', 'Rawalpindi', 'USB-C Hub', 'Workspace', 32.50, 2, 65.00),
  ('org-demo-stockroom', 'ord-1031', 1, '2025-12-27', 'Lahore Textiles', 'orders@lahoretextiles.example', 'Lahore', 'Thermal Printer', 'Equipment', 189.00, 2, 378.00);
