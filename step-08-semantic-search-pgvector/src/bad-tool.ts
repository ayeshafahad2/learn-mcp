import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "data",
    {
      inputSchema: z.object({
        value: z.string().optional(),
      }),
    },
    async ({ value }) => ({
      content: [{ type: "text", text: value ?? "ok" }],
    }),
  );
}
