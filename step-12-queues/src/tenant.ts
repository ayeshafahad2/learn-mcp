import { env } from "cloudflare:workers";
import { z } from "zod";

export const TenantContextSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  role: z.enum(["member", "admin"]),
  tier: z.enum(["shared", "enterprise"]),
});

export type TenantContext = z.infer<typeof TenantContextSchema>;

export const TenantEnvelopeSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});

export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

function tierForOrg(orgId: string): "shared" | "enterprise" {
  // In a full deployment this is read from a tenants table.
  // For this step, tier is stored on the tenants table in Neon.
  return "shared";
}

export async function resolveTenant(
  orgId: string,
  userId: string,
): Promise<TenantContext | undefined> {
  // Re-check membership and role against the database on every request,
  // so a removed or demoted user loses access on the next call.
  const membership = await env.AUTH_DB.prepare(
    "SELECT m.role AS role FROM member m INNER JOIN user u ON u.id = m.userId WHERE m.userId = ? AND m.organizationId = ?",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!membership) return undefined;

  const role = membership.role === "owner" || membership.role === "admin" ? "admin" : "member";
  const tier = await tenantTier(orgId);

  return TenantContextSchema.parse({ orgId, userId, role, tier });
}

async function tenantTier(orgId: string): Promise<"shared" | "enterprise"> {
  // Read tier from the tenants table; default to shared if not found.
  try {
    const row = await env.AUTH_DB.prepare(
      "SELECT tier FROM tenants WHERE org_id = ? LIMIT 1",
    )
      .bind(orgId)
      .first<{ tier: string }>();
    if (row?.tier === "enterprise") return "enterprise";
  } catch {
    // Table may not exist yet; default to shared.
  }
  return "shared";
}

export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

export function tenantObjectName(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

export function tenantEnvelope(ctx: TenantContext, requestId: string): TenantEnvelope {
  return TenantEnvelopeSchema.parse({ orgId: ctx.orgId, userId: ctx.userId, requestId });
}

export function assertTenant(ctx: TenantContext): void {
  if (!ctx.orgId || !ctx.userId) {
    throw new Error("No tenant context: the caller is not a member of any company.");
  }
}
