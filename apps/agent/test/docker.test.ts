import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { dockerApi } from "../src/docker.ts";

test("the container summary holds only this site's containers and only name, state, health and restarts", async () => {
  const box = (name: string, project?: string) => ({
    Names: [`/${name}`],
    State: "running",
    Labels: project ? { "com.docker.compose.project": project } : {},
  });
  const list = [
    box("fb-lisbon-2-appserver", "fb-site-lisbon-2"),
    box("fb-site-lisbon-2-device-1", "fb-site-lisbon-2"),
    box("fb-berlin-1-appserver", "fb-site-berlin-1"),
    box("fb-central-db-1", "fb-central"),
    box("loose"),
  ];
  const inspect: Record<string, unknown> = {
    "fb-lisbon-2-appserver": {
      Name: "/fb-lisbon-2-appserver",
      RestartCount: 3,
      State: {
        Status: "running",
        StartedAt: "2026-12-04T10:00:00.123456789Z",
        Health: { Status: "healthy", Log: [{ Output: "ok" }] },
      },
      Config: { Env: ["DB_PASSWORD=secret"] },
    },
    "fb-site-lisbon-2-device-1": {
      Name: "/fb-site-lisbon-2-device-1",
      RestartCount: 0,
      State: { Status: "exited", ExitCode: 1, StartedAt: "2026-12-04T09:00:00Z" },
      Config: { Env: ["TOKEN=secret"] },
    },
  };
  const api = dockerApi("http://docker", async (input) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname;
    const found = path === "/containers/json" ? list : inspect[decodeURIComponent(path.split("/")[2]!)];
    return Response.json(found, { status: found ? 200 : 404 });
  });
  assert.deepEqual(await api.containers("fb-site-lisbon-2"), [
    {
      name: "fb-lisbon-2-appserver",
      state: "running",
      health: "healthy",
      restarts: 3,
      startedAt: "2026-12-04T10:00:00.123456789Z",
    },
    {
      name: "fb-site-lisbon-2-device-1",
      state: "exited",
      health: null,
      restarts: 0,
      startedAt: "2026-12-04T09:00:00Z",
    },
  ]);
});
