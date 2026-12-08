export type ClientError = {
  name: string;
  message: string;
  stack: string | undefined;
  kind: "error" | "rejection" | "render";
};

export function createClientReporter(
  send: (e: ClientError) => Promise<unknown>,
  enabled: () => boolean,
  now = Date.now,
) {
  const seen = new Map<string, number>();
  return (err: unknown, kind: ClientError["kind"]) => {
    if (!enabled()) return;
    const e = err instanceof Error ? err : null;
    const name = (e?.name ?? "Error").slice(0, 60);
    const message = (e ? e.message : String(err)).slice(0, 200);
    const key = `${name}:${message}`;
    const t = now();
    if (t - (seen.get(key) ?? -Infinity) <= 10_000) return;
    seen.set(key, t);
    send({ name, message, stack: e?.stack?.slice(0, 4000), kind }).catch(() => {});
  };
}
