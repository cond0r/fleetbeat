import { test, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAFE_FIELDS } from "@fleetbeat/telemetry";
import { STALE_AFTER_S } from "../../central/src/status.ts";
import { blocks, compose, configOf, read } from "./deploy-helpers.ts";

const gateway = read("deploy/observability.compose.yml");
const collectorConfig = (text: string, name: string) =>
  configOf(text, name)
    .replace(/^.*\n.*\n/, "")
    .replace(/^ {6}/gm, "")
    .replaceAll("$$", "$");

test("central's compose still resolves for an observability install made before the site relay token existed", () => {
  const dir = mkdtempSync(join(tmpdir(), "old-env-"));
  try {
    writeFileSync(
      join(dir, ".env"),
      [
        "DB_PASSWORD",
        "ADMIN_TOKEN",
        "METRICS_TOKEN",
        "GRAFANA_PASSWORD",
        "GLITCHTIP_DB_PASSWORD",
        "GLITCHTIP_SECRET_KEY",
      ]
        .map((k) => `${k}=x\n`)
        .join(""),
    );
    const run = spawnSync(
      "docker",
      [
        "compose",
        "--project-directory",
        "deploy",
        "-f",
        "deploy/compose.yml",
        "-f",
        "deploy/observability.compose.yml",
        "--env-file",
        join(dir, ".env"),
        "--profile",
        "central",
        "config",
        "--quiet",
      ],
      { cwd: new URL("../../../", import.meta.url), encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fleet simulator refuses to derive site tokens without FLEET_SECRET", () => {
  for (const secret of [undefined, ""]) {
    const env = { ...process.env, FLEET_SECRET: secret, SITES: "" };
    const run = spawnSync("bun", ["scripts/fleet.ts", "sites", "1"], {
      cwd: new URL("../../../", import.meta.url),
      env,
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /FLEET_SECRET/);
    assert.equal(run.stdout, "");
  }
});

test("the fleet simulator's longest heartbeat gap stays under the stale threshold", () => {
  const run = spawnSync("bun", ["scripts/fleet.ts", "run", "0"], {
    cwd: new URL("../../../", import.meta.url),
    env: { ...process.env, FLEET_SECRET: "x" },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const longest = Number(/every \d+-(\d+) ms/.exec(run.stdout)?.[1]);
  assert.ok(longest < STALE_AFTER_S * 1000, run.stdout);
});

test(
  "the box collector ships only this site's agent and appserver lines, with the event as body and no personal data",
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "box-collector-"));
    mkdirSync(join(dir, "containers/c"), { recursive: true });
    mkdirSync(join(dir, "out"));
    writeFileSync(join(dir, "config.yaml"), collectorConfig(compose, "site-collector"));
    const personal = { person: "Maria Huber", error: "maria@example.com 12345678 1234 567890" };
    writeFileSync(
      join(dir, "containers/c/c-json.log"),
      [
        { service: "agent", site: "lisbon-2", event: "other site" },
        { service: "central", site: "berlin-1", event: "not a site app" },
        { service: "agent", site: "berlin-1", ...personal },
        { service: "appserver", site: "berlin-1", event: "probe", ...personal },
      ]
        .map(
          (fields) =>
            `${JSON.stringify({ log: `${JSON.stringify(fields)}\n`, stream: "stdout", time: new Date().toISOString() })}\n`,
        )
        .join(""),
    );
    const run = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--user",
        "0",
        "-e",
        "SITE_ID=berlin-1",
        "-e",
        "SITE_TOKEN=t",
        "-e",
        "CENTRAL_URL=http://127.0.0.1:9",
        "-v",
        `${dir}/config.yaml:/etc/otelcol/config.yaml:ro`,
        "-v",
        `${dir}/containers:/var/lib/docker/containers:ro`,
        "-v",
        `${dir}/out:/out`,
        "otel/opentelemetry-collector-contrib:0.166.0",
        "--config=/etc/otelcol/config.yaml",
        "--config=yaml:receivers::file_log::start_at: beginning",
        "--config=yaml:exporters::file::path: /out/logs.json",
        "--config=yaml:service::pipelines::logs::exporters: [file]",
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0, run.stderr);
    try {
      const out = await vi.waitFor(
        () => {
          const text = readFileSync(join(dir, "out/logs.json"), "utf8");
          assert.match(text, /probe/);
          return text;
        },
        { timeout: 30_000, interval: 200 },
      );
      type Out = {
        resourceLogs: {
          scopeLogs: {
            logRecords: {
              body?: { stringValue?: string };
              attributes?: { key: string; value: { stringValue?: string } }[];
            }[];
          }[];
        }[];
      };
      const records = out
        .trim()
        .split("\n")
        .flatMap((l) => (JSON.parse(l) as Out).resourceLogs.flatMap((r) => r.scopeLogs.flatMap((s) => s.logRecords)));
      assert.deepEqual(
        records.map((r) => r.body?.stringValue ?? ""),
        ["", "probe"],
      );
      assert.deepEqual(
        records.map((r) => r.attributes?.find((a) => a.key === "log.file.path")?.value.stringValue),
        Array(2).fill("/var/lib/docker/containers/c/c-json.log"),
      );
      for (const text of ["Maria", "Huber", "maria@example.com", "12345678", "567890", "other site", "not a site app"])
        assert.ok(!out.includes(text), text);
    } finally {
      spawnSync("docker", ["rm", "-f", run.stdout.trim()]);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("box and gateway redact with one list that covers every safe field and scrub pattern; the token stays in env and 4318 stays unpublished", () => {
  const box = collectorConfig(compose, "site-collector");
  const list = (config: string, key: string) =>
    (new RegExp(`${key}: (?:&\\w+ )?\\[(.*)\\]`).exec(config)?.[1] ?? "")
      .split(", ")
      .map((v) => v.replace(/^'(.*)'$/, "$1"));
  for (const key of ["allowed_keys", "blocked_values"])
    assert.deepEqual(list(box, key), list(collectorConfig(gateway, "collector"), key), key);
  const allowed = list(box, "allowed_keys");
  assert.deepEqual(
    [...SAFE_FIELDS, "exception.type", "exception.message", "exception.stacktrace"].filter((k) => !allowed.includes(k)),
    [],
  );
  const scrub = /export function scrub[\s\S]*?\n}/.exec(read("packages/telemetry/src/scrub.ts"))?.[0] ?? "";
  // the collector's RE2 rejects lookbehind and never backtracks, so scrub's backtracking guard stays out of the config
  assert.deepEqual(
    list(box, "blocked_values"),
    [...scrub.matchAll(/\.replace\(\/(?:\(\?:.+?\)\))?(.+?)\/g,/g)].map((m) => m[1]),
  );
  assert.deepEqual(configOf(compose, "site-collector").match(/\$+\{[^{}]*SITE_TOKEN[^{}]*\}/g), ["$${env:SITE_TOKEN}"]);
  assert.doesNotMatch(blocks(compose, "site-collector").find((s) => s.includes("image:")) ?? "ports:", /ports:/);
});
