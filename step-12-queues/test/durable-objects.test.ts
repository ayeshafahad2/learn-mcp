import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DRAFT_TTL_MS,
  WRITE_LIMIT_PER_MINUTE,
  type DraftOrder,
  type UserStateStub,
} from "../src/durable-objects";
import { tenantObjectName, type TenantContext } from "../src/tenant";
import { mcpHandler } from "../src/index";
import { ensureAuthTables } from "./setup";

const MCP_URL = "https://learn-mcp-step-12.agent-run.workers.dev/mcp";

type ToolResult = {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: ToolResult;
  error?: { code: number; message: string };
};

function tenant(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    orgId: `org-${crypto.randomUUID().slice(0, 8)}`,
    userId: `user-${crypto.randomUUID().slice(0, 8)}`,
    role: "member",
    tier: "shared",
    ...overrides,
  };
}

function stubFor(name: string): UserStateStub {
  return env.USER_STATE.get(env.USER_STATE.idFromName(name)) as unknown as UserStateStub;
}

function sampleDraft(updatedAt = Date.now()): DraftOrder {
  return {
    draftId: crypto.randomUUID(),
    customerId: "customer-1",
    items: [{ productId: "product-1", name: "Widget", unitPrice: 12.5, quantity: 2 }],
    updatedAt,
  };
}

function authInfo(who: TenantContext): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["openid", "mcp:sales"],
    extra: { identity: who },
  };
}

async function callTool(who: TenantContext, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const response = await mcpHandler.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        host: "learn-mcp-step-12.agent-run.workers.dev",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    { authInfo: authInfo(who) },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  const contentType = response.headers.get("content-type") ?? "";
  const body = await response.text();
  let message: JsonRpcResponse;
  if (contentType.includes("text/event-stream")) {
    const events = body
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    message = JSON.parse(events[events.length - 1]) as JsonRpcResponse;
  } else {
    message = JSON.parse(body) as JsonRpcResponse;
  }
  if (message.error) throw new Error(`${name}: ${message.error.message}`);
  return message.result ?? {};
}

function textOf(result: ToolResult): string {
  return result.content?.map((item) => item.text ?? "").join("\n") ?? "";
}

async function addMembership(who: TenantContext): Promise<void> {
  const now = new Date().toISOString();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
  )
    .bind(who.orgId, who.orgId, who.orgId, now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
  )
    .bind(who.userId, "Test User", `${who.userId}@example.com`, now, now)
    .run();
  await env.AUTH_DB.prepare(
    "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(`member-${who.orgId}-${who.userId}`, who.orgId, who.userId, who.role, now)
    .run();
}

describe("UserState Durable Object", () => {
  it("names each object from the tenant helper so the same user ID in two companies never shares one", async () => {
    const userId = "shared-user-id";
    const a = tenant({ orgId: "org-alpha", userId });
    const b = tenant({ orgId: "org-beta", userId });

    expect(tenantObjectName(a)).toBe("org:org-alpha:user:shared-user-id");
    expect(tenantObjectName(b)).toBe("org:org-beta:user:shared-user-id");
    expect(tenantObjectName(a)).not.toBe(tenantObjectName(b));

    const idA = env.USER_STATE.idFromName(tenantObjectName(a));
    const idB = env.USER_STATE.idFromName(tenantObjectName(b));
    expect(idA.toString()).not.toBe(idB.toString());

    const draft = sampleDraft();
    await stubFor(tenantObjectName(a)).setDraft(draft);
    expect(await stubFor(tenantObjectName(a)).getDraft()).toEqual(draft);
    expect(await stubFor(tenantObjectName(b)).getDraft()).toBeNull();
  });

  it("persists a draft across fresh stubs for the same object name", async () => {
    const name = `org:${crypto.randomUUID()}:user:persist`;
    const draft = sampleDraft();
    await stubFor(name).setDraft(draft);
    const freshStub = stubFor(name);
    expect(await freshStub.getDraft()).toEqual(draft);
  });

  it("allows only 20 write calls per minute from truly simultaneous calls", async () => {
    const stub = stubFor(`org:${crypto.randomUUID()}:user:burst`);
    const results = await Promise.all(
      Array.from({ length: WRITE_LIMIT_PER_MINUTE + 5 }, () => stub.checkRateLimit()),
    );
    const allowed = results.filter((result) => result.allowed);
    const denied = results.filter((result) => !result.allowed);
    expect(allowed).toHaveLength(WRITE_LIMIT_PER_MINUTE);
    expect(denied).toHaveLength(5);
    for (const result of denied) {
      expect(result.remaining).toBe(0);
      expect(result.retryAfterSeconds).toBeGreaterThan(0);
    }
  });

  it("sets a 24-hour alarm and clears only drafts left untouched for a day", async () => {
    const stub = stubFor(`org:${crypto.randomUUID()}:user:alarm`);
    const t0 = 1_800_000_000_000;
    const draft = sampleDraft(t0);
    await stub.setDraft(draft);
    expect(await stub.getAlarmAt()).toBe(t0 + DRAFT_TTL_MS);

    expect(await stub.expireStaleDraft(t0 + DRAFT_TTL_MS - 1)).toBe(false);
    expect(await stub.getDraft()).not.toBeNull();

    const t1 = t0 + 60_000;
    await stub.setDraft({ ...draft, updatedAt: t1 });
    expect(await stub.getAlarmAt()).toBe(t1 + DRAFT_TTL_MS);

    expect(await stub.expireStaleDraft(t1 + DRAFT_TTL_MS)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
    expect(await stub.getAlarmAt()).toBeNull();
  });
});

describe("draft and rate-limit tools", () => {
  beforeAll(async () => {
    await ensureAuthTables(env.AUTH_DB);
  });

  it("view_draft reads only the caller's object and never leaks across companies", async () => {
    const userId = `user-${crypto.randomUUID().slice(0, 8)}`;
    const a = tenant({ orgId: `org-a-${crypto.randomUUID().slice(0, 8)}`, userId });
    const b = tenant({ orgId: `org-b-${crypto.randomUUID().slice(0, 8)}`, userId });
    await addMembership(a);
    await addMembership(b);

    const draft = sampleDraft();
    await stubFor(tenantObjectName(a)).setDraft(draft);

    const viewA = await callTool(a, "view_draft");
    expect(viewA.isError).toBeUndefined();
    expect((viewA.structuredContent?.draft as { draftId?: string })?.draftId).toBe(draft.draftId);

    const viewB = await callTool(b, "view_draft");
    expect(viewB.isError).toBeUndefined();
    expect(viewB.structuredContent?.draft).toBeNull();
  });

  it("returns a recoverable RATE_LIMITED error when a user exceeds 20 write calls per minute", async () => {
    const who = tenant();
    await addMembership(who);

    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) {
      const ok = await callTool(who, "clear_draft");
      expect(ok.isError).toBeUndefined();
    }

    const blocked = await callTool(who, "clear_draft");
    expect(blocked.isError).toBe(true);
    const message = textOf(blocked);
    expect(message).toContain("RATE_LIMITED");
    expect(message).toContain("Try again in");
    expect(message).toContain("Retrying sooner will not work");
  });
});
