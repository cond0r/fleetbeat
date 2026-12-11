CREATE TABLE IF NOT EXISTS sites (
  id text PRIMARY KEY,
  name text NOT NULL,
  token_hash text NOT NULL,
  last_seen timestamptz,
  release text,
  health jsonb,
  host jsonb
);
CREATE TABLE IF NOT EXISTS commands (
  id bigserial PRIMARY KEY,
  site_id text NOT NULL REFERENCES sites(id),
  kind text NOT NULL CHECK (kind IN ('restart', 'logs', 'diagnostics')),
  target text,
  minutes int,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'expired')),
  picked_at timestamptz,
  finished_at timestamptz,
  output text,
  trace_id text
);
CREATE INDEX IF NOT EXISTS commands_pending ON commands (site_id, requested_at) WHERE status = 'pending';
ALTER TABLE commands DROP CONSTRAINT IF EXISTS commands_kind_check;
ALTER TABLE commands ADD CONSTRAINT commands_kind_check CHECK (kind IN ('restart', 'logs', 'diagnostics', 'simulate'));
CREATE TABLE IF NOT EXISTS audit (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  site_id text,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  trace_id text
);
CREATE INDEX IF NOT EXISTS audit_at ON audit (at DESC);
CREATE INDEX IF NOT EXISTS audit_site ON audit (site_id, id DESC);
ALTER TABLE sites ADD COLUMN IF NOT EXISTS state_at timestamptz;
DROP TABLE IF EXISTS site_logs;
CREATE TABLE IF NOT EXISTS site_heartbeats (
  site_id text NOT NULL REFERENCES sites(id),
  stream text NOT NULL,
  seq bigint NOT NULL,
  at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL,
  release text,
  health jsonb NOT NULL,
  host jsonb NOT NULL,
  PRIMARY KEY (site_id, stream, seq)
);
CREATE INDEX IF NOT EXISTS site_heartbeats_at ON site_heartbeats (site_id, at DESC);
ALTER TABLE site_heartbeats ADD COLUMN IF NOT EXISTS id bigserial;
CREATE INDEX IF NOT EXISTS site_heartbeats_id ON site_heartbeats (site_id, id);
CREATE TABLE IF NOT EXISTS central_errors (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  procedure text,
  status int NOT NULL,
  message text NOT NULL
);
CREATE INDEX IF NOT EXISTS central_errors_at ON central_errors (at DESC);
CREATE TABLE IF NOT EXISTS scenario_runs (
  id bigserial PRIMARY KEY,
  site_id text REFERENCES sites(id),
  scenario text NOT NULL CHECK (scenario IN ('recovery', 'outage', 'errors')),
  requested_by text NOT NULL,
  trace_id text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'passed', 'failed', 'cancelled', 'interrupted')),
  steps jsonb NOT NULL DEFAULT '[]'
);
CREATE UNIQUE INDEX IF NOT EXISTS scenario_runs_running ON scenario_runs (site_id) NULLS NOT DISTINCT WHERE status = 'running';
CREATE INDEX IF NOT EXISTS scenario_runs_site ON scenario_runs (site_id, id DESC);
CREATE OR REPLACE FUNCTION hist_key(v numeric) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN v = 0 THEN '0' ELSE trim_scale(round(c, 1 - floor(log(abs(c)))::int))::text END
  FROM (SELECT least(greatest(v, -1.7e308), 1.7e308) AS c) k
$$;
CREATE OR REPLACE FUNCTION hist_add(a jsonb, b jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(key, n), '{}') FROM (
    SELECT key, sum(value::bigint) AS n FROM (SELECT key, value FROM jsonb_each_text(coalesce(a, '{}')) UNION ALL SELECT key, value FROM jsonb_each_text(coalesce(b, '{}'))) e
    GROUP BY key
  ) s
$$;
CREATE OR REPLACE AGGREGATE hist_sum(jsonb) (sfunc = hist_add, stype = jsonb, initcond = '{}');
CREATE OR REPLACE FUNCTION hist_pct(h jsonb, ps float8[]) RETURNS numeric[] LANGUAGE sql IMMUTABLE AS $$
  WITH b AS (SELECT key::numeric AS v, sum(value::bigint) OVER (ORDER BY key::numeric) AS c FROM jsonb_each_text(h)),
  t AS (SELECT max(c) AS n FROM b)
  SELECT array_agg((SELECT min(b.v) FROM b WHERE b.c >= greatest(1, ceil(u.p * t.n::float8))) ORDER BY u.i)
  FROM t, unnest(ps) WITH ORDINALITY AS u(p, i) WHERE t.n > 0
$$;
CREATE TABLE IF NOT EXISTS site_heartbeat_hours (
  site_id text NOT NULL REFERENCES sites(id),
  hour timestamptz NOT NULL,
  beats int NOT NULL,
  ok int NOT NULL,
  degraded int NOT NULL,
  down int NOT NULL,
  first_at timestamptz NOT NULL,
  load_sum numeric NOT NULL,
  load_n int NOT NULL,
  load_min numeric,
  load_max numeric,
  mem_min numeric,
  mem_max numeric,
  mem_sum numeric NOT NULL,
  disk_min numeric,
  disk_max numeric,
  disk_sum numeric NOT NULL,
  device_hist jsonb NOT NULL,
  delay_hist jsonb NOT NULL,
  PRIMARY KEY (site_id, hour)
);
CREATE OR REPLACE FUNCTION site_heartbeat_hours_sql(src text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT format($q$
    WITH r AS (
      SELECT site_id, date_bin('1 hour', at, 'epoch') AS hour, at, status,
        (host->>'load1')::numeric AS load, (host->>'memPct')::numeric AS mem, (host->>'diskPct')::numeric AS disk,
        CASE WHEN jsonb_typeof(health->'checks'->'device'->'latencyMs') = 'number' THEN hist_key((health->'checks'->'device'->>'latencyMs')::numeric) END AS device,
        hist_key(extract(epoch FROM received_at - at)) AS delay
      FROM %I
    ),
    s AS (SELECT site_id, hour, jsonb_object_agg(k, n) AS h FROM (SELECT site_id, hour, device AS k, count(*) AS n FROM r WHERE device IS NOT NULL GROUP BY 1, 2, 3) c GROUP BY 1, 2),
    d AS (SELECT site_id, hour, jsonb_object_agg(k, n) AS h FROM (SELECT site_id, hour, delay AS k, count(*) AS n FROM r GROUP BY 1, 2, 3) c GROUP BY 1, 2)
    INSERT INTO site_heartbeat_hours AS h (site_id, hour, beats, ok, degraded, down, first_at, load_sum, load_n, load_min, load_max,
      mem_min, mem_max, mem_sum, disk_min, disk_max, disk_sum, device_hist, delay_hist)
    SELECT a.site_id, a.hour, a.beats, a.ok, a.degraded, a.down, a.first_at, a.load_sum, a.load_n, a.load_min, a.load_max,
      a.mem_min, a.mem_max, a.mem_sum, a.disk_min, a.disk_max, a.disk_sum, coalesce(s.h, '{}'), coalesce(d.h, '{}')
    FROM (
      SELECT site_id, hour, count(*) AS beats, count(*) FILTER (WHERE status = 'ok') AS ok, count(*) FILTER (WHERE status = 'degraded') AS degraded,
        count(*) FILTER (WHERE status = 'down') AS down, min(at) AS first_at,
        coalesce(sum(load), 0) AS load_sum, count(load) AS load_n, min(load) AS load_min, max(load) AS load_max,
        min(mem) AS mem_min, max(mem) AS mem_max, coalesce(sum(mem), 0) AS mem_sum, min(disk) AS disk_min, max(disk) AS disk_max, coalesce(sum(disk), 0) AS disk_sum
      FROM r GROUP BY 1, 2
    ) a LEFT JOIN s ON s.site_id = a.site_id AND s.hour = a.hour LEFT JOIN d ON d.site_id = a.site_id AND d.hour = a.hour
    ORDER BY a.site_id, a.hour
    ON CONFLICT (site_id, hour) DO UPDATE SET beats = h.beats + excluded.beats, ok = h.ok + excluded.ok, degraded = h.degraded + excluded.degraded,
      down = h.down + excluded.down, first_at = least(h.first_at, excluded.first_at),
      load_sum = h.load_sum + excluded.load_sum, load_n = h.load_n + excluded.load_n, load_min = least(h.load_min, excluded.load_min), load_max = greatest(h.load_max, excluded.load_max),
      mem_min = least(h.mem_min, excluded.mem_min), mem_max = greatest(h.mem_max, excluded.mem_max), mem_sum = h.mem_sum + excluded.mem_sum,
      disk_min = least(h.disk_min, excluded.disk_min), disk_max = greatest(h.disk_max, excluded.disk_max), disk_sum = h.disk_sum + excluded.disk_sum,
      device_hist = hist_add(h.device_hist, excluded.device_hist), delay_hist = hist_add(h.delay_hist, excluded.delay_hist)
  $q$, src)
$f$;
CREATE OR REPLACE FUNCTION site_heartbeat_hours_add() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE site_heartbeat_hours_sql('new_rows');
  RETURN NULL;
END
$$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'site_heartbeats'::regclass AND tgname = 'site_heartbeat_hours_add') THEN
    LOCK site_heartbeats IN SHARE ROW EXCLUSIVE MODE;
    CREATE TEMP TABLE site_heartbeat_cutoffs AS
      SELECT m.site_id, m.hour + CASE WHEN EXISTS (SELECT FROM site_heartbeat_hours x WHERE x.site_id = m.site_id AND x.hour = m.hour) THEN interval '1 hour' ELSE interval '0' END AS cutoff
      FROM (SELECT site_id, date_bin('1 hour', min(at), 'epoch') AS hour FROM site_heartbeats GROUP BY site_id) m;
    DELETE FROM site_heartbeat_hours h USING site_heartbeat_cutoffs c WHERE h.site_id = c.site_id AND h.hour >= c.cutoff;
    CREATE TEMP VIEW site_heartbeat_backfill AS
      SELECT r.site_id, r.at, r.received_at, r.status, r.health, r.host FROM site_heartbeats r JOIN site_heartbeat_cutoffs c ON c.site_id = r.site_id AND r.at >= c.cutoff;
    EXECUTE site_heartbeat_hours_sql('site_heartbeat_backfill');
    DROP VIEW site_heartbeat_backfill;
    DROP TABLE site_heartbeat_cutoffs;
    CREATE OR REPLACE TRIGGER site_heartbeat_hours_add AFTER INSERT ON site_heartbeats REFERENCING NEW TABLE AS new_rows
      FOR EACH STATEMENT EXECUTE FUNCTION site_heartbeat_hours_add();
  END IF;
END
$$;
