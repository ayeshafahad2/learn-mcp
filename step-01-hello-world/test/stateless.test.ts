import { describe, expect, it } from "vitest";
import { exports } from "cloudflare:workers";

const MCP_URL = "https://example.com/mcp";

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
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

async function callGreet(name: string): Promise<string> {
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });
  const message = await readJsonRpc(response);
  if (message.error) {
    throw new Error(message.error.message);
  }
  return message.result?.content?.[0]?.text ?? "";
}

describe("stateless greet tool", () => {
  it("returns each concurrent caller its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `user_${i}_`);
    const texts = await Promise.all(names.map((name) => callGreet(name)));

    texts.forEach((text, i) => {
      expect(text).toContain(names[i]);
      for (let j = 0; j < names.length; j++) {
        if (j !== i) {
          expect(text).not.toContain(names[j]);
        }
      }
    });
  });
});
