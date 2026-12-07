import { context, SpanStatusCode, trace, TraceFlags, type Attributes } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { currentContext, newTraceparent, spanIdFrom, traceIdFrom } from "./context.ts";
import { onShutdown } from "./lifecycle.ts";
import { allowlist, errorFields, scrub, type Fields } from "./scrub.ts";

export function startTracing(
  service: { service: string; release: string },
  endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
): boolean {
  if (!endpoint) return false;
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": service.service, "service.version": service.release }),
    spanProcessors: [
      new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, "")}/v1/traces` }) }),
    ],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  onShutdown(() => provider.shutdown());
  return true;
}

function parentFromRequest() {
  if (trace.getActiveSpan()) return context.active();
  const { traceparent } = currentContext();
  const traceId = traceIdFrom(traceparent),
    spanId = spanIdFrom(traceparent);
  if (!traceId || !spanId) return context.active();
  return trace.setSpanContext(context.active(), { traceId, spanId, traceFlags: TraceFlags.SAMPLED, isRemote: true });
}

export function traced<T>(name: string, fields: Fields, fn: () => Promise<T>): Promise<T> {
  const attributes = allowlist(fields).kept as Attributes;
  return trace.getTracer("fleetbeat").startActiveSpan(name, { attributes }, parentFromRequest(), async (span) => {
    try {
      return await fn();
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: String(errorFields(err).error) });
      throw err;
    } finally {
      span.end();
    }
  });
}

export function outgoingTraceparent(): string {
  const span = trace.getActiveSpan()?.spanContext();
  if (span && trace.isSpanContextValid(span))
    return `00-${span.traceId}-${span.spanId}-0${span.traceFlags & TraceFlags.SAMPLED}`;
  return currentContext().traceparent ?? newTraceparent();
}

export function recordException(err: unknown): void {
  const current = trace.getActiveSpan();
  const active = current?.isRecording() ? current : undefined;
  const span = active ?? trace.getTracer("fleetbeat").startSpan("error", {}, parentFromRequest());
  const type = err instanceof Error ? err.name : "Error";
  const message = err instanceof Error ? scrub(err.message.slice(0, 200)) : "non-error thrown";
  const frames = err instanceof Error ? (err.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)) : [];
  span.addEvent("exception", {
    "exception.type": type,
    "exception.message": message,
    "exception.stacktrace": scrub([`${type}: ${message}`, ...frames].join("\n")),
  });
  span.setStatus({ code: SpanStatusCode.ERROR, message: String(errorFields(err).error) });
  if (!active) span.end();
}
