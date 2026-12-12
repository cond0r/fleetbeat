# Fleetbeat

Know when your on-prem servers break before your customers do, and let most of them fix themselves.

Fleetbeat watches Docker Compose apps on servers you cannot reach: behind a customer's firewall, a shop router, a factory network. A small agent on each server sends a heartbeat out over HTTPS every 15 seconds. Nothing at the site listens to the outside, so there are no ports to open and no VPN.

![The fleet with one site that lost its link: its heartbeat strip shows the gap, the other two stay green](docs/images/fleet.png)

Live: https://watch.catalinpinte.dev. Anyone can watch the real fleet read-only; restarts, simulations and logs ask for the admin token.

## What you see

Open a site and its first tab is what happened, read from the audit log. After a link cut the outbox drains in order, so the late heartbeats keep their original times and the strip marks them late instead of down.

![porto-3 after reconnecting: Backlog synced, 10 heartbeats arrived late with their original times](docs/images/what-happened.png)

Uptime counts heartbeats, not pings. Trends come from 5-minute buckets of stored heartbeats.

![lisbon-2 with its disk at 91%: uptime by window, 90 days of daily status and host trends](docs/images/trends.png)

## Numbers

| | Measured |
| --- | --- |
| App crashes | back in 0.3 s (restart policy with `init: true`) |
| App hangs | restarted by autoheal in about 16 s |
| Link drops for 2 minutes | nothing lost: the backlog arrives in order with its original times, marked synced late |
| Every fault on a throwaway site | `make scenario` prints pass/fail with measured times |

## Try it in 5 minutes

```sh
make setup                                    # central + two demo sites, berlin-1 and lisbon-2
make add-site ID=porto-3 SIMULATE=crash,hang  # a site that accepts simulated faults
make admin-token                              # sign in at http://127.0.0.1:8700
make crash ID=porto-3                         # red, restarts itself, green; the audit tab shows it
make cut ID=porto-3                           # the site loses its link: yellow, then red
make reconnect ID=porto-3                     # the backlog arrives and the gap is marked late
```

## How it works

- **Outbound only.** The agent pushes heartbeats and asks central for commands every 5 seconds. Central never connects to a site.
- **Self-healing in layers.** The restart policy handles crashes, a healthcheck plus autoheal handles hangs, and a person can restart from the dashboard for everything else.
- **Nothing lost offline.** Heartbeats go into a SQLite outbox first. Central stores each one once, keyed by site, stream and sequence number, so a retry never duplicates anything.
- **Down or only disconnected.** Late heartbeats that fill a gap mean the server kept running and only the link failed. An empty gap with a reset uptime counter means the server was down.
- **Least privilege.** No service gets the Docker socket. Each client talks to its own proxy, which allows a short list of calls: the agent may restart its own app, nothing else.
- **Audited actions.** Every restart has a confirmation, a person, a time and a trace id that follows it from the click to the agent.
- **No personal data in telemetry.** One logger with a field allowlist; unknown fields are dropped and emails and long numbers are scrubbed, on the site and again at central.
- **Watching the watcher.** Uptime Kuma, outside central, expects a push from every site, so a dead central still raises an alert.

More: [architecture](docs/architecture.md), [operations](docs/operations.md), [decisions](docs/decisions.md).

## Repository

```
apps/
  agent/       runs on each appserver: heartbeat, outbox, command poll, Docker through its proxy
  central/     tRPC + Postgres API, OTLP relay, serves the dashboard; schema in src/schema.sql
  appserver/   stand-in site app: /health, opt-in chaos endpoints, fake device
  simulator/   demo-only sidecar: device-off, cut, slow (only on sites with SIMULATE)
  web/         dashboard: React, TanStack Query, Jotai (src/atoms), UI SDK (src/components)
packages/
  telemetry/   logger, request context, traced(), metrics, error reporter, field allowlist
deploy/
  compose.yml                one Compose file, a profile per machine role; proxy rules and collector config inline
  observability.compose.yml  gateway, Loki, Tempo, Prometheus, Grafana, GlitchTip
  site.local.yml             joins a site to central's network when both run on one host
scripts/
  scenario.ts    every fault on a throwaway site, pass/fail table
  edge-check.ts  telemetry survives cut, crash and reconnect
docs/            architecture, operations, decisions (what was chosen and why)
.github/workflows/ci.yml   check, knip, build, agent binary, Postgres tests, Docker builds
```

## What I would cut for a small team

The agent, the outbox, central, the restart policy with autoheal, and Uptime Kuma are the core. The observability stack (collectors, Loki, Tempo, Prometheus, Grafana, GlitchTip) is optional: everything still works without it, and the dashboard says when a log or trace source is missing.

## Next

- Run Uptime Kuma from a second location, so a dead central host is noticed too.
- SMART disk health, hardware temperatures, and a disk-full trend (via OTel `hostmetrics` / `smartctl` on real bare-metal sites), plus disk cleanup by the agent.
- Postgres day partitions for logs and heartbeats; one ClickHouse node for logs when search across sites gets slow (see `docs/decisions.md`).
- Alerts to on-call, one per site state change, quiet hours for yellow.
- Hardware watchdog, BIOS power-on after power loss, provider reset API / IPMI / smart plug for frozen machines.
- Real sign-in with MFA instead of the admin token; signed agent releases with staged rollout.

## License

MIT
