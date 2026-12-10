# Operations

## Toolchain

Bun 1.4.5 (package manager and runtime, pinned in `mise.toml`) and Vite+ 1.8.0.

```sh
bun install
bun run check   # vp check: lint + type check
bun run test    # vp test: Vitest; set TEST_DATABASE_URL to an empty Postgres database to run the router tests too
bun run build   # vp run -r build: dashboard and viewer
bun run agent:binary   # dist/site-agent, one file, no Bun needed on the host
```

## Install per machine

Each machine picks a profile. The Dockerfile has one target per app, so an image holds only that app's bundle.

| Profile | Services | Settings |
| --- | --- | --- |
| `central` | central API + dashboard, Postgres | `DB_PASSWORD`, `ADMIN_TOKEN` (at least 32 characters), `METRICS_TOKEN` (`make init` writes both), `SITES=id:name:token,...`, `CENTRAL_PORT` (8700); optional `OTEL_EXPORTER_OTLP_ENDPOINT`, `GLITCHTIP_DSN`, `LOG_LEVEL`, `KUMA_URL` + `KUMA_USER` + `KUMA_PASSWORD` (outside check per site, filled by `make monitoring`), `LINK_VIEWER`, `LINK_KUMA`, `LINK_GRAFANA`, `LINK_GLITCHTIP` (header links, shown only when set) |
| `site` | appserver, agent (outbox in a volume), OpenTelemetry collector (disk queue in a volume, sends to `CENTRAL_URL` with `SITE_TOKEN`; 4318 only inside the site network), socket proxy, autoheal and its own socket proxy (and the fake device) | `SITE_ID`, `SITE_TOKEN`, `CENTRAL_URL`, `RELEASE`, `KUMA_PUSH_URL`, `OUTBOX_MAX_BYTES` (200 MB), `CENTRAL_TIMEOUT_MS` (15000) |
| `viewer` | viewer server (SQLite in a volume) | `VIEWER_TOKEN` (edit), `VIEWER_VIEW_TOKEN` (read-only), `VIEWER_PORT` (8710) |
| `monitoring` | Uptime Kuma (uptime, push monitor per site) | `KUMA_PORT` (8720) |
| `observability` (with `-f deploy/observability.compose.yml`, `make observability`) | OpenTelemetry gateway (Docker logs of central's host except the site apps, whose logs come through their site's collector; OTLP traces, logs and metrics from central on 4318 and from the site relay on 4319, which needs `INGEST_RELAY_TOKEN` and is the only way to set a `site`; redaction in allowlist mode; disk queue), Prometheus (scrapes central, OTLP metrics with a `site` label), Loki (14 days, `site` as structured metadata), Tempo, Grafana (log lines link to their trace), GlitchTip (errors); points central at the gateway (`OTLP_INGEST_URL`) and GlitchTip | `METRICS_TOKEN`, `GRAFANA_PASSWORD`, `GLITCHTIP_PASSWORD` (GlitchTip sign-in as `admin@example.com`), `GLITCHTIP_DB_PASSWORD`, `GLITCHTIP_SECRET_KEY`, `INGEST_RELAY_TOKEN`, `GLITCHTIP_DSN`, `GLITCHTIP_API_TOKEN` (dev, read-only), all written by `make observability`; `GRAFANA_PORT` (8730), `GLITCHTIP_PORT` (8731) |

Every host needs Docker Compose 2.23.1 or newer (the socket proxies use inline `configs` content). A setting a profile needs and does not get stops that app at start. On a site host without Docker for the agent, run `dist/site-agent` with the same settings plus `HEALTH_URL` and `DOCKER_API`.

```sh
cd deploy
docker compose -p fb-central -f compose.yml --profile central up -d --build     # reads .env
# on this one host, site.local.yml joins the agent to central's network (CENTRAL_URL=http://central:8700)
docker compose -p fb-site-berlin-1 -f compose.yml -f site.local.yml --env-file site-berlin-1.env --profile site up -d --build
VIEWER_TOKEN=demo-token VIEWER_VIEW_TOKEN=demo-view-token docker compose -p fb-viewer -f compose.yml --profile viewer up -d --build
# optional, next to central: Grafana on 8730, GlitchTip on 8731 (secrets, GlitchTip sign-in, project and DSN set up for you)
make -C .. observability
```

Dashboard: http://127.0.0.1:8700. Viewer: http://127.0.0.1:8710, open two windows.

Or with `make` (works the same on a Linux server and in OrbStack or Docker Desktop on a Mac):

```sh
make setup                               # from a fresh clone: checks tools, installs, starts central and two sites
make test                                # lint, types and all tests, router tests on a throwaway Postgres
make observability                       # Grafana, Loki, Tempo, Prometheus, GlitchTip and the OTel gateway; make up keeps them wired; sign-in passwords in deploy/.env
make viewer                              # shared map viewer on http://127.0.0.1:8710, token: make viewer-token
make up                                  # central + dashboard, writes deploy/.env with fresh secrets the first time
make add-site ID=lisbon-3 NAME="Lisbon"   # registers the site with central and starts its stack
make sites                                # health, release and seconds since last heartbeat per site
make rm-site ID=lisbon-3                    # stops it and deletes it everywhere
```

A site on another machine: `CENTRAL_URL=https://central.example make add-site ID=...` writes the site's env file without joining central's local network.

Simulated faults are opt-in per site: `make add-site ID=... SIMULATE=crash,hang,stuck-queue,error,link-cut` writes `SIMULATE` into `deploy/site-<id>.env`, and its agent and appserver offer only those kinds (plus `reset`). An existing site gets the line by hand and a recreate; without it the agent advertises nothing and `/chaos/*` answers 404.

A site with `SIMULATE` also starts the `simulator` sidecar (compose profile `simulate`; demo hosts only, never a real site). It takes `device-off`, `cut` and `slow` (1-10 min; `slow` is 300 ms delay and 5% loss) from the agent, ends each by its own timer or `reset`, and undoes all of them when it starts. It reaches Docker only through its own proxy, which allows stopping and starting this site's device and taking this site's agent and collector off `fb-central_default` and back, nothing else. The agent offers these kinds only while the sidecar answers.

Faults, each with `ID=<site>`:

| Command | What happens |
| --- | --- |
| `make crash` / `make hang` / `make stuck` | the app crashes (restart policy), hangs (autoheal), or its queue stops (yellow); 404 unless the site's `SIMULATE` lists `crash`, `hang` or `stuck-queue` |
| `make device-off` / `make device-on` | the device is unplugged |
| `make cut` / `make reconnect` | the site (agent and collector) loses its link to central; on reconnect the gap is filled and marked synced late |
| `make slow DELAY=400ms LOSS=10%` / `make fast` | bad link through `tc netem` |
| panel `device-off` / `cut` / `slow` | the same three faults from the sidecar, for the chosen minutes |
| `make stop-site` / `make start-site` | the whole site server goes down |

Panel simulations, as the site's table shows them:

| Kind | What it does | What you see | Ends |
| --- | --- | --- | --- |
| `crash` | the appserver throws and exits | red for a few seconds, then `restarted` failing for one heartbeat | restart policy |
| `hang` | the app check is forced to fail, the process stays up | red, `app` failing | autoheal restart (about 45 s), then `restarted` for one heartbeat |
| `stuck-queue` | the oldest waiting item is backdated 15 min | yellow, `queue` failing | restart from the panel (audited with its trace id) or `reset` |
| `error` | an exception is reported, the app keeps running | stays green, a new issue in Problems / GlitchTip | nothing to end |
| `link-cut` | the agent stops heartbeats and polling but keeps recording; no sidecar needed | yellow after 20 s, red after 90 s; on return the gap is backfilled and marked late | the chosen minutes |
| `cut` | the sidecar takes the agent and collector off central's network | as `link-cut`, and logs and traces stop too | the chosen minutes or `reset` |
| `device-off` | the sidecar stops the device container | yellow, `device` failing | the chosen minutes or `reset` |
| `slow` | 300 ms delay and 5% loss on the site's link | green or yellow, slower heartbeats and commands | the chosen minutes or `reset` |
| `reset` | clears `hang` and `stuck-queue` in the app, undoes `cut`, `slow` and `device-off` in the sidecar | green within one heartbeat | at once |

Any restart of a site container shows `restarted` failing (yellow) for one heartbeat (15 s), so a restart is visible even when the app never looked down. `db` and `disk` are real checks with no simulation.

`make scenario` runs every fault above on a throwaway site, checks what central reports after each one, prints a pass/fail table with measured times and exits non-zero on a failure (about 7 minutes).

`bun scripts/edge-check.ts`, after `make observability` with sites berlin-1 (with `SIMULATE=crash`) and lisbon-2, cuts berlin-1, crashes its appserver, restarts its collector while cut, reconnects, and checks within 2 minutes that the spans, log lines, crash issue and call metrics from the cut reached Tempo, Loki, GlitchTip and Prometheus, each log line once and under its own site (about 5 minutes).
