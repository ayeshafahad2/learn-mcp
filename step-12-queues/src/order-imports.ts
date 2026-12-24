import { z } from "zod";

// Step 12 background order imports.
// The queue name includes the step number so later steps that copy this config
// never consume this step's messages.
export const IMPORT_QUEUE_NAME = "learn-mcp-step-12-order-imports";
export const IMPORT_DLQ_NAME = "learn-mcp-step-12-order-imports-dlq";

export const IMPORT_BATCH_SIZE = 50;
export const MAX_IMPORT_ROWS = 500;
export const MAX_IMPORT_CSV_CHARS = 100_000;

export const IMPORT_CSV_HEADER = "order_date,customer_id,product_id,quantity";
export const IMPORT_CSV_COLUMNS = [
  "order_date",
  "customer_id",
  "product_id",
  "quantity",
] as const;

// The step 7 tenant envelope is carried on every message. requestId is the
// import ID returned by bulk_import_orders.
export const OrderImportEnvelopeSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});

export const OrderImportRowMessageSchema = z.object({
  rowNumber: z.number().int().positive(),
  raw: z.string().min(1).max(10_000),
});

export const OrderImportMessageSchema = OrderImportEnvelopeSchema.extend({
  batchIndex: z.number().int().nonnegative(),
  rows: z.array(OrderImportRowMessageSchema).min(1).max(IMPORT_BATCH_SIZE),
});

export type OrderImportMessage = z.infer<typeof OrderImportMessageSchema>;

export type ParsedOrderImportRow = {
  orderDate: string;
  customerId: string;
  productId: string;
  quantity: number;
};

export type OrderRowValidation =
  | { ok: true; value: ParsedOrderImportRow }
  | { ok: false; reason: string };

export type CsvParseResult =
  | { ok: true; rows: Array<{ rowNumber: number; raw: string }> }
  | { ok: false; error: string };

// Small CSV line parser: supports quoted fields and doubled quotes, which is
// enough for IDs, dates and quantities while keeping the teaching code short.
export function splitCsvLine(line: string): string[] | null {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (inQuotes) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
      continue;
    }

    if (char === '"') {
      if (current.trim().length > 0) return null;
      current = "";
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  if (inQuotes) return null;
  fields.push(current.trim());
  return fields;
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function shorten(value: string, max = 60): string {
  const clean = value.replace(/[\r\n\t]+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

export function parseOrderImportCsv(csv: string): CsvParseResult {
  if (csv.length > MAX_IMPORT_CSV_CHARS) {
    return {
      ok: false,
      error: `CSV is too large (${csv.length} characters). The limit is ${MAX_IMPORT_CSV_CHARS} characters and ${MAX_IMPORT_ROWS} data rows per import. Split the file into smaller imports.`,
    };
  }

  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  if (nonEmpty.length === 0) {
    return {
      ok: false,
      error: `CSV is empty. Expected a header row: ${IMPORT_CSV_HEADER}.`,
    };
  }

  const header = splitCsvLine(nonEmpty[0]);
  const headerOk =
    header !== null &&
    header.length === IMPORT_CSV_COLUMNS.length &&
    IMPORT_CSV_COLUMNS.every((name, index) => header[index] === name);
  if (!headerOk) {
    return {
      ok: false,
      error: `Invalid CSV header. Expected "${IMPORT_CSV_HEADER}" (lowercase, in that exact order).`,
    };
  }

  const dataLines = nonEmpty.slice(1);
  if (dataLines.length === 0) {
    return { ok: false, error: "CSV has a header but no data rows." };
  }
  if (dataLines.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `CSV has ${dataLines.length} data rows; the limit is ${MAX_IMPORT_ROWS} per import. Split the file into smaller imports.`,
    };
  }

  return {
    ok: true,
    rows: dataLines.map((line, index) => ({ rowNumber: index + 1, raw: line })),
  };
}

export function parseOrderImportRow(raw: string): OrderRowValidation {
  const fields = splitCsvLine(raw);
  if (!fields) {
    return { ok: false, reason: "Row has unclosed or misplaced quotes." };
  }
  if (fields.length !== 4) {
    return {
      ok: false,
      reason: `Expected 4 columns (${IMPORT_CSV_HEADER}) but found ${fields.length}.`,
    };
  }

  const [orderDate, customerId, productId, quantityText] = fields;
  if (!isValidIsoDate(orderDate)) {
    return {
      ok: false,
      reason: `Invalid order_date "${shorten(orderDate, 40)}". Use YYYY-MM-DD with a real calendar date.`,
    };
  }
  if (!customerId) return { ok: false, reason: "customer_id is empty." };
  if (customerId.length > 100) {
    return { ok: false, reason: "customer_id is longer than 100 characters." };
  }
  if (!productId) return { ok: false, reason: "product_id is empty." };
  if (productId.length > 100) {
    return { ok: false, reason: "product_id is longer than 100 characters." };
  }
  if (!/^\d+$/.test(quantityText)) {
    return {
      ok: false,
      reason: `Invalid quantity "${shorten(quantityText, 40)}". Use a whole number from 1 to 10000.`,
    };
  }
  const quantity = Number(quantityText);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10_000) {
    return { ok: false, reason: "Quantity must be a whole number from 1 to 10000." };
  }

  return {
    ok: true,
    value: { orderDate, customerId, productId, quantity },
  };
}

// Deterministic order ID from the import ID and row number. A retried message
// tries the same ID, so the primary key stops a duplicate order being inserted.
export function importOrderId(importId: string, rowNumber: number): string {
  return `imp-${importId}-${rowNumber}`;
}
