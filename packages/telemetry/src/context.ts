import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export type RequestContext = { traceId?: string; traceparent?: string; site?: string };
const requestContext = new AsyncLocalStorage<RequestContext>();

export function withContext<T>(ctx: RequestContext, fn: () => T): T {
  return requestContext.run({ ...requestContext.getStore(), ...ctx }, fn);
}

export function currentContext(): RequestContext {
  return requestContext.getStore() ?? {};
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/;

export function newTraceparent(traceId?: string): string {
  const id = traceId && /^[0-9a-f]{32}$/.test(traceId) ? traceId : randomBytes(16).toString("hex");
  return `00-${id}-${randomBytes(8).toString("hex")}-01`;
}

export function ensureTraceparent(header: string | undefined | null): string {
  return header && traceIdFrom(header) ? header : newTraceparent();
}

export function traceIdFrom(header: string | undefined | null): string | undefined {
  const m = header ? TRACEPARENT.exec(header) : null;
  if (!m || /^0+$/.test(m[1])) return undefined;
  return m[1];
}

export function spanIdFrom(header: string | undefined | null): string | undefined {
  return header ? TRACEPARENT.exec(header)?.[2] : undefined;
}
