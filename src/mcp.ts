import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { newBatchId, type Actor } from "./audit.ts";
import { TOOLS, runTool } from "./tools.ts";

export function buildServer(userId: number, batchId = newBatchId()) {
  const s = new McpServer({ name: "nutritrack", version: "0.1.0" });
  const ctx = { userId, via: "mcp" as const, actor: { actorType: "claude", actorName: "Claude", source: "mcp", batchId } as Actor };
  for (const t of TOOLS) {
    s.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.shape }, async (a: any) => {
      const r = await runTool(t, ctx, a, false);
      return { isError: !r.ok, content: [{ type: "text" as const, text: r.text }] };
    });
  }
  return s;
}

// Stateless: pro Request ein Server, der fest an den Nutzer des Tokens gebunden ist.
export async function handleMcp(req: IncomingMessage, res: ServerResponse, userId: number, body: unknown) {
  const server = buildServer(userId);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
