const TEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "createdAt" date not null, "updatedAt" date not null);
CREATE TABLE IF NOT EXISTS "organization" ("id" text not null primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" date not null, "metadata" text);
CREATE TABLE IF NOT EXISTS "member" ("id" text not null primary key, "organizationId" text not null, "userId" text not null, "role" text not null, "createdAt" date not null);
`;

export async function ensureAuthTables(db: D1Database): Promise<void> {
  await db.exec(TEST_SCHEMA);
}
