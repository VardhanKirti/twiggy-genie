import { SpanStatusCode, trace, type Span } from "@opentelemetry/api";

/**
 * OpenTelemetry tracing. `@opentelemetry/api` is a no-op until an SDK is registered, so with no OTLP endpoint configured this
 * costs nothing. Spans carry ONLY: tool name, channel, outcome, error code, correlation id, and (for Genie turns) route.
 * Never tool arguments, tokens, addresses or message text — same rule as the audit log.
 */
const tracer = () => trace.getTracer("twiggy-genie", "0.1.0");

export async function withSpan<T>(name: string, attrs: Record<string, string | number | boolean>, fn: (span: Span) => Promise<T>): Promise<T> {
  return tracer().startActiveSpan(name, { attributes: attrs }, async (span) => {
    try { return await fn(span); }
    catch (e) { span.setStatus({ code: SpanStatusCode.ERROR, message: (e as Error)?.name ?? "error" }); throw e; } // class only, never message text
    finally { span.end(); }
  });
}

/** Starts the Node SDK with an OTLP/HTTP exporter, only when OTEL_EXPORTER_OTLP_ENDPOINT (or the traces variant) is set. */
export async function initTelemetry(env: NodeJS.ProcessEnv = process.env): Promise<{ enabled: boolean; shutdown: () => Promise<void> }> {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT && !env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return { enabled: false, shutdown: async () => undefined };
  const [{ NodeTracerProvider, BatchSpanProcessor }, { OTLPTraceExporter }, { resourceFromAttributes }] = await Promise.all([
    import("@opentelemetry/sdk-trace-node"), import("@opentelemetry/exporter-trace-otlp-http"), import("@opentelemetry/resources"),
  ]);
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": env.OTEL_SERVICE_NAME ?? "twiggy-genie-api" }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())], // endpoint/headers come from the standard OTEL_* variables
  });
  provider.register();
  return { enabled: true, shutdown: () => provider.shutdown() };
}
