import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer() {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for one person by name.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .describe("The name of the person to greet, for example Ada."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => ({
      content: [
        { type: "text", text: `Hello, ${name}! Welcome to Stockroom.` },
      ],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time, optionally in a given IANA time zone such as Asia/Karachi or America/New_York. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .optional()
          .describe(
            "An IANA time zone name, for example Asia/Karachi. Defaults to UTC.",
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: zone,
        }).format(new Date());
        return { content: [{ type: "text", text: `${formatted} (${zone})` }] };
      } catch {
        return {
          content: [
            {
              type: "text",
              text: `Unknown time zone "${zone}". Use an IANA name such as Asia/Karachi.`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return new Response("MCP server is running. Connect your client to /mcp.\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    if (request.method === "GET" && url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204 });
    }
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
