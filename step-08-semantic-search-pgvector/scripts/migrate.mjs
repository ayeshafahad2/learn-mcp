import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

function loadDevVars() {
  try {
    for (const line of readFileSync(resolve(".dev.vars"), "utf8").split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
    }
  } catch {
    // A deployment environment supplies DATABASE_URL directly.
  }
}

loadDevVars();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("Set DATABASE_URL in .dev.vars or the environment before running migrations.");
}

const client = new Client({ connectionString });
client.on("error", (error) => console.error("Postgres client error:", error.message));

try {
  await client.connect();
  await client.query(
    "create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );

  const directory = resolve("db/migrations");
  const files = readdirSync(directory).filter((file) => file.endsWith(".sql")).sort();
  let applied = 0;

  for (const file of files) {
    const already = await client.query("select 1 from public.schema_migrations where name = $1", [file]);
    if (already.rowCount) {
      console.log(`skip  ${file}`);
      continue;
    }
    const sql = readFileSync(resolve(directory, file), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into public.schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw new Error(`Migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    applied += 1;
    console.log(`apply ${file}`);
  }

  console.log(`${applied} migration(s) applied, ${files.length - applied} already recorded.`);
} finally {
  await client.end();
}
