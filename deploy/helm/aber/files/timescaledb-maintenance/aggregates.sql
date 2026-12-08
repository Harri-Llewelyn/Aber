-- The telemetry rollups (1m -> 5m -> 1h), telemetry_latest, telemetry_horizons, the job that
-- refreshes a late replay and the hours a long stop left, and telemetry_gapfill(), reconciled on
-- every boot. Variables:
--     -v rollup_1m_retain='180 days' -v rollup_5m_retain='1 year' -v rollup_1h_retain='5 years'
--     -v rollup_compress_after='2 days'
-- 'never' (also off, none, disabled) removes a rollup's retention or compression policy without
-- dropping the rollup. The rollups outlive the raw window; Grafana reads this database directly.
-- Reasoning: timescaledb/README.md.
\set ON_ERROR_STOP on

-- The variables cross into PL/pgSQL as GUCs, as retention.sql does, each discarding the row
-- set_config() returns (`\g /dev/null`), as every psql-run file does.
SELECT set_config('aber.rollup_1m_retain', :'rollup_1m_retain', false) \g /dev/null
SELECT set_config('aber.rollup_5m_retain', :'rollup_5m_retain', false) \g /dev/null
SELECT set_config('aber.rollup_1h_retain', :'rollup_1h_retain', false) \g /dev/null
-- Optional: a stack whose chart predates rollup compression passes no value, which keeps the
-- rollups uncompressed as they were.
\if :{?rollup_compress_after}
SELECT set_config('aber.rollup_compress_after', :'rollup_compress_after', false) \g /dev/null
\endif

-- Newest row per (asset, metric), evaluated here so one row per series crosses postgres_fdw rather
-- than a time window. DISTINCT ON is served by idx_telemetry_asset_metric_time.
CREATE OR REPLACE VIEW telemetry_latest AS
SELECT DISTINCT ON (asset_id, metric_name)
       time,
       asset_id,
       metric_name,
       val_double,
       val_string,
       val_bool
  FROM telemetry
 ORDER BY asset_id, metric_name, time DESC;

COMMENT ON VIEW telemetry_latest IS
  'Newest sample per (asset_id, metric_name). Evaluated on this server so postgres_fdw ships one '
  'row per series instead of a whole time window. Backed by idx_telemetry_asset_metric_time.';

-- SUM and COUNT stored, not AVG: the 5m view is built from the 1m, and avg(avg) is wrong across
-- buckets of unequal size. val_string and val_bool as last(): state metrics the alert rules read.
-- WITH NO DATA so a boot does not backfill synchronously.
CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_1m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 minute', time) AS bucket,
       asset_id,
       metric_name,
       sum(val_double)        AS sum_double,
       count(val_double)      AS n_double,
       min(val_double)        AS min_double,
       max(val_double)        AS max_double,
       last(val_double, time) AS last_double,
       last(val_string, time) AS last_string,
       last(val_bool, time)   AS last_bool,
       count(*)               AS n_rows
  FROM telemetry
 GROUP BY bucket, asset_id, metric_name
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', bucket) AS bucket,
       asset_id,
       metric_name,
       sum(sum_double)          AS sum_double,
       sum(n_double)            AS n_double,
       min(min_double)          AS min_double,
       max(max_double)          AS max_double,
       last(last_double, bucket) AS last_double,
       last(last_string, bucket) AS last_string,
       last(last_bool, bucket)   AS last_bool,
       sum(n_rows)              AS n_rows
  FROM telemetry_1m
 GROUP BY 1, 2, 3
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_1h
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 hour', bucket) AS bucket,
       asset_id,
       metric_name,
       sum(sum_double)          AS sum_double,
       sum(n_double)            AS n_double,
       min(min_double)          AS min_double,
       max(max_double)          AS max_double,
       last(last_double, bucket) AS last_double,
       last(last_string, bucket) AS last_string,
       last(last_bool, bucket)   AS last_bool,
       sum(n_rows)              AS n_rows
  FROM telemetry_5m
 GROUP BY 1, 2, 3
WITH NO DATA;

-- Real-time aggregation: the current bucket is served by unioning the raw tail.
ALTER MATERIALIZED VIEW telemetry_1m SET (timescaledb.materialized_only = false);
ALTER MATERIALIZED VIEW telemetry_5m SET (timescaledb.materialized_only = false);
ALTER MATERIALIZED VIEW telemetry_1h SET (timescaledb.materialized_only = false);

-- How many readings each device sent in each bucket, over every metric: History's Overview reads
-- these, one row a device a bucket, ten times fewer than a series rollup at ten metrics. 5m from
-- 1m, kept as long as 1m's source reaches (180 days by default); 1h from the series 1h rollup, so it
-- reaches as far back as that does (5 years). Materialised only: a real-time read would walk the
-- raw tail's index for every device it names. WITH NO DATA: the policies below and
-- backfill_device_rollups() fill them in the background, never a boot.
--
-- A stack that ran an unreleased build of this file built the hourly one from telemetry_device_5m,
-- and kept one backfill row. Rebuilt here, so the definitions below take; nothing released had it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM timescaledb_information.continuous_aggregates
              WHERE view_schema = 'public' AND view_name = 'telemetry_device_1h'
                AND view_definition LIKE '%telemetry_device_5m%') THEN
    DROP MATERIALIZED VIEW public.telemetry_device_1h;
    RAISE NOTICE 'telemetry_device_1h: rebuilt from telemetry_1h, as it is declared now';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'device_rollup_backfill' AND column_name = 'id') THEN
    DROP TABLE public.device_rollup_backfill;
  END IF;
END $$;

CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_device_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', bucket) AS bucket,
       asset_id,
       sum(n_rows) AS n_rows
  FROM telemetry_1m
 GROUP BY 1, 2
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_device_1h
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 hour', bucket) AS bucket,
       asset_id,
       sum(n_rows) AS n_rows
  FROM telemetry_1h
 GROUP BY 1, 2
WITH NO DATA;

ALTER MATERIALIZED VIEW telemetry_device_5m SET (timescaledb.materialized_only = true);
ALTER MATERIALIZED VIEW telemetry_device_1h SET (timescaledb.materialized_only = true);

-- Whether a text or a flag held more than one value in each bucket, for History's marks past raw
-- retention: a flag held both when any_true and not all_true, a text when min_string <> max_string.
-- These compose up the hierarchy, as a count of distinct values would not, so they say that a
-- bucket changed, never how often. Text and flag readings only; 5m from 1m, 1h from 5m.
-- Materialised only: telemetry_changes() reads them for buckets older than raw alone. WITH NO DATA:
-- the policies below and backfill_state_rollups() fill them in the background, never a boot.
CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_state_1m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 minute', time) AS bucket,
       asset_id,
       metric_name,
       bool_or(val_bool)  AS any_true,
       bool_and(val_bool) AS all_true,
       min(val_string)    AS min_string,
       max(val_string)    AS max_string,
       count(*)           AS n_rows
  FROM telemetry
 WHERE val_string IS NOT NULL OR val_bool IS NOT NULL
 GROUP BY bucket, asset_id, metric_name
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_state_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', bucket) AS bucket,
       asset_id,
       metric_name,
       bool_or(any_true)  AS any_true,
       bool_and(all_true) AS all_true,
       min(min_string)    AS min_string,
       max(max_string)    AS max_string,
       sum(n_rows)        AS n_rows
  FROM telemetry_state_1m
 GROUP BY 1, 2, 3
WITH NO DATA;

CREATE MATERIALIZED VIEW IF NOT EXISTS telemetry_state_1h
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '1 hour', bucket) AS bucket,
       asset_id,
       metric_name,
       bool_or(any_true)  AS any_true,
       bool_and(all_true) AS all_true,
       min(min_string)    AS min_string,
       max(max_string)    AS max_string,
       sum(n_rows)        AS n_rows
  FROM telemetry_state_5m
 GROUP BY 1, 2, 3
WITH NO DATA;

ALTER MATERIALIZED VIEW telemetry_state_1m SET (timescaledb.materialized_only = true);
ALTER MATERIALIZED VIEW telemetry_state_5m SET (timescaledb.materialized_only = true);
ALTER MATERIALIZED VIEW telemetry_state_1h SET (timescaledb.materialized_only = true);

-- What is there, not what the policy promises. After the rollups it reads: a view over a missing
-- relation fails the Job. Evaluated here for the reason telemetry_latest is; each min() is an index
-- scan per chunk.
CREATE OR REPLACE VIEW telemetry_horizons AS
SELECT 'telemetry'::text    AS relation, (SELECT min(time)   FROM telemetry)    AS oldest
UNION ALL
SELECT 'telemetry_1m'::text AS relation, (SELECT min(bucket) FROM telemetry_1m) AS oldest
UNION ALL
SELECT 'telemetry_5m'::text AS relation, (SELECT min(bucket) FROM telemetry_5m) AS oldest
UNION ALL
SELECT 'telemetry_1h'::text AS relation, (SELECT min(bucket) FROM telemetry_1h) AS oldest;

COMMENT ON VIEW telemetry_horizons IS
  'Oldest timestamp held by each telemetry resolution -- the raw hypertable and the three rollups. '
  'A NULL oldest means the relation is empty, which is not the same as a resolution that does not '
  'exist. Evaluated on this server so four rows cross postgres_fdw rather than a scan.';

DO $$
DECLARE
  disabled CONSTANT text[] := ARRAY['never', 'off', 'disabled', 'none', 'false', '0'];

  -- Must exceed ingestion's 24h window for live readings. An older replay is refreshed by
  -- refresh_requested_rollups() below, from the hours ingestion records once a reading is older
  -- than ROLLUP_POLICY_REACH_SECONDS, which must stay at least an hour inside this. So are the
  -- hours a policy never reached because it did not run for longer than this.
  -- Cheap: only buckets the invalidation log marks are refreshed.
  late_data CONSTANT interval := INTERVAL '25 hours';

  spec     record;
  raw_val  text;
  retain   interval;
  compress interval;
  chunk    interval;
  enabled  boolean;
BEGIN
  -- Compression of the rollups. Refresh reaches back late_data, and a compressed bucket is still
  -- refreshable, but compressing inside that window would rewrite a chunk on every refresh, so the
  -- setting has to clear it.
  raw_val := btrim(coalesce(current_setting('aber.rollup_compress_after', true), ''));
  IF raw_val <> '' AND NOT (lower(raw_val) = ANY (disabled)) THEN
    BEGIN
      compress := raw_val::interval;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'aber.rollup_compress_after is ''%'', which is not a PostgreSQL interval.', raw_val;
    END;
    IF compress <= late_data THEN
      RAISE EXCEPTION
        'timescaledb.rollups.compressAfter is %, which is inside the % the refresh reaches back for '
        'late data. Set it longer than that, e.g. ''2 days''.', compress, late_data;
    END IF;
  END IF;

  FOR spec IN
    SELECT * FROM (VALUES
      -- chunk_width is set, not inherited: a rollup is created with ten times the raw interval, and
      -- a chunk compresses only once all of it is older than compressAfter.
      ('telemetry_1m', INTERVAL '1 minute',  INTERVAL '1 minute',  'aber.rollup_1m_retain', INTERVAL '1 day',   'asset_id, metric_name'),
      ('telemetry_5m', INTERVAL '5 minutes', INTERVAL '5 minutes', 'aber.rollup_5m_retain', INTERVAL '7 days',  'asset_id, metric_name'),
      -- The 1h view refreshes every five minutes, not hourly; end_offset still holds back the open bucket.
      ('telemetry_1h', INTERVAL '1 hour',    INTERVAL '5 minutes', 'aber.rollup_1h_retain', INTERVAL '30 days', 'asset_id, metric_name'),
      -- The device rollups keep the series rollup of their width's retention, never less than the
      -- one they count, so coverage reaches as far back as the readings it counts.
      ('telemetry_device_5m', INTERVAL '5 minutes', INTERVAL '5 minutes', 'aber.rollup_5m_retain', INTERVAL '7 days',  'asset_id'),
      ('telemetry_device_1h', INTERVAL '1 hour',    INTERVAL '5 minutes', 'aber.rollup_1h_retain', INTERVAL '30 days', 'asset_id'),
      -- The state rollups keep the series rollup of their width's retention, as the device ones do.
      ('telemetry_state_1m', INTERVAL '1 minute',  INTERVAL '1 minute',  'aber.rollup_1m_retain', INTERVAL '1 day',   'asset_id, metric_name'),
      ('telemetry_state_5m', INTERVAL '5 minutes', INTERVAL '5 minutes', 'aber.rollup_5m_retain', INTERVAL '7 days',  'asset_id, metric_name'),
      ('telemetry_state_1h', INTERVAL '1 hour',    INTERVAL '5 minutes', 'aber.rollup_1h_retain', INTERVAL '30 days', 'asset_id, metric_name')
    ) AS t(view_name, bucket_width, schedule, guc, chunk_width, segment_by)
  LOOP
    raw_val := btrim(coalesce(current_setting(spec.guc, true), ''));
    retain  := NULL;

    IF raw_val <> '' AND NOT (lower(raw_val) = ANY (disabled)) THEN
      BEGIN
        retain := raw_val::interval;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION
          '% is ''%'', which is not a PostgreSQL interval. Use a form like ''180 days'' or '
          '''5 years'', or ''never'' to keep this rollup indefinitely.', spec.guc, raw_val;
      END;
    END IF;

    -- Removed and re-added: add_* with a policy present at different arguments emits a notice and does
    -- nothing.
    PERFORM remove_continuous_aggregate_policy(spec.view_name, if_exists => TRUE);
    PERFORM add_continuous_aggregate_policy(
      spec.view_name,
      start_offset      => late_data,
      -- One full bucket, so a bucket still being written is never materialised.
      end_offset        => spec.bucket_width,
      schedule_interval => spec.schedule
    );

    PERFORM remove_retention_policy(spec.view_name, if_exists => TRUE);
    IF retain IS NOT NULL THEN
      PERFORM add_retention_policy(spec.view_name, retain);
      RAISE NOTICE 'rollup %: buckets older than % are dropped', spec.view_name, retain;
    ELSE
      RAISE NOTICE 'rollup %: retained indefinitely', spec.view_name;
    END IF;

    -- Chunks created from now on; a wider chunk already open keeps its span until it closes.
    SELECT d.time_interval INTO chunk
      FROM timescaledb_information.continuous_aggregates c
      JOIN timescaledb_information.dimensions d
        ON d.hypertable_schema = c.materialization_hypertable_schema
       AND d.hypertable_name   = c.materialization_hypertable_name
     WHERE c.view_name = spec.view_name;
    IF chunk IS DISTINCT FROM spec.chunk_width THEN
      PERFORM set_chunk_time_interval(spec.view_name::regclass, spec.chunk_width);
    END IF;

    -- The columnstore, segmented by series as the raw hypertable is (retention.sql), so a
    -- dashboard's one-series read decompresses one segment. Set once: re-issuing it raises once
    -- compressed chunks exist. Existing compressed chunks stay compressed when the policy is off.
    SELECT c.compression_enabled INTO enabled
      FROM timescaledb_information.continuous_aggregates c WHERE c.view_name = spec.view_name;
    IF compress IS NOT NULL AND NOT coalesce(enabled, false) THEN
      EXECUTE format('ALTER MATERIALIZED VIEW %I SET (timescaledb.enable_columnstore = true, '
                     'timescaledb.segmentby = %L, timescaledb.orderby = %L)',
                     spec.view_name, spec.segment_by, 'bucket DESC');
    END IF;
    CALL remove_columnstore_policy(spec.view_name, if_exists => TRUE);
    IF compress IS NOT NULL THEN
      CALL add_columnstore_policy(spec.view_name, after => compress);
      RAISE NOTICE 'rollup %: chunks of %, compressed once older than %', spec.view_name, spec.chunk_width, compress;
    ELSE
      RAISE NOTICE 'rollup %: chunks of %, not compressed', spec.view_name, spec.chunk_width;
    END IF;
  END LOOP;

  RAISE NOTICE 'telemetry rollups reconciled (1m -> 5m -> 1h, real-time aggregation on; per device 5m -> 1h '
               'and text and flag states 1m -> 5m -> 1h, materialised only).';
END $$;

-- Hours of telemetry written later than the refresh policies reach back, recorded by ingestion (as
-- ingest_writer, INSERT only, so ON CONFLICT names no target) for refresh_requested_rollups().
-- claimed_at is set when the job takes a row; one waiting row per window.
CREATE TABLE IF NOT EXISTS public.rollup_refresh_requests (
    window_start timestamptz NOT NULL,
    window_end   timestamptz NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    claimed_at   timestamptz,
    CONSTRAINT rollup_refresh_requests_window CHECK (window_end > window_start)
);
CREATE UNIQUE INDEX IF NOT EXISTS rollup_refresh_requests_waiting
    ON public.rollup_refresh_requests (window_start, window_end)
 WHERE claimed_at IS NULL;

COMMENT ON TABLE public.rollup_refresh_requests IS
  'Windows of telemetry written later than the rollup refresh policies reach back (a gateway''s '
  'replay after an outage), recorded by ingestion and refreshed in every rollup by '
  'refresh_requested_rollups(). A row is deleted once its window is refreshed.';

-- The newest successful run of each rollup's refresh policy that refresh_requested_rollups() has
-- seen. By rollup, not by job: a boot removes and re-adds every policy. Kept across boots.
CREATE TABLE IF NOT EXISTS public.rollup_policy_runs (
    view_name    text PRIMARY KEY,
    last_success timestamptz NOT NULL
);

COMMENT ON TABLE public.rollup_policy_runs IS
  'The newest successful run of each rollup''s refresh policy that refresh_requested_rollups() has '
  'seen, so the hours a policy never reached after a stop longer than its reach are found.';

-- Records in rollup_refresh_requests each hour a refresh policy never reached because it did not
-- run for longer than it reaches back, as after a stop: from an hour before its last seen run's
-- window ended to an hour past its next run's start, which covers a run of up to an hour and the
-- buckets' alignment. Only hours holding a raw reading, a probe each, and none older than raw.
CREATE OR REPLACE FUNCTION public.record_missed_rollup_hours(rollups text[])
RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $fn$
DECLARE
    v_policy record;
    v_from   timestamptz;
    v_to     timestamptz;
    v_raw    interval;
    v_hour   timestamptz;
    v_added  integer;
    v_count  integer := 0;
BEGIN
    FOR v_policy IN
        SELECT p.view_name, p.finished,
               public.time_bucket(INTERVAL '1 hour', r.last_success - p.end_offset) - INTERVAL '1 hour' AS missed_from,
               public.time_bucket(INTERVAL '1 hour', p.finished - p.start_offset) + INTERVAL '1 hour' AS missed_to
          FROM (SELECT format('%I.%I', j.hypertable_schema, j.hypertable_name) AS view_name,
                       (j.config ->> 'start_offset')::interval AS start_offset,
                       (j.config ->> 'end_offset')::interval AS end_offset,
                       s.last_successful_finish AS finished
                  FROM timescaledb_information.jobs j
                  JOIN timescaledb_information.job_stats s ON s.job_id = j.job_id
                 WHERE j.proc_name = 'policy_refresh_continuous_aggregate'
                   AND s.last_successful_finish > '-infinity') p
          LEFT JOIN public.rollup_policy_runs r ON r.view_name = p.view_name
         WHERE p.view_name = ANY (rollups)
    LOOP
        IF v_policy.missed_from < v_policy.missed_to THEN
            v_from := LEAST(v_from, v_policy.missed_from);
            v_to   := GREATEST(v_to, v_policy.missed_to);
        END IF;
        INSERT INTO public.rollup_policy_runs (view_name, last_success)
        VALUES (v_policy.view_name, v_policy.finished)
        ON CONFLICT (view_name) DO UPDATE SET last_success = EXCLUDED.last_success;
    END LOOP;
    IF v_from IS NULL THEN
        RETURN 0;
    END IF;

    SELECT w.raw_window INTO v_raw FROM public.telemetry_raw_window w;
    IF v_raw IS NOT NULL THEN
        v_from := GREATEST(v_from, public.time_bucket(INTERVAL '1 hour', now() - v_raw) + INTERVAL '1 hour');
    END IF;
    -- The next hour holding a reading, so a stop's empty hours cost one probe in all.
    v_hour := v_from;
    LOOP
        SELECT public.time_bucket(INTERVAL '1 hour', min(t."time")) INTO v_hour
          FROM public.telemetry t
         WHERE t."time" >= v_hour AND t."time" < v_to;
        EXIT WHEN v_hour IS NULL;
        INSERT INTO public.rollup_refresh_requests (window_start, window_end)
        VALUES (v_hour, v_hour + INTERVAL '1 hour')
        ON CONFLICT DO NOTHING;
        GET DIAGNOSTICS v_added = ROW_COUNT;
        v_count := v_count + v_added;
        v_hour := v_hour + INTERVAL '1 hour';
    END LOOP;
    RAISE LOG 'record_missed_rollup_hours: a refresh policy did not run for longer than it reaches back; '
              '% hour(s) holding readings between % and % recorded', v_count, v_from, v_to;
    RETURN v_count;
END $fn$;
REVOKE ALL ON FUNCTION public.record_missed_rollup_hours(text[]) FROM PUBLIC;

-- Records the hours a long stop left, then refreshes each recorded window in every rollup, parents
-- first. Rows are claimed and committed before any refresh, so a reading committed meanwhile
-- records its window again for the next run;
-- a failed run leaves its rows claimed and the next takes them. No SET clause: a procedure with one
-- runs atomically, and refresh_continuous_aggregate() refuses to run there. Nothing older than the
-- raw window is refreshed: rebuilt from a dropped range, a bucket would lose every other series.
CREATE OR REPLACE PROCEDURE public.refresh_requested_rollups(job_id integer, config jsonb)
LANGUAGE plpgsql
AS $proc$
DECLARE
    v_rollups CONSTANT text[] := ARRAY['public.telemetry_1m', 'public.telemetry_5m', 'public.telemetry_1h',
                                       'public.telemetry_device_5m', 'public.telemetry_device_1h',
                                       'public.telemetry_state_1m', 'public.telemetry_state_5m', 'public.telemetry_state_1h'];
    v_rollup  text;
    v_window  record;
    v_raw     interval;
    v_floor   timestamptz := '-infinity';
    v_done    integer := 0;
BEGIN
    -- Caught so a failure leaves ingestion's windows refreshed. No refresh inside: one refuses to
    -- run in a block that catches.
    BEGIN
        PERFORM public.record_missed_rollup_hours(v_rollups);
    EXCEPTION WHEN others THEN
        RAISE WARNING 'refresh_requested_rollups: the hours the refresh policies missed were not recorded: %', SQLERRM;
    END;
    UPDATE public.rollup_refresh_requests
       SET claimed_at = pg_catalog.now()
     WHERE claimed_at IS NULL;
    COMMIT;

    SELECT w.raw_window INTO v_raw FROM public.telemetry_raw_window w;
    IF v_raw IS NOT NULL THEN
        v_floor := public.time_bucket(INTERVAL '1 hour', pg_catalog.now() - v_raw) + INTERVAL '1 hour';
    END IF;

    FOR v_window IN
        SELECT DISTINCT r.window_start, r.window_end
          FROM public.rollup_refresh_requests r
         WHERE r.claimed_at IS NOT NULL
         ORDER BY r.window_start, r.window_end
    LOOP
        IF v_window.window_end > v_floor THEN
            FOREACH v_rollup IN ARRAY v_rollups LOOP
                CALL public.refresh_continuous_aggregate(
                    v_rollup::regclass, GREATEST(v_window.window_start, v_floor), v_window.window_end);
            END LOOP;
            v_done := v_done + 1;
        ELSE
            RAISE LOG 'refresh_requested_rollups: % .. % is older than the raw window (%); not refreshed',
                v_window.window_start, v_window.window_end, v_raw;
        END IF;
        DELETE FROM public.rollup_refresh_requests r
         WHERE r.claimed_at IS NOT NULL
           AND r.window_start = v_window.window_start AND r.window_end = v_window.window_end;
        COMMIT;
    END LOOP;
    IF v_done > 0 THEN
        RAISE LOG 'refresh_requested_rollups: % window(s) of late telemetry refreshed in %', v_done, v_rollups;
    END IF;
END $proc$;
REVOKE ALL ON PROCEDURE public.refresh_requested_rollups(integer, jsonb) FROM PUBLIC;

-- TimescaleDB's scheduler runs it, as it runs the policies above; found by name so a second boot
-- re-schedules rather than adds.
DO $$
DECLARE
  schedule CONSTANT interval := INTERVAL '5 minutes';
  v_job    integer;
BEGIN
  SELECT j.job_id INTO v_job FROM timescaledb_information.jobs j
   WHERE j.proc_schema = 'public' AND j.proc_name = 'refresh_requested_rollups'
   ORDER BY j.job_id LIMIT 1;
  IF v_job IS NULL THEN
    SELECT add_job('public.refresh_requested_rollups', schedule) INTO v_job;
  ELSE
    PERFORM alter_job(v_job, schedule_interval => schedule, scheduled => true);
  END IF;
  RAISE NOTICE 'late replays (job %): every % the rollups are refreshed over the windows ingestion '
               'recorded in rollup_refresh_requests', v_job, schedule;
END $$;

-- How far back each device rollup is filled: their policies refresh the last 25 hours, and
-- backfill_device_rollups() walks each back from inside that to its own source's oldest bucket, a
-- chunk at a time. A row a rollup, kept across boots; `reached` NULL until its first chunk, `done` once
-- nothing older is left to count, `chunk_ms` its last chunk's time.
CREATE TABLE IF NOT EXISTS public.device_rollup_backfill (
    view_name   text PRIMARY KEY,
    source      text NOT NULL,
    chunk       interval NOT NULL,
    reached     timestamptz,
    done        boolean NOT NULL DEFAULT false,
    chunk_ms    integer,
    updated_at  timestamptz
);
-- Six hours of telemetry_1m (3.6 million rows at the storage basis) or a week of telemetry_1h
-- (1.7 million): each a few seconds, so one run never holds the historian long.
INSERT INTO public.device_rollup_backfill (view_name, source, chunk) VALUES
  ('telemetry_device_5m', 'telemetry_1m', INTERVAL '6 hours'),
  ('telemetry_device_1h', 'telemetry_1h', INTERVAL '7 days')
ON CONFLICT (view_name) DO UPDATE SET source = EXCLUDED.source, chunk = EXCLUDED.chunk;

COMMENT ON TABLE public.device_rollup_backfill IS
  'How far back backfill_device_rollups() has filled each device rollup from its source, and '
  'whether it is done. chunk_ms is its last chunk''s time.';

-- The next chunk to fill: the `chunk` before `reached` (`start_at` before the first), hour aligned
-- and never older than the hour holding `oldest`, the source's oldest bucket. `done` once nothing
-- older is left; no window then. A refresh over a range its source has dropped would empty it.
CREATE OR REPLACE FUNCTION public.device_backfill_window(
    reached timestamptz, oldest timestamptz, chunk interval, start_at timestamptz,
    OUT from_ts timestamptz, OUT to_ts timestamptz, OUT done boolean)
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
  WITH b AS (
    SELECT public.time_bucket(INTERVAL '1 hour', coalesce(reached, start_at)) AS upto,
           public.time_bucket(INTERVAL '1 hour', oldest) AS floor
  )
  SELECT CASE WHEN b.floor IS NULL OR b.upto <= b.floor THEN NULL ELSE GREATEST(b.upto - chunk, b.floor) END,
         CASE WHEN b.floor IS NULL OR b.upto <= b.floor THEN NULL ELSE b.upto END,
         b.floor IS NULL OR b.upto - chunk <= b.floor
    FROM b;
$fn$;

-- Fills each device rollup one chunk older a run, 5m then 1h, each from its own source, and
-- commits after each. No SET clause, as refresh_requested_rollups() has none.
CREATE OR REPLACE PROCEDURE public.backfill_device_rollups(job_id integer, config jsonb)
LANGUAGE plpgsql
AS $proc$
DECLARE
    -- Where the first chunk ends: an hour inside the policies' late_data above, since a policy
    -- refreshes whole buckets only and so skips the hour it starts inside.
    c_first_to CONSTANT interval := INTERVAL '24 hours';
    v_row    record;
    v_oldest timestamptz;
    v_next   record;
    v_began  timestamptz;
BEGIN
    FOR v_row IN
        SELECT * FROM public.device_rollup_backfill b WHERE NOT b.done ORDER BY b.chunk
    LOOP
        SELECT h.oldest INTO v_oldest FROM public.telemetry_horizons h WHERE h.relation = v_row.source;
        SELECT * INTO v_next FROM public.device_backfill_window(
            v_row.reached, v_oldest, v_row.chunk, pg_catalog.now() - c_first_to);
        IF v_next.from_ts IS NULL THEN
            UPDATE public.device_rollup_backfill SET done = true, updated_at = pg_catalog.now()
             WHERE view_name = v_row.view_name;
            COMMIT;
            RAISE LOG 'backfill_device_rollups: % reaches its source''s oldest bucket', v_row.view_name;
            CONTINUE;
        END IF;
        v_began := pg_catalog.clock_timestamp();
        CALL public.refresh_continuous_aggregate(('public.' || v_row.view_name)::regclass, v_next.from_ts, v_next.to_ts);
        UPDATE public.device_rollup_backfill
           SET reached = v_next.from_ts, done = v_next.done, updated_at = pg_catalog.now(),
               chunk_ms = (extract(epoch FROM pg_catalog.clock_timestamp() - v_began) * 1000)::integer
         WHERE view_name = v_row.view_name;
        COMMIT;
    END LOOP;
END $proc$;
REVOKE ALL ON PROCEDURE public.backfill_device_rollups(integer, jsonb) FROM PUBLIC;

-- Scheduled as refresh_requested_rollups() is, and found by name the same way. Each run fills a
-- chunk of each rollup, a few seconds at the storage basis, so history fills without a long run.
DO $$
DECLARE
  schedule CONSTANT interval := INTERVAL '2 minutes';
  v_job    integer;
BEGIN
  SELECT j.job_id INTO v_job FROM timescaledb_information.jobs j
   WHERE j.proc_schema = 'public' AND j.proc_name = 'backfill_device_rollups'
   ORDER BY j.job_id LIMIT 1;
  IF v_job IS NULL THEN
    SELECT add_job('public.backfill_device_rollups', schedule) INTO v_job;
  ELSE
    PERFORM alter_job(v_job, schedule_interval => schedule, scheduled => true);
  END IF;
  RAISE NOTICE 'device rollups (job %): every % one more chunk of history is counted', v_job, schedule;
END $$;

-- What each device rollup holds, for History's Overview to tell a block not yet counted from one
-- with no reading: its reach, the backfill's (the policies' 25 hours before its first chunk), or
-- where its retention drops buckets if that is later, and its watermark. Read from
-- the catalogue as the owner: no scan, so it is cheap over postgres_fdw.
CREATE OR REPLACE FUNCTION public.telemetry_device_coverage_rows()
RETURNS TABLE (relation text, computed_from timestamptz, computed_to timestamptz, complete boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
  SELECT c.user_view_name::text,
         GREATEST(coalesce(b.reached, public.time_bucket(INTERVAL '1 hour', now() - INTERVAL '25 hours')),
                  now() - (SELECT (j.config ->> 'drop_after')::interval
                             FROM _timescaledb_config.bgw_job j
                            WHERE j.hypertable_id = c.mat_hypertable_id AND j.proc_name = 'policy_retention'
                            LIMIT 1)),
         -- A rollup never refreshed has the earliest timestamp as its watermark: nothing counted.
         (SELECT CASE WHEN w <= 'epoch'::timestamptz THEN '-infinity'::timestamptz ELSE w END
            FROM _timescaledb_functions.to_timestamp(_timescaledb_functions.cagg_watermark(c.mat_hypertable_id)) AS w),
         coalesce(b.done, false)
    FROM _timescaledb_catalog.continuous_agg c
    LEFT JOIN public.device_rollup_backfill b ON b.view_name = c.user_view_name::text
   WHERE c.user_view_schema = 'public' AND c.user_view_name IN ('telemetry_device_5m', 'telemetry_device_1h');
$fn$;
REVOKE ALL ON FUNCTION public.telemetry_device_coverage_rows() FROM PUBLIC;

CREATE OR REPLACE VIEW public.telemetry_device_coverage AS
SELECT * FROM public.telemetry_device_coverage_rows();

COMMENT ON VIEW public.telemetry_device_coverage IS
  'Each device rollup''s reach (computed_from) and watermark (computed_to), and whether its '
  'backfill is done. Two rows from the catalogue, so it is cheap over postgres_fdw.';

-- How far back the state rollups are filled: their policies refresh the last 25 hours, and
-- backfill_state_rollups() walks back from inside that to raw telemetry's oldest reading, a chunk
-- at a time. One row, kept across boots, as device_rollup_backfill keeps one a rollup: the 1-minute
-- rollup's progress, which the 5-minute and hourly ones follow over the same hours.
CREATE TABLE IF NOT EXISTS public.state_rollup_backfill (
    view_name   text PRIMARY KEY,
    chunk       interval NOT NULL,
    reached     timestamptz,
    done        boolean NOT NULL DEFAULT false,
    chunk_ms    integer,
    updated_at  timestamptz
);
-- Six hours of raw telemetry, as the 5-minute device rollup takes six hours of telemetry_1m.
INSERT INTO public.state_rollup_backfill (view_name, chunk) VALUES
  ('telemetry_state_1m', INTERVAL '6 hours')
ON CONFLICT (view_name) DO UPDATE SET chunk = EXCLUDED.chunk;

COMMENT ON TABLE public.state_rollup_backfill IS
  'How far back backfill_state_rollups() has filled the state rollups from raw telemetry, and '
  'whether it is done. chunk_ms is its last chunk''s time.';

-- Fills the state rollups one chunk older a run, the 1-minute one from raw and then the 5-minute
-- and hourly ones over the same hours, parents first, and commits after. Never older than raw's
-- oldest hour: a refresh over a range raw has dropped would empty it. The step is
-- device_backfill_window()'s. No SET clause, as refresh_requested_rollups() has none.
CREATE OR REPLACE PROCEDURE public.backfill_state_rollups(job_id integer, config jsonb)
LANGUAGE plpgsql
AS $proc$
DECLARE
    -- Where the first chunk ends: an hour inside the policies' late_data above, since a policy
    -- refreshes whole buckets only and so skips the hour it starts inside.
    c_first_to CONSTANT interval := INTERVAL '24 hours';
    v_row    record;
    v_oldest timestamptz;
    v_next   record;
    v_began  timestamptz;
BEGIN
    SELECT * INTO v_row FROM public.state_rollup_backfill b
     WHERE b.view_name = 'telemetry_state_1m' AND NOT b.done;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    SELECT min(t."time") INTO v_oldest FROM public.telemetry t;
    SELECT * INTO v_next FROM public.device_backfill_window(
        v_row.reached, v_oldest, v_row.chunk, pg_catalog.now() - c_first_to);
    IF v_next.from_ts IS NULL THEN
        UPDATE public.state_rollup_backfill SET done = true, updated_at = pg_catalog.now()
         WHERE view_name = v_row.view_name;
        COMMIT;
        RAISE LOG 'backfill_state_rollups: the state rollups reach raw telemetry''s oldest hour';
        RETURN;
    END IF;
    v_began := pg_catalog.clock_timestamp();
    CALL public.refresh_continuous_aggregate('public.telemetry_state_1m'::regclass, v_next.from_ts, v_next.to_ts);
    CALL public.refresh_continuous_aggregate('public.telemetry_state_5m'::regclass, v_next.from_ts, v_next.to_ts);
    CALL public.refresh_continuous_aggregate('public.telemetry_state_1h'::regclass, v_next.from_ts, v_next.to_ts);
    UPDATE public.state_rollup_backfill
       SET reached = v_next.from_ts, done = v_next.done, updated_at = pg_catalog.now(),
           chunk_ms = (extract(epoch FROM pg_catalog.clock_timestamp() - v_began) * 1000)::integer
     WHERE view_name = v_row.view_name;
    COMMIT;
END $proc$;
REVOKE ALL ON PROCEDURE public.backfill_state_rollups(integer, jsonb) FROM PUBLIC;

-- Scheduled and found by name as backfill_device_rollups() is.
DO $$
DECLARE
  schedule CONSTANT interval := INTERVAL '2 minutes';
  v_job    integer;
BEGIN
  SELECT j.job_id INTO v_job FROM timescaledb_information.jobs j
   WHERE j.proc_schema = 'public' AND j.proc_name = 'backfill_state_rollups'
   ORDER BY j.job_id LIMIT 1;
  IF v_job IS NULL THEN
    SELECT add_job('public.backfill_state_rollups', schedule) INTO v_job;
  ELSE
    PERFORM alter_job(v_job, schedule_interval => schedule, scheduled => true);
  END IF;
  RAISE NOTICE 'state rollups (job %): every % one more chunk of raw telemetry is rolled up', v_job, schedule;
END $$;

-- Carries the last observation forward across buckets nobody reported in: under report-by-exception
-- a gap means unchanged, not unknown. Plain-SQL gaps-and-islands LOCF over a grid built from the
-- series list, because time_bucket_gapfill() cannot invent a series that returned no rows. Source is
-- the widest rollup no coarser than the bucket; each series is seeded from before the window;
-- is_carried marks a bucket nobody reported in.
CREATE OR REPLACE FUNCTION telemetry_gapfill(
    from_ts      TIMESTAMPTZ,
    to_ts        TIMESTAMPTZ,
    bucket       INTERVAL,
    asset_ids    TEXT[] DEFAULT NULL,
    metric_names TEXT[] DEFAULT NULL
)
RETURNS TABLE (
    bucket_ts   TIMESTAMPTZ,
    asset_id    TEXT,
    metric_name TEXT,
    val_double  DOUBLE PRECISION,
    val_string  TEXT,
    val_bool    BOOLEAN,
    is_carried  BOOLEAN
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $fn$
DECLARE
  source  text;
  tcol    text;
  dcol    text;
  scol    text;
  bcol    text;
  secs    double precision;
  aligned timestamptz;
BEGIN
  secs := extract(epoch FROM bucket);

  IF to_ts <= from_ts THEN
    RAISE EXCEPTION 'telemetry_gapfill: to_ts (%) must be after from_ts (%)', to_ts, from_ts;
  END IF;
  IF secs IS NULL OR secs <= 0 THEN
    RAISE EXCEPTION 'telemetry_gapfill: bucket must be a positive interval, got %', bucket;
  END IF;

  IF    bucket >= INTERVAL '1 hour'    THEN source := 'telemetry_1h';
  ELSIF bucket >= INTERVAL '5 minutes' THEN source := 'telemetry_5m';
  ELSIF bucket >= INTERVAL '1 minute'  THEN source := 'telemetry_1m';
  ELSE                                      source := 'telemetry';
  END IF;

  IF source = 'telemetry' THEN
    tcol := 'time';   dcol := 'val_double';  scol := 'val_string';  bcol := 'val_bool';
  ELSE
    tcol := 'bucket'; dcol := 'last_double'; scol := 'last_string'; bcol := 'last_bool';
  END IF;

  -- Aligned to the epoch grid time_bucket() uses, so a window opening mid-bucket lines up.
  aligned := to_timestamp(floor(extract(epoch FROM from_ts) / secs) * secs);

  RETURN QUERY EXECUTE format($q$
    WITH obs AS (
      SELECT to_timestamp(floor(extract(epoch FROM o.%1$I) / $6) * $6) AS b,
             o.asset_id    AS aid,
             o.metric_name AS mname,
             (array_agg(o.%2$I ORDER BY o.%1$I DESC) FILTER (WHERE o.%2$I IS NOT NULL))[1] AS d,
             (array_agg(o.%3$I ORDER BY o.%1$I DESC) FILTER (WHERE o.%3$I IS NOT NULL))[1] AS s,
             (array_agg(o.%4$I ORDER BY o.%1$I DESC) FILTER (WHERE o.%4$I IS NOT NULL))[1] AS bo
        FROM %5$I o
       WHERE o.%1$I >= $1 AND o.%1$I < $2
         AND ($3::text[] IS NULL OR o.asset_id    = ANY ($3::text[]))
         AND ($4::text[] IS NULL OR o.metric_name = ANY ($4::text[]))
       GROUP BY 1, 2, 3
    ),
    -- telemetry_latest supplies the series silent all window; obs supplies those whose raw history has
    -- aged out but which still have buckets in range.
    series AS (
      SELECT l.asset_id AS aid, l.metric_name AS mname
        FROM telemetry_latest l
       WHERE ($3::text[] IS NULL OR l.asset_id    = ANY ($3::text[]))
         AND ($4::text[] IS NULL OR l.metric_name = ANY ($4::text[]))
       UNION
      SELECT obs.aid, obs.mname FROM obs
    ),
    grid AS (
      SELECT series.aid, series.mname, g.b
        FROM series
        CROSS JOIN generate_series($5, $2, $7::interval) AS g(b)
       WHERE g.b < $2
    ),
    seed AS (
      SELECT series.aid, series.mname,
             (SELECT t.val_double FROM telemetry t
               WHERE t.asset_id = series.aid AND t.metric_name = series.mname
                 AND t.time < $1 AND t.val_double IS NOT NULL
               ORDER BY t.time DESC LIMIT 1) AS d,
             (SELECT t.val_string FROM telemetry t
               WHERE t.asset_id = series.aid AND t.metric_name = series.mname
                 AND t.time < $1 AND t.val_string IS NOT NULL
               ORDER BY t.time DESC LIMIT 1) AS s,
             (SELECT t.val_bool FROM telemetry t
               WHERE t.asset_id = series.aid AND t.metric_name = series.mname
                 AND t.time < $1 AND t.val_bool IS NOT NULL
               ORDER BY t.time DESC LIMIT 1) AS bo
        FROM series
    ),
    joined AS (
      SELECT grid.b, grid.aid, grid.mname, obs.d, obs.s, obs.bo, (obs.b IS NULL) AS empty_bucket
        FROM grid
        LEFT JOIN obs ON obs.aid = grid.aid AND obs.mname = grid.mname AND obs.b = grid.b
    ),
    islands AS (
      SELECT j.*,
             count(j.d)  OVER w AS grp_d,
             count(j.s)  OVER w AS grp_s,
             count(j.bo) OVER w AS grp_bo
        FROM joined j
      WINDOW w AS (PARTITION BY j.aid, j.mname ORDER BY j.b ROWS UNBOUNDED PRECEDING)
    ),
    filled AS (
      SELECT i.b, i.aid, i.mname, i.empty_bucket,
             max(i.d)      OVER (PARTITION BY i.aid, i.mname, i.grp_d)  AS d,
             max(i.s)      OVER (PARTITION BY i.aid, i.mname, i.grp_s)  AS s,
             bool_or(i.bo) OVER (PARTITION BY i.aid, i.mname, i.grp_bo) AS bo
        FROM islands i
    )
    SELECT f.b, f.aid, f.mname,
           coalesce(f.d,  sd.d),
           coalesce(f.s,  sd.s),
           coalesce(f.bo, sd.bo),
           f.empty_bucket
      FROM filled f
      JOIN seed sd ON sd.aid = f.aid AND sd.mname = f.mname
     ORDER BY f.aid, f.mname, f.b
  $q$, tcol, dcol, scol, bcol, source)
  USING from_ts, to_ts, asset_ids, metric_names, aligned, secs, bucket;
END;
$fn$;

COMMENT ON FUNCTION telemetry_gapfill(TIMESTAMPTZ, TIMESTAMPTZ, INTERVAL, TEXT[], TEXT[]) IS
  'Bucketed telemetry with every bucket present, empty ones carrying the last observation forward '
  'and seeded from the newest sample before the window. is_carried marks a bucket nobody reported '
  'in. Resolution selects the widest rollup no coarser than the bucket. This is what a report-by-'
  'exception series must be read through: an unchanged metric publishes nothing, so a missing '
  'bucket means unchanged, not unknown.';
