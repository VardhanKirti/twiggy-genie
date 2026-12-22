import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { execute } from "../src/mcp/server.js";
import { initTelemetry, withSpan } from "../src/lib/telemetry.js";
import { opByName } from "../src/ops.js";
import { evalUser, harness } from "./helpers.js";

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
beforeAll(() => provider.register());
afterAll(async () => { await provider.shutdown(); });

describe("OpenTelemetry spans", () => {
  it("every tool execution emits a span with name, channel, outcome and correlation id", async () => {
    const h = await harness();
    const u = await evalUser(h.ctx, { diet: "veg", city: "Pune" });
    exporter.reset();
    const ok = await execute(h.ctx, opByName("view_cart")!, { userId: u.userId, correlationId: "corr-1", channel: "mcp" }, {});
    expect(ok.ok).toBe(true);
    const span = exporter.getFinishedSpans().find((s) => s.name === "tool view_cart")!;
    expect(span.attributes).toMatchObject({ "tool.name": "view_cart", "tool.kind": "read", "tool.channel": "mcp", "correlation.id": "corr-1", "tool.outcome": "ok" });
  });

  it("failed tools record the machine-readable error code, and never the arguments, user id or message text", async () => {
    const h = await harness();
    const u = await evalUser(h.ctx, { diet: "veg", city: "Pune" });
    exporter.reset();
    const secret = "D9999-SECRET-ARG";
    const r = await execute(h.ctx, opByName("add_to_cart")!, { userId: u.userId, correlationId: "corr-2", channel: "agent" }, { dish_id: secret, quantity: 1 });
    expect(r.ok).toBe(false);
    const span = exporter.getFinishedSpans().find((s) => s.name === "tool add_to_cart")!;
    expect(span.attributes["tool.outcome"]).toBe("error");
    expect(typeof span.attributes["tool.error_code"]).toBe("string");
    const dump = JSON.stringify({ a: span.attributes, s: span.status, e: span.events, n: span.name });
    expect(dump).not.toContain(secret);
    expect(dump).not.toContain(u.userId);
  });

  it("an exception inside a span marks it ERROR with the error class only, and still rethrows", async () => {
    exporter.reset();
    await expect(withSpan("boom", {}, async () => { throw new TypeError("contains private address 221B Baker St"); })).rejects.toThrow(TypeError);
    const s = exporter.getFinishedSpans().find((x) => x.name === "boom")!;
    expect(s.status.code).toBe(2);
    expect(JSON.stringify(s.status)).not.toContain("Baker");
  });

  it("tracing stays off (and free) unless an OTLP endpoint is configured", async () => {
    const t = await initTelemetry({} as NodeJS.ProcessEnv);
    expect(t.enabled).toBe(false);
    await t.shutdown();
  });
});
