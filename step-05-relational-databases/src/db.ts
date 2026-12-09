import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";

export async function query<T extends QueryResultRow>(
  text: string,
  values: unknown[],
): Promise<T[]> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  client.on("error", (error) => {
    console.error("Neon Postgres client error:", error.message);
  });
  try {
    await client.connect();
    const result = await client.query<T>(text, values);
    return result.rows;
  } finally {
    await client.end();
  }
}
