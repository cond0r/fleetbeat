import { scrub } from "@fleetbeat/telemetry";
import { TIMED } from "./simulate.ts";

export type Command = { id: number; kind: string; target: string | null; minutes: number | null };

export const MAX_OUTPUT = 60_000;

const minutesFit = (target: string, m: number | null) =>
  TIMED.has(target) ? m !== null && Number.isInteger(m) && m >= 1 && m <= 10 : m === null;

function validateSimulate(cmd: Command, simulate: ReadonlySet<string>): string | null {
  if (!simulate.size) return "simulate is off on this site";
  if (!cmd.target || (cmd.target !== "reset" && !simulate.has(cmd.target)))
    return `simulate "${cmd.target}" is not enabled`;
  return minutesFit(cmd.target, cmd.minutes) ? null : `minutes ${cmd.minutes} do not fit simulate "${cmd.target}"`;
}

export function validate(
  cmd: Command,
  allowedTargets: ReadonlySet<string>,
  simulate: ReadonlySet<string> = new Set(),
): string | null {
  if (cmd.kind === "simulate") return validateSimulate(cmd, simulate);
  if (cmd.kind !== "restart") return `kind "${cmd.kind}" is not allowed`;
  if (!cmd.target || !allowedTargets.has(cmd.target)) return `target "${cmd.target}" is not allowlisted`;
  return null;
}

export function capOutput(text: string): string {
  const clean = scrub(text);
  if (clean.length <= MAX_OUTPUT) return clean;
  return `[truncated, showing last ${MAX_OUTPUT} chars]\n${clean.slice(-MAX_OUTPUT)}`;
}
