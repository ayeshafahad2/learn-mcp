import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const MCP_URL = "https://example.com/mcp";

type TextContent = { type: string; text?: string };

type ToolResult = {
  content?: TextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: ToolResult & { tools?: ToolDefinition[] };
  error?: { code: number; message: string };
};

type ToolDefinition = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, boolean | string | undefined>;
};

async function readJsonRpc(response: Response): Promise<JsonRpcResponse> {
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  const body = await response.text();
  if (contentType.includes("text/event-stream")) {
    const events = body
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(events[events.length - 1]) as JsonRpcResponse;
  }
  return JSON.parse(body) as JsonRpcResponse;
}

async function rpc(method: string, params?: unknown): Promise<JsonRpcResponse> {
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      ...(params === undefined ? {} : { params }),
    }),
  });
  return readJsonRpc(response);
}

async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const message = await rpc("tools/call", { name, arguments: args });
  if (message.error) {
    throw new Error(`${name}: ${message.error.message}`);
  }
  return message.result ?? {};
}

function textOf(result: ToolResult): string {
  return result.content?.map((item) => item.text ?? "").join("\n") ?? "";
}

function noteIdOf(result: ToolResult): string {
  const note = result.structuredContent?.note as { id: string } | undefined;
  if (!note?.id) {
    throw new Error(`create_note returned no structured note: ${JSON.stringify(result)}`);
  }
  return note.id;
}

describe("notes toolset", () => {
  it("advertises four well-described tools with the right annotations", async () => {
    const message = await rpc("tools/list");
    const tools = message.result?.tools ?? [];
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);

    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
      expect(tool.annotations?.readOnlyHint).toBeDefined();
      expect(tool.annotations?.destructiveHint).toBeDefined();
    }
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
  });

  it("saves a note in KV and reads the same note back with structured content", async () => {
    const created = await callTool("create_note", {
      text: "Called Ali at Karachi Foods; send price list Friday.",
      category: "call",
    });
    const id = noteIdOf(created);
    expect(textOf(created)).toContain(id);

    const fetched = await callTool("get_note", { id });
    const note = fetched.structuredContent?.note as {
      id: string;
      text: string;
      category: string;
    };
    expect(note.id).toBe(id);
    expect(note.text).toBe("Called Ali at Karachi Foods; send price list Friday.");
    expect(note.category).toBe("call");
    expect(textOf(fetched)).toContain("Called Ali at Karachi Foods");
  });

  it("returns short previews from list_notes, with a cursor for more pages", async () => {
    const marker = crypto.randomUUID();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const created = await callTool("create_note", {
        text: `${marker} note number ${i} with a long body ${"x".repeat(200)}`,
      });
      ids.push(noteIdOf(created));
    }

    const found: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await callTool("list_notes", { limit: 2, ...(cursor ? { cursor } : {}) });
      const notes = result.structuredContent?.notes as Array<{
        id: string;
        preview: string;
      }>;
      expect(Array.isArray(notes)).toBe(true);
      expect(notes.length).toBeLessThanOrEqual(2);
      for (const note of notes) {
        expect(note.preview.length).toBeLessThanOrEqual(120);
        expect(note.preview).not.toContain("x".repeat(120));
        found.push(note.id);
      }
      cursor = result.structuredContent?.nextCursor as string;
      if (!cursor) break;
    }
    for (const id of ids) {
      expect(found).toContain(id);
    }
  });

  it("returns a recoverable error when a note does not exist", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const result = await callTool("get_note", { id: missing });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("list_notes");
    expect(textOf(result)).toContain(missing);
  });

  it("deletes a note and reports a clear error when it is already gone", async () => {
    const created = await callTool("create_note", { text: "Delete me after the meeting." });
    const id = noteIdOf(created);

    const deleted = await callTool("delete_note", { id });
    expect(deleted.structuredContent?.deleted).toBe(true);
    expect(textOf(deleted)).toContain(id);

    const afterDelete = await callTool("get_note", { id });
    expect(afterDelete.isError).toBe(true);

    const again = await callTool("delete_note", { id });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("list_notes");
  });

  it("keeps concurrent callers' notes separate in KV, not in Worker memory", async () => {
    const texts = Array.from({ length: 12 }, (_, i) => `Concurrent note ${crypto.randomUUID()} number ${i}`);
    const results = await Promise.all(texts.map((text) => callTool("create_note", { text })));
    const ids = results.map(noteIdOf);
    expect(new Set(ids).size).toBe(ids.length);

    const fetched = await Promise.all(ids.map((id) => callTool("get_note", { id })));
    fetched.forEach((result, i) => {
      const note = result.structuredContent?.note as { text: string };
      expect(note.text).toBe(texts[i]);
    });
  });
});
