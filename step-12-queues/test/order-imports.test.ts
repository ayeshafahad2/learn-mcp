import { describe, expect, it } from "vitest";
import {
  IMPORT_CSV_HEADER,
  MAX_IMPORT_ROWS,
  parseOrderImportCsv,
  parseOrderImportRow,
} from "../src/order-imports";

describe("CSV parsing for bulk_import_orders", () => {
  it("validates the exact header and numbers data rows from 1", () => {
    const parsed = parseOrderImportCsv(
      `${IMPORT_CSV_HEADER}\r\n2025-01-05,cust-1,prod-1,2\r\n2025-01-06,cust-2,prod-2,1\r\n`,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows).toEqual([
      { rowNumber: 1, raw: "2025-01-05,cust-1,prod-1,2" },
      { rowNumber: 2, raw: "2025-01-06,cust-2,prod-2,1" },
    ]);
  });

  it("rejects a wrong header, empty data, and too many rows", () => {
    expect(parseOrderImportCsv("date,customer,product,qty\n2025-01-05,c,p,1").ok).toBe(false);
    expect(parseOrderImportCsv(`${IMPORT_CSV_HEADER}\n`).ok).toBe(false);
    const tooMany = [
      IMPORT_CSV_HEADER,
      ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => "2025-01-05,cust-1,prod-1,1"),
    ].join("\n");
    const result = parseOrderImportCsv(tooMany);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("limit");
  });

  it("reports a row-level reason for bad data without failing the whole CSV", () => {
    expect(parseOrderImportRow("2025-02-30,cust-1,prod-1,2")).toMatchObject({ ok: false });
    expect(parseOrderImportRow("2025-02-01,,prod-1,2")).toMatchObject({ ok: false });
    expect(parseOrderImportRow("2025-02-01,cust-1,prod-1,0")).toMatchObject({ ok: false });
    expect(parseOrderImportRow("2025-02-01,cust-1,prod-1,two")).toMatchObject({ ok: false });
    expect(parseOrderImportRow("2025-02-01,cust-1,prod-1")).toMatchObject({ ok: false });
    expect(parseOrderImportRow("2025-02-01,cust-1,prod-1,2")).toEqual({
      ok: true,
      value: {
        orderDate: "2025-02-01",
        customerId: "cust-1",
        productId: "prod-1",
        quantity: 2,
      },
    });
  });

  it("handles quoted CSV fields", () => {
    expect(parseOrderImportRow('2025-02-01,"cust-1","prod-1",2')).toEqual({
      ok: true,
      value: {
        orderDate: "2025-02-01",
        customerId: "cust-1",
        productId: "prod-1",
        quantity: 2,
      },
    });
    expect(parseOrderImportRow('2025-02-01,"cust-1,prod-1,2')).toMatchObject({ ok: false });
  });
});
