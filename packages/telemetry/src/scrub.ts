export const SAFE_FIELDS = new Set([
  "procedure",
  "site",
  "service",
  "release",
  "traceId",
  "commandId",
  "kind",
  "target",
  "status",
  "ok",
  "durationMs",
  "code",
  "count",
  "pct",
  "oldestS",
  "latencyMs",
  "minutes",
  "actor",
  "error",
  "port",
  "runId",
  "scenario",
]);

export type Fields = Record<string, unknown>;

export function allowlist(fields: Fields): { kept: Fields; dropped: number } {
  const kept: Fields = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (!SAFE_FIELDS.has(key)) {
      dropped++;
      continue;
    }
    if (value !== null && typeof value === "object") {
      dropped++;
      continue;
    }
    kept[key] = typeof value === "string" ? scrub(value.slice(0, 200)) : value;
  }
  return { kept, dropped };
}

export function errorFields(err: unknown): Fields {
  if (err instanceof Error) return { error: scrub(`${err.name}: ${err.message}`.slice(0, 200)) };
  return { error: "non-error thrown" };
}

export function scrub(text: string): string {
  return (
    text
      .replaceAll("\u0000", "")
      // a match starts only at a run's start or at the '+' right after an email; any other start backtracks quadratically
      .replace(/(?:(?<![\w.+-])|(?=\+)(?<=@[\w-]+\.[\w.-]+))[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
      .replace(/\b\d{8,}\b/g, "[number]")
      .replace(/\b\d{4}\s?\d{6}\b/g, "[number]")
  );
}
