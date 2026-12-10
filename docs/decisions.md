# Decisions

Each row: what was chosen, what it beat, why, and what would change it.

## Shape

| Decision | Rejected | Why | Revisit when |
|---|---|---|---|
| One small agent per appserver plus one central service, in the same stack as the site app (TypeScript, tRPC, React, Postgres) | Self-hosted Prometheus + Grafana + Loki + Alertmanager as the main tool; Datadog | It acts, not just shows (restart, audited); personal data rules enforced in code and tested; the domain (device, job queue) is first class; one service to run. Datadog is not in-house. | Long-term metric exploration is needed: the optional observability profile already runs Grafana next to it |
| Sites only call out over HTTPS | VPN, inbound ports, SSH from central | Works behind any site firewall with nothing to open at the site | Someone needs a shell on a site: a self-hosted overlay network (Headscale), not open ports |
| Two remote actions: restart, and simulate, which runs only the incident kinds a site's own `SIMULATE` lists (central refuses a kind the site's newest heartbeat does not advertise, and gives the agent no new Docker rights); Docker reached through a socket proxy, on a network only the agent joins, that passes only its own site's container list (filtered by Compose project) and the logs and restart of its own site's server (`fb-<site>-appserver`, matched as exact text); autoheal behind its own proxy on an internal network that passes only container list and restart by id; Docker-facing images pinned by digest | A shell, full Docker socket, the proxy's own switches (allowing restart there also allows container create), autoheal on the raw socket (read-only on a socket still allows every call), on-demand logs and diagnostics; simulated incidents always on, or produced through Docker stop and network rights on the agent | Logs and host state are sent continuously, so an outage's cause is already at central, and an on-demand pull cannot run on a dead machine. A stolen token, or a compromised agent, can restart its own site's server, not another site, central or the machine. autoheal picks containers by id, so its proxy cannot name the site: a compromised autoheal can restart any container on the host, never create, exec or read logs. Simulate is off unless a site opts in, so a real site cannot be broken from the dashboard | A repair that needs more becomes a new allowlisted action |
| The dashboard's admin token is typed in at sign-in and sent once to central, which keeps it in an HttpOnly, SameSite=Strict cookie (`fb-admin`, Secure on https) next to `fb-admin-actor` = `<sid>.<actor>`, both for 12 h and cleared together on sign-out; the browser stores nothing and asks GET /api/session on load; a cookie call must carry `x-session` equal to the cookie's sid, and its audit actor comes from the cookie (scripts keep a bearer token with `x-actor`) | The token in the tab's sessionStorage; localStorage; the actor in a header the browser picks | A script on the page cannot read the token; central, not a browser guess, says whether the session is valid, so a new tab lands on the dashboard; one session per browser: a sign-in in another tab ends this tab's session at its next poll, which shows the new actor or Login; the custom header is also the cross-site request guard | Real sign-in (per-person accounts, MFA) or revocable sessions: an opaque session id in a sessions table replaces the cookie pair |
| Restart policy + healthcheck + autoheal + `init: true` | Restart policy alone | Compose does not restart a container that hangs but stays up; `init` cuts a restart from 10 s to about 0.3 s | Never, it is free |
| Uptime Kuma watches from outside | Only central's own heartbeat check | A dead central cannot alert about itself | Central and Kuma share a host today; move Kuma to a second location |

## Data

| Decision | Rejected | Why | Revisit when |
|---|---|---|---|
| Agent writes heartbeats to a SQLite outbox first, then syncs in order; `site-collector` queues Docker logs and spans on disk | Send and drop on failure; pushing logs through Postgres | Nothing lost when a site goes dark; central stores each heartbeat once per (site, stream, number) so resends are harmless, while logs flow directly through OTLP to Loki | Many services per site or high log volume: raise collector disk queue or move to ClickHouse/VictoriaLogs |
| Outbox capped (200 MB), oldest dropped first, with a notice | Unbounded | The app's disk is for its own data; a long outage must never fill it | A site needs longer offline history: raise `OUTBOX_MAX_BYTES` for that site |
| Scrub on the appserver, and again at central | Trust the agent | A personal field in a log line is caught twice; central never trusts what a site sends | Never |
| Heartbeats and audit in Postgres (90 days); logs in Loki, traces in Tempo | Storing high-volume logs in Postgres | Keeps Postgres lean for fleet state, rollups, commands, and audit while Loki handles log search and retention | Logs pass roughly 50 GB or search across sites gets slow: move to ClickHouse or VictoriaLogs; site state and audit stay in Postgres |
| Late data is shown as late | Hiding the gap or rewriting times | Heartbeats keep the time they were written; a gap of more than 45 s records a `backfill` entry in the audit log and shows delay p95/p99, so an outage is visible afterwards | Never |
| An older heartbeat never overwrites a newer state | Last write wins | Backfill arrives out of order with live data | Never |

## Observability

| Decision | Rejected | Why | Revisit when |
|---|---|---|---|
| One telemetry package: logger, request context, spans, metrics, error reporter, all through the same field allowlist | Each service wiring its own | The personal data rule lives in one place and one test | Never |
| OpenTelemetry spans and a GlitchTip reporter that do nothing unless configured | Always on | Small installs run lean; the same code feeds a full stack when one exists | Grafana or GlitchTip run permanently: set the endpoints |
| Only server errors (5xx) go to the error tracker | Every error | Wrong tokens and bad input are expected; they would bury real faults | Never |
| The dashboard reads only from central: charts from stored heartbeats, warnings from synced logs, central's own calls and server errors from central itself | Reading Grafana or GlitchTip databases, or embedding their screens | Central is what acts (restarts, audit, alerts), so it owns the data it acts on; other tools' tables change between versions and a site may not run them | A tool holds data central lacks and a site needs it daily: read it through that tool's API |
| Uptime Kuma stays independent; central only reads its verdict (`KUMA_URL`) and shows "outside ✓/✗" per site | Kuma depending on central, or central needing Kuma | The outside check must keep working when central is down; the dashboard must keep working without Kuma | Never |
