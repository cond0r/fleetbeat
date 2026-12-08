# Fleetbeat

Know when your on-prem servers break before your customers do, and let most of them fix themselves. Self-hosted, outbound only: servers behind NAT push heartbeats over HTTPS, no open ports, no VPN.

## Status

Works today:

- Telemetry package: logger with a field allowlist, request context, spans, metrics, error reporter.
- Central API: Postgres schema, hashed site tokens, heartbeats stored once, commands run at most once.
- Agent: heartbeat every 15 s into a SQLite outbox, command poll every 5 s, Docker only through a proxy.
- Dashboard: live fleet table, site detail, uptime grid with p50/p95/p99, audit and commands.

Next:

- Sample app with /health and opt-in faults, plus a simulator sidecar for link cuts.
- Shared map viewer: live cursors, follow mode and shared regions over Yjs and Hocuspocus.
- Docker Compose deploy: socket proxies, autoheal, restart policies.
- Observability: site collector, Loki, Tempo, Prometheus, Grafana, GlitchTip.
- `make scenario`: every fault on a throwaway site, pass/fail with measured times.

## Development

```sh
bun install
bun run check
bun run test   # set TEST_DATABASE_URL to an empty Postgres database for the router tests
```

MIT license.
