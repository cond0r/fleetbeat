import { readFileSync } from "node:fs";

export const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
export const compose = read("deploy/compose.yml");
export const blocks = (text: string, name: string) =>
  text.split(/^(?:  )?(?=[\w-]+:\n)/m).filter((s) => s.startsWith(`${name}:\n`));
export const configOf = (text: string, name: string) =>
  blocks(text, name).find((s) => s.includes("\n    content: |")) ?? "";
