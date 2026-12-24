import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { RESOURCE_URL } from "./auth";
import { resolveTenant, TenantContextSchema } from "./tenant";

export const identitySchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role: z.enum(["member", "admin"]),
  tier: z.enum(["shared", "enterprise"]),
});

export type Identity = z.infer<typeof identitySchema>;
export type AccessTokenClaims = Record<string, unknown>;

export async function resolveIdentity(claims: AccessTokenClaims): Promise<Identity | undefined> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  if (!userId) return undefined;

  const tokenOrgId =
    typeof claims.orgId === "string" && claims.orgId.length > 0 ? claims.orgId : undefined;

  // Tokens without an orgId claim fall back to the user's earliest membership.
  let orgId = tokenOrgId;
  if (!orgId) {
    const row = await env.AUTH_DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
    )
      .bind(userId)
      .first<{ organizationId: string }>();
    orgId = row?.organizationId;
  }
  if (!orgId) return undefined;

  // Re-check membership, role and tier against the database on every request.
  const tenant = await resolveTenant(orgId, userId);
  if (!tenant) return undefined;

  return TenantContextSchema.parse(tenant);
}

export function toAuthInfo(
  request: Request,
  claims: AccessTokenClaims,
  identity: Identity,
): AuthInfo {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : authorization.startsWith("DPoP ")
      ? authorization.slice("DPoP ".length)
      : "";
  const clientId =
    (typeof claims.azp === "string" && claims.azp) ||
    (typeof claims.client_id === "string" && claims.client_id) ||
    "unknown";
  const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];

  return {
    token,
    clientId,
    scopes,
    ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
    resource: new URL(RESOURCE_URL),
    extra: { identity },
  };
}
