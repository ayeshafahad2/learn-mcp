import { DatabaseSync } from "node:sqlite";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./src/cimd-transport";

export const auth = betterAuth({
  baseURL: "https://learn-mcp-step-08.agent-run.workers.dev",
  secret: "schema-generation-only",
  database: new DatabaseSync(":memory:"),
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: "https://learn-mcp-step-08.agent-run.workers.dev/mcp",
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    organization(),
  ],
});
