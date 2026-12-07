import { env, exports } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it } from "vitest";
import type { Identity } from "../src/identity";
import { mcpHandler } from "../src/index";
import { ensureAuthTables } from "./setup";

const MCP_URL = "https://learn-mcp-step-04.agent-run.workers.dev/mcp";

type TextContent = { type: string; text?: string };
type ToolResult = {
  content?: TextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: ToolResult & {
    tools?: ToolDefinition[];
    resources?: ResourceDefinition[];
    resourceTemplates?: ResourceTemplateDefinition[];
    prompts?: PromptDefinition[];
    contents?: ResourceContent[];
    messages?: PromptMessage[];
    description?: string;
  };
  error?: { code: number; message: string };
};
type ToolDefinition = { name: string; description?: string; inputSchema?: unknown; outputSchema?: unknown; annotations?: Record<string, boolean | string | undefined> };
type ResourceDefinition = { uri: string; name: string; mimeType?: string };
type ResourceTemplateDefinition = { uriTemplate: string };
type PromptDefinition = { name: string; description?: string; arguments?: Array<{ name: string }> };
type ResourceContent = { uri?: string; mimeType?: string; text?: string };
type PromptMessage = { role: string; content: { type: string; text?: string } };

function identity(overrides: Partial<Identity> = {}): Identity {
  return {
    orgId: `org-${crypto.randomUUID()}`,
    userId: `user-${crypto.randomUUID()}`,
    role: "member",
    ...overrides,
  };
}

function authInfo(who: Identity): AuthInfo {
  return {
    token: "test-token",
    clientId: "test-client",
    scopes: ["openid", "mcp:notes"],
    extra: { identity: who },
  };
}

async function readJsonRpc(response: Response): Promise<JsonRpcResponse> {
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  const contentType = response.headers.get("content-type") ?? "";
  const body = await response.text();
  if (contentType.includes("text/event-stream")) {
    const events = body.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).filter(Boolean);
    return JSON.parse(events[events.length - 1]) as JsonRpcResponse;
  }
  return JSON.parse(body) as JsonRpcResponse;
}

async function rpc(who: Identity, method: string, params?: unknown): Promise<JsonRpcResponse> {
  const response = await mcpHandler.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        host: "learn-mcp-step-04.agent-run.workers.dev",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, ...(params === undefined ? {} : { params }) }),
    }),
    { authInfo: authInfo(who) },
  );
  return readJsonRpc(response);
}

async function callTool(who: Identity, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const message = await rpc(who, "tools/call", { name, arguments: args });
  if (message.error) throw new Error(`${name}: ${message.error.message}`);
  return message.result ?? {};
}

function textOf(result: ToolResult): string {
  return result.content?.map((item) => item.text ?? "").join("\n") ?? "";
}

function noteIdOf(result: ToolResult): string {
  const note = result.structuredContent?.note as { id: string } | undefined;
  if (!note?.id) throw new Error(`create_note returned no structured note: ${JSON.stringify(result)}`);
  return note.id;
}

describe("authenticated notes toolset", () => {
  const alice = identity({ role: "member" });
  const bob = identity({ role: "member" });
  const admin = identity({ orgId: alice.orgId, role: "admin" });

  beforeAll(async () => {
    await ensureAuthTables(env.AUTH_DB);
    for (const who of [alice, bob, admin]) {
      await env.AUTH_DB.prepare("INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)")
        .bind(who.userId, who.userId, `${who.userId}@example.com`, new Date().toISOString(), new Date().toISOString())
        .run();
      await env.AUTH_DB.prepare("INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
        .bind(who.orgId, who.orgId, who.orgId, new Date().toISOString())
        .run();
      await env.AUTH_DB.prepare("INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
        .bind(`member-${who.userId}`, who.orgId, who.userId, who.role === "admin" ? "admin" : "member", new Date().toISOString())
        .run();
    }
  });

  it("refuses /mcp requests without a token and points clients at discovery", async () => {
    const response = await exports.default.fetch(
      new Request(MCP_URL, {
        method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        host: "learn-mcp-step-04.agent-run.workers.dev",
      },
        body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "tools/list" }),
      }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("advertises five well-described tools with the right annotations", async () => {
    const message = await rpc(alice, "tools/list");
    const tools = message.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note", "delete_note", "get_note", "list_company_members", "list_notes",
    ]);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
      expect(tool.annotations?.readOnlyHint).toBeDefined();
    }
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("list_company_members")?.annotations?.readOnlyHint).toBe(true);
  });

  it("saves a note under the caller's org and user KV keys", async () => {
    const created = await callTool(alice, "create_note", { text: "Meeting with Karachi Foods", category: "meeting" });
    const id = noteIdOf(created);
    const prefix = `org:${alice.orgId}:user:${alice.userId}:`;
    const listed = await env.NOTES.list({ prefix });
    expect(listed.keys.some((key) => key.name.includes(id))).toBe(true);

    const fetched = await callTool(alice, "get_note", { id });
    const note = fetched.structuredContent?.note as { id: string; text: string; category: string };
    expect(note).toMatchObject({ id, text: "Meeting with Karachi Foods", category: "meeting" });
  });

  it("does not let another user or company read, list or delete the note", async () => {
    const id = noteIdOf(await callTool(alice, "create_note", { text: "Private cross-tenant note" }));

    const otherUser = await callTool(identity({ orgId: alice.orgId, userId: bob.userId }), "get_note", { id });
    expect(otherUser.isError).toBe(true);
    const otherCompany = await callTool(bob, "get_note", { id });
    expect(otherCompany.isError).toBe(true);

    for (const who of [identity({ orgId: alice.orgId, userId: bob.userId }), bob]) {
      const list = await callTool(who, "list_notes", {});
      expect((list.structuredContent?.notes as Array<{ id: string }>).some((note) => note.id === id)).toBe(false);
      expect((await callTool(who, "delete_note", { id })).isError).toBe(true);
    }

    const own = await callTool(alice, "list_notes", {});
    expect((own.structuredContent?.notes as Array<{ id: string }>).some((note) => note.id === id)).toBe(true);
  });

  it("returns short previews with a cursor for more pages", async () => {
    const marker = crypto.randomUUID();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push(noteIdOf(await callTool(alice, "create_note", { text: `${marker} note ${i} ${"x".repeat(200)}` })));
    }
    const found: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await callTool(alice, "list_notes", { limit: 2, ...(cursor ? { cursor } : {}) });
      const notes = result.structuredContent?.notes as Array<{ id: string; preview: string }>;
      expect(notes.length).toBeLessThanOrEqual(2);
      for (const note of notes) {
        expect(note.preview.length).toBeLessThanOrEqual(120);
        found.push(note.id);
      }
      cursor = result.structuredContent?.nextCursor as string;
      if (!cursor) break;
    }
    for (const id of ids) expect(found).toContain(id);
  });

  it("gives a recoverable error for a note that does not exist", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const result = await callTool(alice, "get_note", { id: missing });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("list_notes");
  });

  it("deletes a note and reports a clear error when it is already gone", async () => {
    const id = noteIdOf(await callTool(alice, "create_note", { text: "Delete me" }));
    expect((await callTool(alice, "delete_note", { id })).structuredContent?.deleted).toBe(true);
    expect((await callTool(alice, "get_note", { id })).isError).toBe(true);
    expect((await callTool(alice, "delete_note", { id })).isError).toBe(true);
  });

  it("lets an admin list company members but refuses members with a 403-style error", async () => {
    const denied = await callTool(alice, "list_company_members", {});
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain("403");

    const allowed = await callTool(admin, "list_company_members", {});
    expect(allowed.isError).toBeUndefined();
    const members = allowed.structuredContent?.members as Array<{ email: string; role: string }>;
    expect(members.some((member) => member.email === `${alice.userId}@example.com`)).toBe(true);
    expect(members.every((member) => member.role !== "member" || Boolean(member.email))).toBe(true);
  });

  it("keeps a member of another company out of the admin tool", async () => {
    const result = await callTool(bob, "list_company_members", {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("403");
  });

  it("advertises the note resource template and summarize prompt", async () => {
    const templates = await rpc(alice, "resources/templates/list");
    expect(templates.result?.resourceTemplates?.some((template) => template.uriTemplate === "note://{id}")).toBe(true);
    const prompts = await rpc(alice, "prompts/list");
    expect(prompts.result?.prompts?.some((prompt) => prompt.name === "summarize_notes")).toBe(true);
  });

  it("lists and reads only the caller's note resources", async () => {
    const text = `Resource note ${crypto.randomUUID()}`;
    const id = noteIdOf(await callTool(alice, "create_note", { text, category: "call" }));
    const uri = `note://${id}`;

    const listed = await rpc(alice, "resources/list");
    expect(listed.result?.resources?.some((item) => item.uri === uri)).toBe(true);
    const read = await rpc(alice, "resources/read", { uri });
    expect(read.result?.contents?.[0]?.text).toBe(text);

    const bobList = await rpc(bob, "resources/list");
    expect(bobList.result?.resources?.some((item) => item.uri === uri)).toBe(false);
    const bobRead = await rpc(bob, "resources/read", { uri });
    expect(bobRead.error).toBeDefined();
  });

  it("returns a prompt that points at the notes tools, with the chosen tag", async () => {
    const message = await rpc(alice, "prompts/get", { name: "summarize_notes", arguments: { tag: "call" } });
    const promptText = message.result?.messages?.map((item) => item.content.text ?? "").join("\n") ?? "";
    expect(promptText).toContain("list_notes");
    expect(promptText).toContain("note://");
    expect(promptText).toContain("call");
  });
});
