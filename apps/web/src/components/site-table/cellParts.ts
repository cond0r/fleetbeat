import { createHoverCardController } from "@ui-sdk/react/hover-card";
import { createMenuController } from "@ui-sdk/react/menu";
import { createTooltipController } from "@ui-sdk/react/tooltip";
import type { Check } from "../../atoms/sites.ts";

export const seenCard = createHoverCardController<string>();
export const checkTip = createTooltipController<string>();
export const rowMenu = createMenuController<string>();
const CHECK_FIELDS = [
  ["pct", "used", "%"],
  ["latencyMs", "latency", "ms"],
  ["oldestS", "oldest waiting", "s"],
] as const;
export const checkText = (name: string, c: Check) =>
  [
    `${name} ${c.ok ? "ok" : "failing"}`,
    ...CHECK_FIELDS.flatMap(([f, label, unit]) => (c[f] === undefined ? [] : [`${label} ${c[f]} ${unit}`])),
  ].join(" · ");
