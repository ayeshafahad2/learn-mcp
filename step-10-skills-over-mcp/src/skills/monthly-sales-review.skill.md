---
name: monthly-sales-review
description: Review monthly sales performance using sales data, orders, and summaries
---

# Monthly Sales Review

## Purpose
Review monthly sales performance for your company using Stockroom's sales data.

## Steps
1. Call `get_sales_summary` with `groupBy: "month"` and the year the user asks about (default 2025) to get monthly revenue totals.
2. Call `list_orders` with optional date range filters to see recent orders.
3. Call `get_sales_summary` with `groupBy: "product"` to see top products.
4. Call `get_sales_summary` with `groupBy: "customer"` to see best customers.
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
- `get_sales_summary` - Get sales totals grouped by month, product, or customer
- `list_orders` - Page through orders with optional date range, customer, or product filters
- `create_order` - Create a new order (admin only)
- `answer_business_question` - Answer fixed business questions like monthly_revenue, top_products, best_customers
