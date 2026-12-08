import { confirm } from "@ui-sdk/react/alert-dialog";
import { toast } from "@ui-sdk/react/toast";
import { client, store } from "./atoms/client.ts";
import { siteName } from "./atoms/sites.ts";
import { refreshCommands, type CommandRequest } from "./atoms/commands.ts";
import { simulateAtom, type SimulateRequest } from "./atoms/simulate.ts";

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function request(input: CommandRequest, what: string): Promise<number | null> {
  const name = siteName(input.site);
  try {
    const { id } = await client.request.mutate(input);
    refreshCommands();
    toast.success(`${what} requested`, { description: `${name}: command #${id} waits for the agent` });
    return id;
  } catch (e) {
    toast.error(`${what} failed`, { description: errorMessage(e) });
    return null;
  }
}

const confirmRestart = (site: string) =>
  confirm({
    title: `Restart the appserver at ${siteName(site)}?`,
    description: "Scans in progress stop for about a second. The restart is logged under your name.",
    confirmLabel: "Restart",
  });

export async function restart(site: string): Promise<number | null> {
  if (!(await confirmRestart(site))) return null;
  return request({ site, kind: "restart", target: "appserver" }, "Restart");
}

function amountText(input: SimulateRequest): string {
  if ("minutes" in input && input.minutes !== undefined) return ` for ${input.minutes} min`;
  if ("seconds" in input) return ` for ${input.seconds} s`;
  return "";
}

export async function simulate(input: SimulateRequest): Promise<void> {
  const targets = "sites" in input ? input.sites.map(siteName).join(", ") : "central";
  const ok = await confirm({
    title: `Simulate ${input.kind}${amountText(input)} on ${targets}?`,
    description: "The simulated incident shows like a real one. It is logged under your name.",
    confirmLabel: "Simulate",
  });
  if (!ok) return;
  try {
    const r = await store.get(simulateAtom).mutateAsync(input);
    const description =
      "commands" in r
        ? r.commands.map((c) => `${siteName(c.site)}: command #${c.id}`).join(" · ")
        : `central: ref #${r.ref}`;
    toast.success(`Simulate ${input.kind} requested`, { description });
  } catch (e) {
    toast.error(`Simulate ${input.kind} failed`, { description: errorMessage(e) });
  }
}
