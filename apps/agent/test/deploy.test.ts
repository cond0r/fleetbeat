import { test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerApi } from "../src/docker.ts";
import { compose, configOf } from "./deploy-helpers.ts";

const proxy = (config: string, site = "a") => {
  const content = configOf(compose, config);
  const rules = [
    ...content.matchAll(
      /http-request allow if METH_(\w+) \{ path,url_dec -m (reg|str) ((?:\S+ )+?)\}(?: \{ query -m str (\S+) \})?/g,
    ),
  ].map(([, method, kind, patterns, query]) => {
    const fill = (t: string) => t.replaceAll("$$", "$").replaceAll("${SITE_ID:-}", site);
    const paths = patterns!.trim().split(" ").map(fill);
    return {
      method,
      path: (p: string) => paths.some((x) => (kind === "reg" ? new RegExp(x).test(p) : p === x)),
      query: query === undefined ? null : fill(query),
    };
  });
  return (method: string, url: string) => {
    const [path = "", query = ""] = url.replace(/^http:\/\/[^/]+/, "").split("?");
    return rules.some(
      (r) => r.method === method && r.path(decodeURIComponent(path)) && (r.query === null || r.query === query),
    );
  };
};
const proxyPasses = proxy("socket-proxy");
const autohealPasses = proxy("autoheal-proxy");
const containerId = "0123456789abcdef".repeat(4);

const siteConfig = (...profiles: string[]) =>
  JSON.parse(
    spawnSync(
      "docker",
      [
        "compose",
        "--project-directory",
        "deploy",
        "-f",
        "deploy/compose.yml",
        "--env-file",
        "/dev/null",
        "-p",
        "fb-site-a",
        ...profiles.flatMap((p) => ["--profile", p]),
        "config",
        "--format",
        "json",
      ],
      { cwd: new URL("../../../", import.meta.url), env: { ...process.env, SITE_ID: "a" }, encoding: "utf8" },
    ).stdout,
  ) as {
    services: Record<
      string,
      { container_name?: string; image?: string; labels?: Record<string, string>; healthcheck?: { test: string[] } }
    >;
    configs: Record<string, { content: string }>;
  };

test("the socket proxy passes every Docker call the agent makes, inspect included for every site container", async () => {
  const names = Object.entries(siteConfig("site", "simulate").services).map(
    ([s, c]) => c.container_name ?? `fb-site-a-${s}-1`,
  );
  const calls: [string, string][] = [];
  const api = dockerApi("http://socket-proxy:2375", async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push([init?.method ?? "GET", url]);
    if (url.includes("/containers/json"))
      return Response.json(
        names.map((n) => ({ Names: [`/${n}`], Labels: { "com.docker.compose.project": "fb-site-a" } })),
      );
    return url.endsWith("/json") ? Response.json({ RestartCount: 0, State: { Status: "running" } }) : new Response("");
  });
  await api.restart("fb-a-appserver");
  await api.containers("fb-site-a");
  assert.equal(calls.length, 2 + names.length);
  for (const [method, url] of calls) assert.ok(proxyPasses(method, url), `${method} ${url}`);
});

test("the socket proxy refuses every Docker call the agent does not make", () => {
  for (const [method, url] of [
    ["POST", "/containers/create"],
    ["POST", "/containers/fb-a-appserver/exec"],
    ["POST", "/exec/abc/start"],
    ["GET", "/images/json"],
    ["POST", "/containers/x%2F..%2Fcreate/restart"],
    ["POST", "/containers/fb-a-appserver/restart/../../create"],
    ["POST", "/containers/fb-b-appserver/restart"],
    ["GET", "/containers/fb-a-appserver/logs"],
    ["GET", "/containers/fb-a-b-appserver/logs"],
    ["POST", "/containers/fb-central-central-1/restart"],
    ["GET", "/containers/fb-central-db-1/logs"],
    ["POST", "/containers/fb-site-a-socket-proxy-1/restart"],
    ["GET", "/containers/json?all=1"],
    ["GET", "/containers/fb-b-appserver/json"],
    ["GET", "/containers/fb-a-b-appserver/json"],
    ["GET", `/containers/${containerId}/json`],
    [
      "GET",
      `/containers/json?all=1&filters=${encodeURIComponent('{"label":["com.docker.compose.project=fb-site-b"]}')}`,
    ],
  ])
    assert.ok(!proxyPasses(method!, url!), `${method} ${url}`);
  assert.ok(
    !proxy("socket-proxy", "a.b")("POST", "/containers/fb-axb-appserver/restart"),
    "a site id with regex characters widens the proxy",
  );
});

test("autoheal's proxy passes only the container list and restart by id", () => {
  assert.ok(autohealPasses("GET", '/containers/json?filters={"health":["unhealthy"],"label":["autoheal-a=true"]}'));
  assert.ok(autohealPasses("POST", `/containers/${containerId}/restart?t=10`));
  for (const [method, url] of [
    ["POST", "/containers/create"],
    ["POST", `/containers/${containerId}/exec`],
    ["GET", `/containers/${containerId}/logs`],
    ["GET", "/images/json"],
    ["POST", `/containers/${containerId}/restart/../../create`],
  ])
    assert.ok(!autohealPasses(method!, url!), `${method} ${url}`);
});

test("each Docker proxy carries the hash of its rules, so a rule change recreates it on the next up", () => {
  const services = siteConfig("site", "simulate").services;
  for (const name of ["socket-proxy", "autoheal-proxy", "simulator-proxy"]) {
    assert.equal(
      services[name]?.labels?.["fb.rules-hash"],
      createHash("sha256").update(configOf(compose, name)).digest("hex").slice(0, 12),
      name,
    );
  }
});

test(
  "the simulator's proxy, run as haproxy, passes only the device stop and start and this site's agent and collector link changes",
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "simulator-proxy-"));
    const { configs, services } = siteConfig("site", "simulate");
    writeFileSync(join(dir, "haproxy.cfg"), configs["simulator-proxy"]!.content);
    mkdirSync(join(dir, "run"));
    const docker = createServer((req, res) => {
      req.resume().on("end", () => res.writeHead(204).end());
    }).listen(join(dir, "docker.sock"));
    const run = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "-v",
        `${dir}/docker.sock:/var/run/docker.sock`,
        "-v",
        `${dir}/haproxy.cfg:/usr/local/etc/haproxy/haproxy.cfg.template:ro`,
        "-v",
        `${dir}/run:/run/simulator`,
        services["simulator-proxy"]!.image!,
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    const call = (method: string, path: string, body = "") =>
      new Promise<number>((resolve, reject) => {
        request(
          {
            socketPath: join(dir, "run/docker.sock"),
            method,
            path,
            headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        )
          .on("error", reject)
          .end(body);
      });
    const container = (name: string) => JSON.stringify({ Container: name });
    try {
      // the proxy binds the socket as root with mode 600; a non-root CI runner could not connect
      await vi.waitFor(
        () => {
          const chmod = spawnSync("docker", ["exec", run.stdout.trim(), "chmod", "666", "/run/simulator/docker.sock"]);
          if (chmod.status !== 0) throw new Error("socket not bound yet");
          return call("GET", "/_ping");
        },
        { timeout: 30_000, interval: 200 },
      );
      for (const [method, path, body, status] of [
        ...["stop", "start"].map((a) => ["POST", `/containers/fb-site-a-device-1/${a}`, "", 204] as const),
        ...["disconnect", "connect"].flatMap((a) =>
          ["fb-site-a-agent-1", "fb-a-collector"].map(
            (c) => ["POST", `/networks/fb-central_default/${a}`, container(c), 204] as const,
          ),
        ),
        ["POST", "/containers/fb-site-b-device-1/stop", "", 403],
        ["POST", "/containers/fb-a-appserver/stop", "", 403],
        ["POST", "/containers/fb-site-a-device-1/kill", "", 403],
        ["POST", "/networks/bridge/disconnect", container("fb-site-a-agent-1"), 403],
        ["POST", "/networks/fb-central_default/disconnect", container("fb-site-b-agent-1"), 403],
        ["POST", "/networks/fb-central_default/connect", container("fb-central-db-1"), 403],
        [
          "POST",
          "/networks/fb-central_default/disconnect",
          JSON.stringify({ Container: "fb-site-a-agent-1", Force: true }),
          403,
        ],
        ["POST", "/networks/fb-central_default/disconnect", "", 403],
        ["GET", "/containers/fb-site-a-device-1/json", "", 403],
        ["POST", "/containers/fb-site-a-device-1/exec", "", 403],
        ["POST", "/containers/fb-site-a-device-1/stop/../../create", "", 403],
        ["POST", "/containers/x%2F..%2Fcreate/stop", "", 403],
      ] as const)
        assert.equal(await call(method, path, body), status, `${method} ${path} ${body}`);
    } finally {
      spawnSync("docker", ["rm", "-f", run.stdout.trim()]);
      docker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "the simulator turns unhealthy for autoheal once an agent restart leaves it in the old netns, and its restart rejoins the agent",
  { timeout: 60_000 },
  () => {
    const { labels, healthcheck } = siteConfig("site", "simulate").services.simulator ?? {};
    assert.deepEqual([labels, healthcheck?.test[0]], [{ "autoheal-a": "true" }, "CMD-SHELL"]);
    const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });
    const agent = docker("run", "-d", "oven/bun:1.4.5-alpine", "sleep", "300").stdout.trim();
    const sim = docker(
      "run",
      "-d",
      "--network",
      `container:${agent}`,
      "oven/bun:1.4.5-alpine",
      "sleep",
      "300",
    ).stdout.trim();
    const healthy = () => docker("exec", sim, "sh", "-c", healthcheck?.test[1] ?? "").status === 0;
    try {
      const seen = [healthy()];
      docker("restart", "-t", "0", agent);
      seen.push(healthy());
      docker("restart", "-t", "0", sim);
      assert.deepEqual([...seen, healthy()], [true, false, true]);
    } finally {
      docker("rm", "-f", sim, agent);
    }
  },
);

test("central's compose never takes a site's SIMULATE from the caller's shell or a make argument", () => {
  const bin = mkdtempSync(join(tmpdir(), "fake-docker-"));
  writeFileSync(join(bin, "docker"), '#!/bin/sh\necho "central SIMULATE=[${SIMULATE-unset}]"\n', { mode: 0o755 });
  const root = new URL("../../../", import.meta.url).pathname;
  const run = spawnSync("make", ["-s", "--eval", "probe: ; @$(CENTRAL) config", "probe", "SIMULATE=crash,hang"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SIMULATE: "crash" },
  });
  rmSync(bin, { recursive: true });
  assert.equal(run.stdout.trim(), "central SIMULATE=[unset]", run.stderr);
});

test("make add-site writes SIMULATE only from its command line and only then starts the simulator, and no site compose call takes it from the shell", () => {
  assert.ok(!("simulator" in siteConfig("site").services));
  for (const args of [["SIMULATE=crash,hang"], []]) {
    const dir = mkdtempSync(join(tmpdir(), "add-site-"));
    mkdirSync(join(dir, "deploy"));
    writeFileSync(
      join(dir, "docker"),
      '#!/bin/sh\necho "docker SIMULATE=[${SIMULATE-unset}]"\ncase "$*" in *"--profile simulate"*) echo simulator;; esac\n',
      { mode: 0o755 },
    );
    const run = spawnSync(
      "make",
      ["-s", "-f", new URL("../../../Makefile", import.meta.url).pathname, "add-site", "ID=t", ...args],
      { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SIMULATE: "error" } },
    );
    const site = readFileSync(join(dir, "deploy/site-t.env"), "utf8");
    rmSync(dir, { recursive: true });
    assert.deepEqual(
      [site.match(/^SIMULATE=.*$/gm), [...new Set(run.stdout.match(/docker SIMULATE=\[.*\]|simulator/g))]],
      [
        args.length ? ["SIMULATE=crash,hang"] : null,
        ["docker SIMULATE=[unset]", ...(args.length ? ["simulator"] : [])],
      ],
      run.stderr,
    );
  }
});

test("make test gives each worktree its own test database on a free port, so parallel runs do not clash", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const plan = spawnSync("make", ["-n", "test"], { cwd: root, encoding: "utf8" }).stdout;
  const name = `fb-testdb-${root.replace(/\/$/, "").split("/").pop()}`;
  assert.match(plan, new RegExp(`docker run -d --name ${name} .*-p 127\\.0\\.0\\.1::5432 `));
  assert.doesNotMatch(plan, /55432|--name fb-testdb /);
});
