# Architecture

Every connection that crosses the network edge is opened by the site. Nothing at a site listens to the outside.

```
═══════════════ EACH SITE SERVER (behind the site firewall, nothing listens outside) ═══════════════

  appserver (the site's app)                      device
   • /health: DB writable, device reachable,       ▲
     oldest job in the queue, disk                │ latency check
   • sends its spans ──┐
  agent (apps/agent)
   • every 15 s: asks appserver /health, reads container state through its proxy
   • heartbeat → SQLite outbox (OUTBOX_MAX_BYTES, heartbeats only) → central
   • every 5 s: asks central for commands → runs them through its proxy → sends the result
   • sends its spans ──┐
                       ▼
  site-collector fb-<site>-collector (OpenTelemetry Collector)
   • receives spans on 4318, inside the site network only
   • reads this site's Docker log files (agent and appserver)
   • redacts with the field allowlist, derives call metrics, queues on disk

  socket proxies (HAProxy; the only containers that mount docker.sock)
   • socket-proxy    ← agent:     this site's list and inspect, appserver logs, appserver restart
   • autoheal-proxy  ← autoheal:  list, restart by id
   • simulator-proxy ← simulator: device stop and start, link cut (sites with SIMULATE only)
  autoheal: restarts the appserver when its healthcheck fails
  restart: unless-stopped on every service; init: true on appserver, device, agent, simulator

      │ agent: HTTPS /trpc         │ site-collector: HTTPS /otlp     │ agent: HTTPS push
      ▼ outbound only, site token   ▼ same site token                 ▼
═══════════════════════════════════════ CENTRAL SERVER ═══════════════════════════════════════

  central (apps/central: tRPC API + dashboard)
   /trpc  ← agent: heartbeats, polls, sync, results
     • site token (stored hashed, compared in constant time) → the site id comes from the token
     • status: silent 20 s = yellow, 90 s = red; health down = red
   /otlp  ← site-collector: logs, traces, metrics
     • site token → site; exceptions in spans → GlitchTip
     • the rest → gateway, with the verified site ─┐
   /metrics ← Prometheus (procedure durations, heartbeat age, finished commands)
   dashboard ← browser (HttpOnly signed session cookie + x-session header)
                                                  ▼
  gateway (OpenTelemetry Collector)
   • drops any site the sender set, stamps the verified one, redacts again
   • also reads central's own Docker logs
     ├─▶ Loki        logs, 14 days
     ├─▶ Tempo       traces
     └─▶ Prometheus  metrics, 30 days
  Grafana    dashboards over Loki, Tempo and Prometheus (a log line links to its trace)
  GlitchTip  errors: central 5xx, browser crashes, site exceptions
  Postgres   sites, heartbeats (90 days), hourly rollups, commands, audit, errors, scenario runs

══════════════════════ OUTSIDE (best on a second location) ══════════════════════
  Uptime Kuma: each site pushes on every healthy heartbeat; no push = down, even when central is down.
               central only reads its verdict ("outside ✓/✗").
```

| Piece | Made of | Sends | Receives |
| --- | --- | --- | --- |
| agent | this repo (`apps/agent`) | heartbeats (app health, host load, memory, disk, containers, release, machine uptime), command results | commands from central |
| site-collector | OpenTelemetry Collector, config in `deploy/compose.yml` | logs, traces, call metrics | spans from agent and appserver, inside the site only |
| socket-proxy, autoheal-proxy | HAProxy (`tecnativa/docker-socket-proxy`, pinned by digest), allow rules in `deploy/compose.yml` | nothing | Docker API calls from their one client, on a private network |
| central | this repo (`apps/central`) | errors to GlitchTip, telemetry to the gateway | agent calls, collector batches, the dashboard |

The Docker socket is root on the host, so no service of this repo gets it. Each client talks to its own proxy, which forwards only the calls on its list and answers 403 to the rest. They are separate proxies because the rights differ: the agent restarts one container by exact name, while autoheal only knows container ids and so needs restart by any id.

## Status and recovery

| Fault | Caught by | Time |
| --- | --- | --- |
| App crashes | `restart: unless-stopped` + `init: true` | about 0.3 s |
| App hangs | healthcheck + autoheal | about 16 s |
| Link drops | outbox and collector queue keep everything; yellow after 20 s of silence, red after 90 s | backlog arrives on reconnect, marked synced late |
| Site or central goes silent | Uptime Kuma (no push = down) | Kuma's interval |
| Someone decides | restart from the dashboard: confirmation, actor, trace id, audit row | next poll (5 s) |

A gap filled by late heartbeats means the server ran and only the link failed; an empty gap with a reset machine uptime means the server was down.

## One trace per action

```
browser click (new W3C traceparent) → central stores the command and audit row with the trace id
→ agent polls, runs the command under the same trace id, through its proxy
→ agent reports the result → audit "done"; every log line carries the trace id, Grafana links Loki to Tempo
```

## Delivery

| Data | Guarantee | How |
| --- | --- | --- |
| Heartbeats | at least once, stored once | SQLite outbox (`OUTBOX_MAX_BYTES`, oldest dropped first with a notice); `ON CONFLICT (site_id, stream, seq) DO NOTHING`; an older heartbeat never overwrites newer state; a rejected batch is split to isolate the bad item |
| Commands | run at most once, result at least once | `FOR UPDATE SKIP LOCKED`; expire after 10 minutes; the result is kept by the agent and retried until acknowledged |
| Logs, traces, metrics | at least once | collector disk queue; full queue drops the newest; 401/403 drops the batch; 503 retries |
| Kuma push | best effort | a missing push is the alert |

## Postgres

| Table | Holds |
| --- | --- |
| `sites` | id, name, token hash, last seen, release, latest health and host state |
| `site_heartbeats` | every heartbeat, key `(site_id, stream, seq)`, 90 days |
| `site_heartbeat_hours` | one row per site and hour: counts, min/max/sum of load, memory, disk, and histograms of device latency and heartbeat delay; kept current by an `AFTER INSERT` statement trigger |
| `commands` | restart and simulate requests: pending, running, done, failed, expired; trace id |
| `audit` | who, when, which site, what, trace id |
| `central_errors` | central 5xx and browser errors |
| `scenario_runs` | built-in fault scenarios and their steps |

Logs are not stored in Postgres: they go to Loki. Without Loki, the dashboard's log tabs say so.

## Dashboard data

```
tRPC + TanStack Query (unchanged objects stay identical between polls)
→ sitesAtom → one atom per site → one atom per field → memoized cell
```

A poll that changes one value re-renders one cell (`apps/web/test/live-table.test.ts`). Each card and tab sits in its own Suspense and error boundary with a reserved height, so loading and errors do not shift the layout.
