import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolDef } from "./llm.js";

export type McpResult = { ok: true; data: Record<string, unknown> } | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } };

/**
 * Genie's connection to Twiggy's OWN /mcp endpoint — the exact path an external assistant uses.
 * The bearer token is minted per turn from the authenticated session; the model never sees it.
 */
/** Error payloads travel as JSON text in `content` (see mcp/server.ts); older servers used structuredContent. */
export function parseToolError(r: { structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[] }): { code: string; message: string; details?: Record<string, unknown> } {
  const fallback = { code: "INTERNAL", message: "Tool failed" };
  const sc = r.structuredContent?.error as { code: string; message: string; details?: Record<string, unknown> } | undefined;
  if (sc) return sc;
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  try { const e = (JSON.parse(text) as { error?: { code: string; message: string; details?: Record<string, unknown> } }).error; if (e?.code) return e; } catch { /* not JSON */ }
  // SDK-generated errors (e.g. "MCP error -32602: Input validation error: …") are plain text.
  return text ? { code: /validation/i.test(text) ? "INVALID_INPUT" : "INTERNAL", message: text.slice(0, 300) } : fallback;
}

export class McpSession {
  private constructor(private client: Client, readonly tools: ToolDef[]) {}

  static async connect(url: string, token: string, correlationId: string): Promise<McpSession> {
    const client = new Client({ name: "twiggy-genie-agent", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}`, "x-correlation-id": correlationId } } }));
    const { tools } = await client.listTools();
    return new McpSession(client, tools.map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as Record<string, unknown> })));
  }

  async call(name: string, args: Record<string, unknown>, opts: { readOnly?: boolean; signal?: AbortSignal } = {}): Promise<McpResult> {
    const attempt = async (): Promise<McpResult> => {
      const r = (await this.client.callTool({ name, arguments: args }, undefined, { timeout: 25_000, ...(opts.signal && { signal: opts.signal }) })) as { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[] };
      if (r.isError) return { ok: false, error: parseToolError(r) };
      return { ok: true, data: r.structuredContent ?? {} };
    };
    try { return await attempt(); }
    catch (e) {
      if (process.env.MCP_DEBUG) console.error("MCPDBG", name, JSON.stringify(args).slice(0, 300), String((e as Error).message).slice(0, 200));
      // Only read-only calls are retried on transport failure; a mutation's outcome is unknown and must be reconciled by the caller.
      if (opts.readOnly && !opts.signal?.aborted) { try { return await attempt(); } catch { /* fallthrough */ } }
      return { ok: false, error: { code: "TRANSPORT_ERROR", message: `Could not reach the ordering service (${(e as Error).message.slice(0, 400)}).` } };
    }
  }
  async close(): Promise<void> { await this.client.close().catch(() => undefined); }
}
