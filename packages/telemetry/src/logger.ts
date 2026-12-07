import pino from "pino";
import { currentContext } from "./context.ts";
import { onShutdown } from "./lifecycle.ts";
import { allowlist, type Fields } from "./scrub.ts";

type Level = "debug" | "info" | "warn" | "error";
type LoggerBase = { service: string; site?: string; release?: string };
type LoggerOptions = { destination?: pino.DestinationStream; level?: Level };

export function createLogger(base: LoggerBase, options: LoggerOptions = {}) {
  const out = pino(
    {
      base: allowlist(base).kept,
      level: options.level ?? (process.env.LOG_LEVEL as Level | undefined) ?? "info",
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: "event",
      mixin: () => allowlist({ traceId: currentContext().traceId, site: currentContext().site }).kept,
    },
    options.destination,
  );
  onShutdown(() => new Promise<void>((resolve) => out.flush(() => resolve())));
  const write =
    (level: Level) =>
    (event: string, fields: Fields = {}) => {
      const { kept, dropped } = allowlist(fields);
      out[level](dropped ? { ...kept, droppedFields: dropped } : kept, event);
    };
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}

export type Logger = ReturnType<typeof createLogger>;
