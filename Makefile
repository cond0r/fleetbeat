SHELL := /bin/bash
.DEFAULT_GOAL := help

D := docker compose --project-directory deploy -f deploy/compose.yml
CENTRAL := env -u SIMULATE $(D) $$(grep -qs '^GRAFANA_PASSWORD=' deploy/.env && echo -f deploy/observability.compose.yml) -p fb-central --env-file deploy/.env --profile central
SITE = env -u SIMULATE $(D) $$(grep -q '^CENTRAL_URL=http://central:' deploy/site-$(ID).env && echo -f deploy/site.local.yml) $$(grep -qs '^SIMULATE=.' deploy/site-$(ID).env && echo --profile simulate) -p fb-site-$(ID) --env-file deploy/site-$(ID).env --profile site
SERVER = fb-$(ID)-appserver
TESTDB := fb-testdb-$(notdir $(CURDIR))
NAME ?= $(ID)
DELAY ?= 300ms
LOSS ?= 5%
SQL = $(CENTRAL) exec -T db psql -q -U postgres watch -c

need-id:
	@[[ "$(ID)" =~ ^[a-z0-9-]+$$ ]] || { echo "give ID=<lowercase-id>, e.g. make add-site ID=lisbon-3"; exit 1; }
	@[[ "$(NAME)" != *[:,]* ]] || { echo "NAME cannot contain : or ,"; exit 1; }

help:
	@echo "make setup                     everything from a fresh clone: tools check, install, central, sites $(DEMO_SITES)"
	@echo "make test                      lint, types and all tests, router tests on a throwaway Postgres"
	@echo "make init                      create deploy/.env with fresh secrets"
	@echo "make up                        central + dashboard on http://127.0.0.1:8700"
	@echo "make monitoring                Uptime Kuma (8720)"
	@echo "make observability             Grafana (8730), GlitchTip (8731) and the OpenTelemetry gateway"
	@echo "make add-site ID=lisbon-3 [NAME=] [SIMULATE=crash,hang,...] register a site and start its stack; SIMULATE opts it into simulated faults"
	@echo "make rm-site ID=lisbon-3          stop a site and delete it everywhere"
	@echo "make sites                      list sites and their containers"
	@echo "make admin-token               print the dashboard sign-in token"
	@echo "make viewer                    shared image viewer on http://127.0.0.1:8710 (open two windows)"
	@echo "make viewer-token              print the viewer edit and view tokens"
	@echo "make down                      stop everything (data kept)"
	@echo "make scenario                   run every fault on a throwaway site and check the outcome (about 7 min)"
	@echo ""
	@echo "faults, all with ID=<site>:"
	@echo "  crash | hang | stuck         the app crashes, hangs, or its queue stops (only on a site with SIMULATE)"
	@echo "  device-off | device-on     unplug and replug the device"
	@echo "  cut | reconnect              take the site off the network to central"
	@echo "  slow [DELAY= LOSS=] | fast   bad link with tc netem, and back"
	@echo "  stop-site | start-site         the whole site server goes down and comes back"

DEMO_SITES ?= berlin-1 lisbon-2

tools:
	@for t in docker bun openssl; do command -v $$t >/dev/null || { echo "missing: $$t"; exit 1; }; done
	@docker info >/dev/null 2>&1 || { echo "Docker is not running (start OrbStack or Docker Desktop)"; exit 1; }

setup: tools init
	bun install
	$(MAKE) up
	@for id in $(DEMO_SITES); do [[ -f deploy/site-$$id.env ]] && echo "site $$id exists" || $(MAKE) add-site ID=$$id; done
	@echo "dashboard: http://127.0.0.1:8700  sign in with: make admin-token"

test: tools
	bun run check
	@trap 'docker rm -f $(TESTDB) >/dev/null 2>&1' EXIT INT TERM; \
	docker rm -f $(TESTDB) >/dev/null 2>&1; docker run -d --name $(TESTDB) -e POSTGRES_PASSWORD=test -p 127.0.0.1::5432 postgres:17-alpine >/dev/null; \
	until docker exec $(TESTDB) pg_isready -q -U postgres; do sleep 1; done; \
	port=$$(docker port $(TESTDB) 5432/tcp | head -1 | sed 's/.*://'); TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:$$port/postgres bun run test

init:
	@[[ ! -f deploy/.env ]] || { echo "deploy/.env exists, keeping it"; exit 0; }; \
	umask 077; printf 'DB_PASSWORD=%s\nADMIN_TOKEN=%s\nSITES=\n' "$$(openssl rand -hex 16)" "$$(openssl rand -hex 24)" > deploy/.env; \
	echo "deploy/.env written"
	@grep -q '^METRICS_TOKEN=' deploy/.env || printf 'METRICS_TOKEN=%s\n' "$$(openssl rand -hex 24)" >> deploy/.env

up: init
	$(CENTRAL) up -d --build --wait

monitoring: init
	$(D) -p fb-central --env-file deploy/.env --profile monitoring up -d
	@grep -q '^KUMA_URL=' deploy/.env || printf 'KUMA_URL=http://kuma:3001\nLINK_KUMA=http://127.0.0.1:8720\n' >> deploy/.env
	$(CENTRAL) up -d --wait
	@grep -q '^KUMA_USER=.' deploy/.env || echo "set KUMA_USER and KUMA_PASSWORD in deploy/.env to your Kuma login, then make up, for the outside check in the dashboard"

GLITCHTIP_BOOTSTRAP = from apps.users.models import User; from apps.organizations_ext.models import Organization; from apps.projects.models import Project, ProjectKey; from apps.api_tokens.models import APIToken; u = User.objects.filter(email="admin@example.com").first() or User.objects.create_superuser("admin@example.com", None); o = Organization.objects.get_or_create(slug="sites", defaults={"name": "sites"})[0]; o.users.filter(pk=u.pk).exists() or o.add_user(u); p = Project.objects.get_or_create(slug="sites", organization=o, defaults={"name": "sites"})[0]; t = APIToken.objects.create(user=u, label="dev"); t.add_permissions(["org:read", "project:read", "event:read"]); print(f"GLITCHTIP_DSN=http://{ProjectKey.objects.filter(project=p).first().public_key_hex}@glitchtip:8000/{p.id}\nGLITCHTIP_API_TOKEN={t.token}")
GLITCHTIP_SET_PASSWORD = import os; from apps.users.models import User; u = User.objects.get(email="admin@example.com"); pw = os.environ["GLITCHTIP_PASSWORD"]; u.check_password(pw) or (u.set_password(pw), u.save(update_fields=["password"]))

observability: init
	@for k in GRAFANA_PASSWORD GLITCHTIP_PASSWORD GLITCHTIP_DB_PASSWORD GLITCHTIP_SECRET_KEY INGEST_RELAY_TOKEN; do grep -q "^$$k=" deploy/.env || printf '%s=%s\n' "$$k" "$$(openssl rand -hex 24)" >> deploy/.env; done
	$(CENTRAL) --profile observability up -d --wait glitchtip
	@grep -q '^GLITCHTIP_DSN=.' deploy/.env || { out=$$($(CENTRAL) --profile observability exec -T glitchtip python manage.py shell -c '$(GLITCHTIP_BOOTSTRAP)') && grep -E '^GLITCHTIP_(DSN|API_TOKEN)=.' <<<"$$out" >> deploy/.env; }
	@GLITCHTIP_PASSWORD=$$(sed -n 's/^GLITCHTIP_PASSWORD=//p' deploy/.env) $(CENTRAL) --profile observability exec -T -e GLITCHTIP_PASSWORD glitchtip python manage.py shell -c '$(GLITCHTIP_SET_PASSWORD)'
	$(CENTRAL) --profile observability up -d --build --wait
	@echo "Grafana: http://127.0.0.1:8730 (admin, GRAFANA_PASSWORD in deploy/.env)  GlitchTip: http://127.0.0.1:8731 (admin@example.com, GLITCHTIP_PASSWORD in deploy/.env)"

viewer: init
	@grep -q '^VIEWER_TOKEN=' deploy/.env || printf 'VIEWER_TOKEN=%s\n' "$$(openssl rand -hex 16)" >> deploy/.env
	@grep -q '^VIEWER_VIEW_TOKEN=' deploy/.env || printf 'VIEWER_VIEW_TOKEN=%s\n' "$$(openssl rand -hex 16)" >> deploy/.env
	$(D) -p fb-viewer --env-file deploy/.env --profile viewer up -d --build --wait
	@grep -q '^LINK_VIEWER=' deploy/.env || { printf 'LINK_VIEWER=http://127.0.0.1:8710\n' >> deploy/.env; $(CENTRAL) up -d --wait >/dev/null; }
	@echo "viewer: http://127.0.0.1:8710  tokens: make viewer-token"

viewer-token:
	@sed -n 's/^VIEWER_TOKEN=/edit: /p' deploy/.env
	@sed -n 's/^VIEWER_VIEW_TOKEN=/view: /p' deploy/.env

admin-token:
	@grep '^ADMIN_TOKEN=' deploy/.env | cut -d= -f2-

add-site: need-id init
	@[[ ! -f deploy/site-$(ID).env ]] || { echo "site $(ID) exists"; exit 1; }
	@tok=$$(openssl rand -hex 24); umask 077; \
	printf 'SITE_ID=%s\nSITE_TOKEN=%s\nCENTRAL_URL=%s\nRELEASE=1.4.2\nKUMA_PUSH_URL=%s\n' "$(ID)" "$$tok" "$${CENTRAL_URL:-http://central:8700}" "$(KUMA_PUSH_URL)" > deploy/site-$(ID).env; \
	$(if $(filter command line,$(origin SIMULATE)),printf 'SIMULATE=%s\n' "$$SIMULATE" >> deploy/site-$(ID).env;) \
	awk -v e="$(ID):$(NAME):$$tok" 'BEGIN{FS=OFS="="} /^SITES=/{ $$0 = ($$2=="" ? "SITES=" e : $$0 "," e) } {print}' deploy/.env > deploy/.env.tmp && mv deploy/.env.tmp deploy/.env
	$(CENTRAL) up -d --wait central
	$(SITE) up -d --build
	@echo "site $(ID) started"

rm-site: need-id
	-$(SITE) down -v
	@umask 077; awk -v id="$(ID)" 'BEGIN{FS=OFS="="} /^SITES=/{ n=split($$2,a,","); s=""; for(i=1;i<=n;i++) if (index(a[i], id ":") != 1) s = s (s=="" ? "" : ",") a[i]; $$0 = "SITES=" s } {print}' deploy/.env > deploy/.env.tmp && mv deploy/.env.tmp deploy/.env
	rm -f deploy/site-$(ID).env
	$(SQL) "DELETE FROM scenario_runs WHERE site_id='$(ID)'; DELETE FROM site_heartbeat_hours WHERE site_id='$(ID)'; DELETE FROM site_heartbeats WHERE site_id='$(ID)'; DELETE FROM commands WHERE site_id='$(ID)'; DELETE FROM audit WHERE site_id='$(ID)'; DELETE FROM sites WHERE id='$(ID)';"
	$(CENTRAL) up -d --wait central

sites:
	@$(SQL) "SELECT id, name, health->>'status' AS health, release, round(extract(epoch FROM now() - last_seen)) AS silent_s FROM sites ORDER BY id"
	@docker ps --filter name=fb- --format '{{.Names}}\t{{.Status}}' | sort

down:
	@for f in deploy/site-*.env; do [[ -f "$$f" ]] || continue; id=$$(basename "$$f" .env); id=$${id#site-}; $(MAKE) -s stop-site ID=$$id; done
	$(CENTRAL) --profile monitoring --profile observability stop
	-$(D) -p fb-viewer --env-file deploy/.env --profile viewer stop

crash hang stuck: need-id
	@docker exec $(SERVER) wget -qO- --post-data= http://127.0.0.1:3000/chaos/$(subst hang,unhealthy,$(subst stuck,stuck-queue,$@)) \
	  || { echo "a 404 means simulated faults are off on site $(ID): add SIMULATE=crash,hang,stuck-queue to deploy/site-$(ID).env and recreate the site"; exit 1; }

device-off: need-id
	docker stop fb-site-$(ID)-device-1
device-on: need-id
	docker start fb-site-$(ID)-device-1

cut: need-id
	docker network disconnect fb-central_default fb-site-$(ID)-agent-1
	docker network disconnect fb-central_default fb-$(ID)-collector
reconnect: need-id
	docker network connect fb-central_default fb-site-$(ID)-agent-1
	docker network connect fb-central_default fb-$(ID)-collector

# netem lives in the agent's network namespace; it is gone when the container restarts
slow: need-id
	docker run --rm --net container:fb-site-$(ID)-agent-1 --cap-add NET_ADMIN nicolaka/netshoot \
	  sh -c 'for i in $$(ls /sys/class/net | grep -v lo); do tc qdisc replace dev $$i root netem delay $(DELAY) loss $(LOSS); done'
fast: need-id
	docker run --rm --net container:fb-site-$(ID)-agent-1 --cap-add NET_ADMIN nicolaka/netshoot \
	  sh -c 'for i in $$(ls /sys/class/net | grep -v lo); do tc qdisc del dev $$i root 2>/dev/null; done; true'

scenario:
	bun scripts/scenario.ts

stop-site: need-id
	$(SITE) stop
start-site: need-id
	$(SITE) start

.PHONY: help need-id tools setup test init viewer viewer-token up monitoring observability admin-token add-site rm-site sites down crash hang stuck device-off device-on cut reconnect slow fast stop-site start-site scenario
