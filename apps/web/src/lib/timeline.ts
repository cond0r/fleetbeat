type Tone = "ok" | "warn" | "bad" | "muted";
export type AuditEntry = { id: number; at: string; actor: string; action: string; detail: unknown };
export type Happening = { id: number; at: string; title: string; detail: string; tone: Tone };

const HEALTH: Record<string, [string, Tone]> = {
  ok: ["Healthy again", "ok"],
  degraded: ["Health check failing", "warn"],
  down: ["App down", "bad"],
};

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function describe(a: AuditEntry): [string, string, Tone] | null {
  const d = (a.detail ?? {}) as Record<string, unknown>;
  switch (a.action) {
    case "health.changed": {
      if (d.from == null) return ["First heartbeat", `Status ${str(d.to)}`, "ok"];
      const [title, tone] = HEALTH[str(d.to)] ?? [`Status ${str(d.to)}`, "muted"];
      return [title, `Was ${str(d.from)}`, tone];
    }
    case "backfill":
      return ["Backlog synced", `${str(d.count)} heartbeats arrived late with their original times`, "ok"];
    case "command.requested":
      return [`${str(d.kind)} requested by ${a.actor}`, d.target ? `Target ${str(d.target)}` : "", "muted"];
    case "command.picked":
      return null;
    case "command.done":
      return ["Command done", `Command #${str(d.commandId)}`, "ok"];
    case "command.failed":
      return ["Command failed", `Command #${str(d.commandId)}`, "bad"];
    case "simulate.requested":
      return [`Simulated ${str(d.kind)}`, `By ${a.actor}`, "muted"];
    case "scenario.started":
      return [`Scenario ${str(d.scenario)} started`, `By ${a.actor}`, "muted"];
    default:
      return [a.action, "", "muted"];
  }
}

export function timeline(rows: AuditEntry[]): Happening[] {
  return rows
    .flatMap((a) => {
      const e = describe(a);
      return e ? [{ id: a.id, at: a.at, title: e[0], detail: e[1], tone: e[2] }] : [];
    })
    .sort((x, y) => Date.parse(y.at) - Date.parse(x.at) || y.id - x.id);
}
