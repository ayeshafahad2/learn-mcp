import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { env } from "cloudflare:workers";
import { fetchClientMetadataResource } from "./cimd-transport";

const AUTH_BASE_URL = env.BETTER_AUTH_URL.replace(/\/$/, "");
export const RESOURCE_URL = `${AUTH_BASE_URL}/mcp`;
export const MCP_SCOPES = ["openid", "profile", "offline_access", "mcp:sales"] as const;

async function firstOrganizationId(userId: string): Promise<string | undefined> {
  const row = await env.AUTH_DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId;
}

export const auth = betterAuth({
  baseURL: AUTH_BASE_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: env.AUTH_DB,
  emailAndPassword: { enabled: true },
  disabledPaths: ["/token"],
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: RESOURCE_URL,
      // Give people up to an hour on the sign-in and consent pages. A signed
      // OAuth query (and the code it leads to) otherwise expires after 10 minutes.
      codeExpiresIn: 3600,
      scopes: [...MCP_SCOPES],
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
      clientRegistrationDefaultScopes: [...MCP_SCOPES],
      refreshTokenReuseInterval: 0,
      customAccessTokenClaims: async ({ user }) => {
        if (!user) return {};
        const orgId = await firstOrganizationId(user.id);
        return orgId ? { orgId } : {};
      },
    }),
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
    organization(),
  ],
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          if (await firstOrganizationId(user.id)) return;
          await auth.api.createOrganization({
            body: {
              name: `${user.name || "My"} workspace`,
              slug: `personal-${user.id}`,
              userId: user.id,
            },
          });
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const orgId = await firstOrganizationId(session.userId);
          return orgId ? { data: { ...session, activeOrganizationId: orgId } } : undefined;
        },
      },
    },
  },
});
