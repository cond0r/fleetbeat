import type { ErrorReporter, Logger } from "@fleetbeat/telemetry";

type ChaosState = { forcedUnhealthy: boolean; oldestWaiting: number | null };
type Deps = { log: Logger; reporter: Pick<ErrorReporter, "report">; state: ChaosState; crash: (err: Error) => void };

export function createChaos(simulate: string | undefined, { log, reporter, state, crash }: Deps) {
  const kinds = new Set(
    (simulate ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const routes = new Map<string, [kind: string, effect: (message: string) => void]>([
    ["crash", ["crash", (message) => crash(new Error(message))]],
    [
      "unhealthy",
      [
        "hang",
        () => {
          state.forcedUnhealthy = true;
        },
      ],
    ],
    [
      "stuck-queue",
      [
        "stuck-queue",
        () => {
          state.oldestWaiting = Date.now() - 15 * 60 * 1000;
        },
      ],
    ],
    ["error", ["error", (message) => reporter.report(new Error(message), { kind: "error" })]],
    [
      "reset",
      [
        "reset",
        () => {
          state.forcedUnhealthy = false;
          state.oldestWaiting = null;
        },
      ],
    ],
  ]);
  return (method: string | undefined, url: string | undefined): { status: number; body: string } | null => {
    if (method !== "POST" || !url?.startsWith("/chaos/")) return null;
    const u = new URL(url, "http://appserver");
    const name = u.pathname.startsWith("/chaos/") ? u.pathname.slice(7) : "";
    const route = routes.get(name);
    if (!route || !kinds.size || (route[0] !== "reset" && !kinds.has(route[0]))) return null;
    const refs = u.searchParams.getAll("ref");
    if (refs.length > 1 || (refs.length === 1 && !/^[1-9]\d{0,15}$/.test(refs[0] ?? "")))
      return { status: 400, body: "ref must be a command id\n" };
    const message = `simulated ${route[0]}${refs.length ? ` ref=${refs[0]}` : ""}`;
    if (route[0] !== "error") log.warn(message, { kind: name });
    route[1](message);
    return { status: 200, body: `${message}\n` };
  };
}
