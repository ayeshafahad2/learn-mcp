import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-transport";
import { resolveIdentity } from "../src/identity";
import { ensureAuthTables } from "./setup";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("verified identity", () => {
  it("reads the user, company and current role from the database", async () => {
    await ensureAuthTables(env.AUTH_DB);
    const userId = `user-${crypto.randomUUID()}`;
    const orgId = `org-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await env.AUTH_DB.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)")
      .bind(userId, "Test User", `${userId}@example.com`, now, now).run();
    await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(orgId, "Test Co", orgId, now).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
      .bind(`member-${userId}`, orgId, userId, "admin", now).run();

    const identity = await resolveIdentity({ sub: userId, orgId });
    expect(identity).toMatchObject({ userId, orgId, role: "admin" });

    await env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?")
      .bind("member", userId, orgId).run();
    const demoted = await resolveIdentity({ sub: userId, orgId });
    expect(demoted?.role).toBe("member");

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?")
      .bind(userId, orgId).run();
    expect(await resolveIdentity({ sub: userId, orgId })).toBeUndefined();
  });

  it("falls back to the user's membership when the token has no orgId claim", async () => {
    await ensureAuthTables(env.AUTH_DB);
    const userId = `user-${crypto.randomUUID()}`;
    const orgId = `org-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await env.AUTH_DB.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)")
      .bind(userId, "No Claim", `${userId}@example.com`, now, now).run();
    await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
      .bind(orgId, "Claim Co", orgId, now).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
      .bind(`member-${userId}`, orgId, userId, "member", now).run();
    expect(await resolveIdentity({ sub: userId })).toMatchObject({ userId, orgId, role: "member" });
  });
});

describe("CIMD metadata transport", () => {
  const documentUrl = "https://chatgpt.com/oauth/client.json";

  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect`, async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status, headers: { location: "https://other.example/client.json" } })));
      await expect(fetchClientMetadataResource(documentUrl)).rejects.toThrow("redirects");
    });
  }

  it("lets a 304 Not Modified response through for revalidation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 304 })));
    const response = await fetchClientMetadataResource(documentUrl, { headers: { "if-none-match": '"abc"' } });
    expect(response.status).toBe(304);
  });

  it("returns a 200 document and uses redirect: manual", async () => {
    const mock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", mock);
    const response = await fetchClientMetadataResource(documentUrl);
    expect(response.status).toBe(200);
    expect(mock).toHaveBeenCalledWith(new URL(documentUrl), expect.objectContaining({ method: "GET", redirect: "manual" }));
  });

  it("refuses non-HTTPS URLs and private hosts", async () => {
    await expect(fetchClientMetadataResource("http://chatgpt.com/oauth/client.json")).rejects.toThrow("HTTPS");
    await expect(fetchClientMetadataResource("https://localhost/client.json")).rejects.toThrow("public host");
    await expect(fetchClientMetadataResource("https://127.0.0.1/client.json")).rejects.toThrow("public host");
  });
});
