import { createDialogController } from "@ui-sdk/react/dialog";
import type { Site } from "../../atoms/sites.ts";
import type { SimulateRequest } from "../../atoms/simulate.ts";

export type Kind = SimulateRequest["kind"];
export type Target = { value: string; label: string; kinds: readonly Kind[] };

export const CENTRAL = "\ncentral";
const MINUTES = new Set<Kind>(["link-cut", "device-off", "cut", "slow"]);

export const simulatePanel = createDialogController();

export const simulateTargets = (sites: Site[], central: readonly Kind[]): Target[] => [
  ...(central.length ? [{ value: CENTRAL, label: "Central", kinds: central }] : []),
  ...sites.flatMap((l) =>
    l.host?.simulate?.length
      ? [{ value: l.id, label: l.name, kinds: [...new Set<Kind>([...l.host.simulate, "reset"])] }]
      : [],
  ),
];

export const pickTargets = (prev: string[], next: string[]) =>
  next.includes(CENTRAL) && !prev.includes(CENTRAL) ? [CENTRAL] : next.filter((v) => v !== CENTRAL);

export function kindsFor(targets: Target[], picked: string[]): Kind[] {
  const chosen = new Set(picked);
  const [first, ...rest] = targets.filter((t) => chosen.has(t.value)).map((t) => new Set(t.kinds));
  return first ? [...first].filter((k) => rest.every((kinds) => kinds.has(k))) : [];
}

export type Unit = { label: string; max: number };

export function amountFor(kind: Kind): Unit | null {
  if (kind === "slow-db") return { label: "Seconds", max: 5 };
  return MINUTES.has(kind) ? { label: "Minutes", max: 10 } : null;
}

export const inRange = (amount: number | null, unit: Unit | null): amount is number =>
  amount !== null && amount >= 1 && (!unit || amount <= unit.max);

function centralRequest(kind: Kind, amount: number): SimulateRequest | null {
  if (kind === "slow-db") return { central: true, kind, seconds: amount };
  return kind === "error" ? { central: true, kind } : null;
}

export function simulateRequest(picked: string[], kind: Kind, amount: number): SimulateRequest | null {
  if (picked.includes(CENTRAL)) return centralRequest(kind, amount);
  if (!picked.length || kind === "slow-db") return null;
  return amountFor(kind) ? { sites: picked, kind, minutes: amount } : { sites: picked, kind };
}
