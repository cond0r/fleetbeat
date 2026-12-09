import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const CENTRAL = process.env.CENTRAL_URL ?? "http://127.0.0.1:8700";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const run = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }).toString();

export function setting(name: string): string | undefined {
  return process.env[name] ?? new RegExp(`^${name}=(.*)$`, "m").exec(readFileSync("deploy/.env", "utf8"))?.[1];
}
