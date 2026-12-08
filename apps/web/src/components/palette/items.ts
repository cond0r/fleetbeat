import { toast } from "@ui-sdk/react/toast";
import { errorMessage, restart } from "../../actions.ts";
import { store } from "../../atoms/client.ts";
import { openSiteAtom } from "../../atoms/detail.ts";
import type { Site } from "../../atoms/sites.ts";

const VERBS = [
  ["open", "Open "],
  ["restart", "Restart: "],
] as const;

export const paletteItems = (sites: Site[]) =>
  sites.flatMap((l) =>
    VERBS.map(([verb, prefix]) => ({
      value: `${verb}\n${l.id}`,
      label: `${prefix}${l.name}`,
      keywords: [l.name, l.id],
    })),
  );

export async function runPaletteItem(value: string): Promise<void> {
  const [verb, site = ""] = value.split("\n");
  if (verb === "restart") await restart(site);
  else if (verb === "open") {
    try {
      store.set(openSiteAtom, site);
    } catch (e) {
      toast.error("Open failed", { description: errorMessage(e) });
    }
  }
}
