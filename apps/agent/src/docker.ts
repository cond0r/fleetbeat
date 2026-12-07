import type { Fetch } from "./fetch.ts";

export type ContainerState = {
  name: string;
  state: string;
  health: string | null;
  restarts: number;
  startedAt: string;
};
type Listed = { Names: string[]; Labels: Record<string, string> | null };
type Inspected = { RestartCount: number; State: { Status: string; StartedAt: string; Health?: { Status: string } } };

const PROJECT_LABEL = "com.docker.compose.project";

const projectNames = (list: Listed[], project: string) =>
  list
    .filter((c) => c.Labels?.[PROJECT_LABEL] === project)
    .map((c) => c.Names[0]?.replace(/^\//, "") ?? "")
    .filter(Boolean);

const toState = (name: string, c: Inspected): ContainerState => ({
  name,
  state: c.State.Status,
  health: c.State.Health?.Status ?? null,
  restarts: c.RestartCount,
  startedAt: c.State.StartedAt,
});

export function dockerApi(base: string, f: Fetch = fetch) {
  const call = async (method: string, path: string) => {
    const res = await f(`${base}${path}`, { method, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`docker ${method} ${path.split("?")[0]} -> ${res.status}`);
    return res;
  };
  const container = (name: string) => `/containers/${encodeURIComponent(name)}`;
  const inspect = async (name: string) =>
    toState(name, (await (await call("GET", `${container(name)}/json`)).json()) as Inspected);
  return {
    restart: async (name: string) => {
      await call("POST", `${container(name)}/restart?t=10`);
    },
    containers: async (project: string): Promise<ContainerState[]> => {
      const filters = encodeURIComponent(JSON.stringify({ label: [`${PROJECT_LABEL}=${project}`] }));
      const res = await call("GET", `/containers/json?all=1&filters=${filters}`);
      const names = projectNames((await res.json()) as Listed[], project);
      return Promise.all(names.map(inspect));
    },
  };
}
