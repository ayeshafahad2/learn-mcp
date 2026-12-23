import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";
import type { TenantContext } from "./tenant";

export function getClient(connectionString: string): Client {
  return new Client({ connectionString });
}

export async function query<T extends QueryResultRow>(
  client: Client,
  text: string,
  values: unknown[],
): Promise<T[]> {
  const result = await client.query<T>(text, values);
  return result.rows;
}

export async function withTenant<T>(
  ctx: TenantContext,
  connectionString: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = getClient(connectionString);
  let ending = false;
  client.on("error", (error) => {
    // pg-cloudflare reports an idle socket read being released during end().
    if (ending && error.message === "This socket has been closed.") return;
    console.error("Neon Postgres client error:", error.message);
  });
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("select set_config('app.tenant_id', $1, true)", [ctx.orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback errors; the connection is already lost.
    }
    throw error;
  } finally {
    ending = true;
    await client.end();
  }
}

export async function adminQuery<T extends QueryResultRow>(
  connectionString: string,
  text: string,
  values: unknown[],
): Promise<T[]> {
  const client = getClient(connectionString);
  let ending = false;
  client.on("error", (error) => {
    if (ending && error.message === "This socket has been closed.") return;
    console.error("Neon Postgres client error:", error.message);
  });
  try {
    await client.connect();
    const result = await client.query<T>(text, values);
    return result.rows;
  } finally {
    ending = true;
    await client.end();
  }
}

export function assertDatabaseConfigured(connectionString: string | undefined): void {
  if (!connectionString) {
    throw new Error("The sales database is not configured for this Worker.");
  }
}
