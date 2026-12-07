import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { RESOURCE_URL } from "./auth";

export const identitySchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role: z.enum(["member", "admin"]),
});

export type Identity = z.infer<typeof identitySchema>;
export type AccessTokenClaims = Record<string, unknown>;

async function firstOrganizationId(userId: string): Promise<string | undefined> {
  const row = await env.AUTH_DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId;
}

export async function resolveIdentity(claims: AccessTokenClaims): Promise<Identity | undefined> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  if (!userId) return undefined;

  const tokenOrgId = typeof claims.orgId === "string" ? claims.orgId : undefined;
  const orgId = tokenOrgId ?? (await firstOrganizationId(userId));
  if (!orgId) return undefined;

  const membership = await env.AUTH_DB.prepare(
    "SELECT m.role AS role FROM member m INNER JOIN user u ON u.id = m.userId WHERE m.userId = ? AND m.organizationId = ?",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!membership) return undefined;

  const role = membership.role === "owner" || membership.role === "admin" ? "admin" : "member";
  return identitySchema.parse({ userId, orgId, role });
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
