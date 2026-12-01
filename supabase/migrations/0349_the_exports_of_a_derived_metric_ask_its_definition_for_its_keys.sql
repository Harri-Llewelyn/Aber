-- 0349: The exports of a derived metric ask its definition for its keys.
--
-- Two readers of a derived metric named the keys of the three kinds themselves. A fourth kind would
-- have gone through both without a word: the export of values would find no device with its inputs
-- and write no rows for it, and the export of the file would leave its keys out, so the file would be
-- refused when it was uploaded again. Each now asks the definition.
--
--   * export_telemetry() takes a derived metric's inputs from derivation_input_names() (0336), the one
--     function that names a kind's inputs. Nothing else of it changes: every check, every read, the
--     chunks, the document and the Audit Trail row are 0296's.
--   * derived_metric_document_of() writes the definition as it is held, every key of it, with the
--     name and the description beside it. A document of the three kinds is the one 0297 wrote, key for
--     key.
--
-- Reasoning: supabase/README.md, "The exports of a derived metric ask its definition for its keys
-- (0349)". Idempotent.
--
-- Redefines public.export_telemetry: 0349 takes a derived metric's inputs from derivation_input_names()
--   instead of naming a sum's `inputs` and every other kind's `input` itself
-- Redefines public.derived_metric_document_of: 0349 writes every key of the definition from the
--   definition, not the three kinds' keys by name

-- -------------------------------------------------------------------------------------------------
-- 1. The export of values
-- -------------------------------------------------------------------------------------------------
-- SECURITY DEFINER, as 0279 declared it, and the role check is still the first statement (mirror check
-- 90). derived_series() and telemetry_carried() run as the caller, which here is the owner, through the
-- same foreign tables and the same mapping the other reads use.
CREATE OR REPLACE FUNCTION public.export_telemetry(
    from_ts timestamp with time zone,
    to_ts timestamp with time zone,
    asset_ids text[],
    metric_names text[],
    resolution text DEFAULT 'raw'
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    SET extra_float_digits TO 1
    AS $fn$
DECLARE
    c_max_rows    CONSTANT integer := 50000;
    c_max_assets  CONSTANT integer := 1000;
    c_max_metrics CONSTANT integer := 500;
    c_iso         CONSTANT text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
    -- What one derived_series() call may return and read (0282): a chunk stays inside both.
    c_series_rows    CONSTANT integer := 5000;
    c_series_minutes CONSTANT integer := 250000;
    -- A time in state's unit, as History draws it (the dashboard's SHARE_UNIT, mirror check 110).
    c_share_unit  CONSTANT text := '% of the time';
    v_uid       uuid := auth.uid();
    v_days      numeric;
    v_assets    text[];
    v_metrics   text[];
    v_measured  text[];
    v_derived   text[];
    v_res       text;
    v_count_rel text;
    v_weight    text;
    v_read_rel  text;
    v_time_col  text;
    v_value     text;
    v_raw_from  timestamp with time zone;
    v_lo        timestamp with time zone;
    v_read_from timestamp with time zone;
    v_grid      timestamp with time zone;
    v_cut       timestamp with time zone;
    v_truncated boolean := false;
    v_hours     timestamp with time zone[];
    v_hour_n    bigint[];
    v_mins      timestamp with time zone[];
    v_min_n     bigint[];
    v_total     bigint := 0;
    v_rows      jsonb := '[]'::jsonb;
    v_n         bigint := 0;
    v_edge      text;
    v_devices   jsonb;
    v_audit_id  bigint;
    v_stopped   boolean;
    v_step      interval;
    v_step_secs integer;
    v_defs      jsonb := '[]'::jsonb;
    v_def       jsonb;
    v_inputs    text[];
    v_names     text[];
    v_pair_a    text[];
    v_pair_m    text[];
    v_cover     jsonb := '{}'::jsonb;
    v_cov       text[];
    v_per_step  bigint := 0;
    v_h         timestamp with time zone;
    v_m         timestamp with time zone;
    v_k         integer;
    v_n_h       bigint;
    v_n_m       bigint;
    v_unit      text;
    v_cap       integer;
    v_a         integer;
    v_b         integer;
    v_cs        timestamp with time zone;
    v_ce        timestamp with time zone;
    v_end       timestamp with time zone;
    v_part      jsonb;
    v_part_n    bigint;
    v_drows     jsonb := '[]'::jsonb;
    v_dn        bigint := 0;
    v_derived_doc jsonb := '[]'::jsonb;
    v_derived_log jsonb := '[]'::jsonb;
BEGIN
    IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager']) THEN
        RAISE EXCEPTION 'Only an Administrator or a Shopfloor Manager may export readings.'
              USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.require_mfa();

    IF from_ts IS NULL OR to_ts IS NULL OR to_ts <= from_ts THEN
        RAISE EXCEPTION 'An export window must end after it starts.' USING ERRCODE = '22023';
    END IF;
    v_days := public.telemetry_export_max_days();
    IF to_ts - from_ts > make_interval(secs => v_days::double precision * 86400.0) THEN
        RAISE EXCEPTION 'An export can cover at most % %, set on Settings › History. This window is % days.',
              trim_scale(v_days), CASE WHEN v_days = 1 THEN 'day' ELSE 'days' END,
              ceil(extract(epoch FROM to_ts - from_ts) / 86400.0)::bigint
              USING ERRCODE = '22023';
    END IF;
    v_res := coalesce(resolution, '');
    IF NOT v_res = ANY (ARRAY['raw', '1m', '5m', '1h']) THEN
        RAISE EXCEPTION 'The resolution is raw, 1m, 5m or 1h, not %.', quote_literal(resolution)
              USING ERRCODE = '22023';
    END IF;
    v_assets := ARRAY(SELECT DISTINCT btrim(a.x) FROM unnest(asset_ids) AS a(x)
                       WHERE a.x IS NOT NULL AND btrim(a.x) <> '' ORDER BY 1);
    v_metrics := ARRAY(SELECT DISTINCT btrim(m.x) FROM unnest(metric_names) AS m(x)
                        WHERE m.x IS NOT NULL AND btrim(m.x) <> '' ORDER BY 1);
    IF cardinality(v_assets) = 0 OR cardinality(v_metrics) = 0 THEN
        RAISE EXCEPTION 'An export names at least one device and one metric.' USING ERRCODE = '22023';
    END IF;
    IF cardinality(v_assets) > c_max_assets OR cardinality(v_metrics) > c_max_metrics THEN
        RAISE EXCEPTION 'An export names at most % devices and % metrics, not % and %.',
              c_max_assets, c_max_metrics, cardinality(v_assets), cardinality(v_metrics)
              USING ERRCODE = '22023';
    END IF;

    -- A name that is a derived metric is computed (derived_series()); every other is read.
    v_derived := ARRAY(SELECT m.x FROM unnest(v_metrics) AS m(x)
                        WHERE EXISTS (SELECT 1 FROM public.metric_catalog c
                                       WHERE c.name = m.x AND c.derivation IS NOT NULL) ORDER BY 1);
    v_measured := ARRAY(SELECT m.x FROM unnest(v_metrics) AS m(x) WHERE NOT m.x = ANY (v_derived) ORDER BY 1);

    -- What is counted, and what is read. Raw is counted by the 1-minute rollup's readings; a
    -- rollup is counted by its own rows. A derived metric's bucket is the rollup's, or a minute
    -- where the resolution is raw.
    IF v_res = 'raw' THEN
        v_count_rel := 'telemetry_1m'; v_weight := 'sum(t.n_rows)::bigint';
        v_read_rel := 'telemetry'; v_time_col := '"time"';
        v_value := 'coalesce(to_jsonb(t.val_double), to_jsonb(t.val_string), to_jsonb(t.val_bool))';
    ELSE
        v_count_rel := 'telemetry_' || v_res; v_weight := 'count(*)';
        v_read_rel := v_count_rel; v_time_col := 'bucket';
        v_value := 'coalesce(to_jsonb(t.sum_double / nullif(t.n_double, 0)::double precision), '
                   'to_jsonb(t.last_string), to_jsonb(t.last_bool))';
    END IF;
    v_step := CASE v_res WHEN '5m' THEN interval '5 minutes' WHEN '1h' THEN interval '1 hour'
                         ELSE interval '1 minute' END;
    v_step_secs := extract(epoch FROM v_step)::integer;

    -- Where the measured read begins. Raw is dropped a chunk at a time, oldest first, so it is whole
    -- from its oldest reading on; a read with no measured name has no start, and no raw horizon.
    IF cardinality(v_measured) = 0 THEN
        v_lo := to_ts;
    ELSIF v_res = 'raw' THEN
        SELECT min(t."time") INTO v_raw_from FROM timescale.telemetry t;
        v_lo := least(greatest(from_ts, coalesce(v_raw_from, to_ts)), to_ts);
    ELSE
        v_lo := from_ts;
    END IF;
    v_read_from := CASE WHEN cardinality(v_measured) = 0 THEN from_ts ELSE v_lo END;

    -- The derived metrics asked for, their definitions, and the devices that have every input of each:
    -- a device that lacks one has no row (derived_series()), so it costs the count nothing. The inputs
    -- are derivation_input_names()'s, which names them for every kind.
    IF cardinality(v_derived) > 0 THEN
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'name', c.name,
                   'kind', c.derivation ->> 'kind',
                   'definition', public.derivation_words(c.derivation),
                   'unit', CASE WHEN c.derivation ->> 'kind' = 'time_in_state' THEN c_share_unit ELSE c.units END,
                   'inputs', to_jsonb(public.derivation_input_names(c.derivation))) ORDER BY c.name), '[]'::jsonb)
          INTO v_defs
          FROM public.metric_catalog c
         WHERE c.name = ANY (v_derived);
        v_derived_doc := (SELECT coalesce(jsonb_agg(jsonb_build_object('metric', d ->> 'name', 'kind', d ->> 'kind',
                                                                      'definition', d ->> 'definition', 'unit', d -> 'unit')
                                                    ORDER BY d ->> 'name'), '[]'::jsonb)
                            FROM jsonb_array_elements(v_defs) AS e(d));
        v_derived_log := (SELECT coalesce(jsonb_agg(jsonb_build_object('name', d ->> 'name', 'definition', d ->> 'definition')
                                                    ORDER BY d ->> 'name'), '[]'::jsonb)
                            FROM jsonb_array_elements(v_defs) AS e(d));
        v_inputs := ARRAY(SELECT DISTINCT jsonb_array_elements_text(d -> 'inputs') FROM jsonb_array_elements(v_defs) AS e(d));

        -- The devices that have ever had a value of an input, in one remote aggregate. The 1-hour
        -- rollup holds a series for as long as any does, and is real-time to now.
        EXECUTE $q$
          SELECT array_agg(o.asset_id), array_agg(o.metric_name)
            FROM (SELECT t.asset_id, t.metric_name
                    FROM timescale.telemetry_1h t
                   WHERE t.bucket < $1
                     AND t.asset_id = ANY ($2::text[]) AND t.metric_name = ANY ($3::text[])
                   GROUP BY 1, 2) o
        $q$
        INTO v_pair_a, v_pair_m
        USING to_ts, v_assets, v_inputs;

        FOR v_def IN SELECT e.d FROM jsonb_array_elements(v_defs) AS e(d) LOOP
            v_names := ARRAY(SELECT jsonb_array_elements_text(v_def -> 'inputs'));
            v_cov := ARRAY(SELECT p.aid
                             FROM unnest(v_pair_a, v_pair_m) AS p(aid, mname)
                            WHERE p.mname = ANY (v_names)
                            GROUP BY p.aid HAVING count(*) = cardinality(v_names)
                            ORDER BY p.aid);
            v_cover := v_cover || jsonb_build_object(v_def ->> 'name', to_jsonb(v_cov));
            v_per_step := v_per_step + coalesce(cardinality(v_cov), 0);
        END LOOP;
    END IF;

    -- Where the walk begins: the measured read's start, or the window's where a derived metric has a
    -- device.
    v_grid := least(CASE WHEN cardinality(v_measured) > 0 THEN v_lo END,
                    CASE WHEN v_per_step > 0 THEN from_ts END);
    v_cut := to_ts;

    IF v_grid IS NOT NULL AND v_grid < to_ts THEN
        -- How many rows each hour of the window holds, in one remote aggregate.
        IF cardinality(v_measured) > 0 AND v_lo < to_ts THEN
            EXECUTE format($q$
              SELECT array_agg(o.h ORDER BY o.h), array_agg(o.n ORDER BY o.h)
                FROM (SELECT date_bin($5, t.bucket, timestamptz 'epoch') AS h, %s AS n
                        FROM timescale.%I t
                       WHERE t.bucket >= $1 AND t.bucket < $2
                         AND t.asset_id = ANY ($3::text[]) AND t.metric_name = ANY ($4::text[])
                       GROUP BY 1) o
            $q$, v_weight, v_count_rel)
            INTO v_hours, v_hour_n
            USING date_bin(interval '1 minute', v_lo, timestamptz 'epoch'), to_ts, v_assets, v_measured, interval '1 hour';
        END IF;

        -- Walk the hours in order, the measured count and the derived bound together. A derived
        -- metric's bound is a row for each device that has its inputs and each bucket that starts in
        -- the hour; a bucket that starts before the window is not read.
        v_h := date_bin(interval '1 hour', v_grid, timestamptz 'epoch');
        v_k := 1;
        WHILE v_h < to_ts LOOP
            WHILE v_k <= coalesce(cardinality(v_hours), 0) AND v_hours[v_k] < v_h LOOP
                v_k := v_k + 1;
            END LOOP;
            v_n_h := 0;
            IF v_k <= coalesce(cardinality(v_hours), 0) AND v_hours[v_k] = v_h THEN
                v_n_h := v_hour_n[v_k];
            END IF;
            IF v_per_step > 0 THEN
                v_n_h := v_n_h + v_per_step * greatest(0,
                    ceil(extract(epoch FROM least(v_h + interval '1 hour', to_ts)) / v_step_secs)::bigint
                    - ceil(extract(epoch FROM greatest(v_h, from_ts)) / v_step_secs)::bigint);
            END IF;

            IF v_total + v_n_h > c_max_rows THEN
                -- This hour does not fit whole: take the minutes of it that do, and stop there.
                v_truncated := true;
                v_cut := greatest(v_h, v_grid);
                v_mins := NULL; v_min_n := NULL;
                IF cardinality(v_measured) > 0 AND v_lo < to_ts THEN
                    EXECUTE format($q$
                      SELECT array_agg(o.h ORDER BY o.h), array_agg(o.n ORDER BY o.h)
                        FROM (SELECT date_bin($5, t.bucket, timestamptz 'epoch') AS h, %s AS n
                                FROM timescale.%I t
                               WHERE t.bucket >= $1 AND t.bucket < $2
                                 AND t.asset_id = ANY ($3::text[]) AND t.metric_name = ANY ($4::text[])
                               GROUP BY 1) o
                    $q$, v_weight, v_count_rel)
                    INTO v_mins, v_min_n
                    USING greatest(v_h, date_bin(interval '1 minute', v_lo, timestamptz 'epoch')),
                          least(v_h + interval '1 hour', to_ts), v_assets, v_measured, interval '1 minute';
                END IF;
                v_stopped := false;
                v_m := greatest(v_h, date_bin(interval '1 minute', v_grid, timestamptz 'epoch'));
                v_k := 1;
                WHILE v_m < least(v_h + interval '1 hour', to_ts) LOOP
                    WHILE v_k <= coalesce(cardinality(v_mins), 0) AND v_mins[v_k] < v_m LOOP
                        v_k := v_k + 1;
                    END LOOP;
                    v_n_m := 0;
                    IF v_k <= coalesce(cardinality(v_mins), 0) AND v_mins[v_k] = v_m THEN
                        v_n_m := v_min_n[v_k];
                    END IF;
                    IF v_per_step > 0 THEN
                        v_n_m := v_n_m + v_per_step * greatest(0,
                            ceil(extract(epoch FROM least(v_m + interval '1 minute', to_ts)) / v_step_secs)::bigint
                            - ceil(extract(epoch FROM greatest(v_m, from_ts)) / v_step_secs)::bigint);
                    END IF;
                    IF v_total + v_n_m > c_max_rows THEN
                        v_cut := greatest(v_m, v_grid);
                        v_stopped := true;
                        EXIT;
                    END IF;
                    v_total := v_total + v_n_m;
                    v_m := v_m + interval '1 minute';
                END LOOP;
                -- Every minute fit: what was counted a moment ago has changed, and the hour is whole.
                IF NOT v_stopped THEN
                    v_cut := least(v_h + interval '1 hour', to_ts);
                END IF;
                EXIT;
            END IF;
            v_total := v_total + v_n_h;
            v_h := v_h + interval '1 hour';
        END LOOP;
    END IF;

    IF cardinality(v_measured) > 0 AND v_lo < v_cut THEN
        -- One remote read of the stretch the counts say fits. The LIMIT trims here, after the rows
        -- have crossed, and only guards a count that was short: the rollup is read as it was a
        -- moment before. The unit is the catalogue's. A number is written as the shortest text that
        -- reads back as the same double, whatever the session's extra_float_digits.
        EXECUTE format($q$
          WITH u AS (
            SELECT c.name, c.units FROM public.metric_catalog c WHERE c.name = ANY ($5::text[])
          ),
          r AS (
            SELECT t.%s AS ts, t.asset_id AS aid, t.metric_name AS mname, %s AS v
              FROM timescale.%I t
             WHERE t.%s >= $1 AND t.%s < $2
               AND t.asset_id = ANY ($3::text[]) AND t.metric_name = ANY ($4::text[])
             ORDER BY t.%s, t.asset_id, t.metric_name
             LIMIT $6
          )
          SELECT coalesce(jsonb_agg(jsonb_build_array(to_char(r.ts AT TIME ZONE 'UTC', %L), r.aid, r.mname, r.v,
                                                      u.units)
                                    ORDER BY r.ts, r.aid, r.mname), '[]'::jsonb),
                 count(*)
            FROM r LEFT JOIN u ON u.name = r.mname
        $q$, v_time_col, v_value, v_read_rel, v_time_col, v_time_col, v_time_col, c_iso)
        INTO v_rows, v_n
        USING v_lo, v_cut, v_assets, v_measured, v_measured, c_max_rows + 1;
    END IF;

    IF v_per_step > 0 AND from_ts < v_cut THEN
        -- Each derived metric on the devices that have its inputs, in chunks of whole buckets that
        -- derived_series() takes: a call is at most c_series_rows rows (devices times buckets) and
        -- c_series_minutes minutes of input (those times its inputs times the bucket's minutes).
        v_end := date_bin(v_step, v_cut, timestamptz 'epoch');
        IF v_end < v_cut THEN
            v_end := v_end + v_step;
        END IF;
        FOR v_def IN SELECT e.d FROM jsonb_array_elements(v_defs) AS e(d) LOOP
            v_cov := ARRAY(SELECT jsonb_array_elements_text(v_cover -> (v_def ->> 'name')));
            CONTINUE WHEN coalesce(cardinality(v_cov), 0) = 0;
            v_unit := v_def ->> 'unit';
            v_cap := least(c_series_rows,
                           c_series_minutes / (jsonb_array_length(v_def -> 'inputs') * (v_step_secs / 60)));
            v_a := least(cardinality(v_cov), v_cap);
            v_b := greatest(1, v_cap / v_a);
            FOR v_i IN 1..cardinality(v_cov) BY v_a LOOP
                v_cs := date_bin(v_step, from_ts, timestamptz 'epoch');
                WHILE v_cs < v_cut LOOP
                    v_ce := least(v_cs + v_b * v_step, v_end);
                    SELECT coalesce(jsonb_agg(jsonb_build_array(to_char(s.bucket_ts AT TIME ZONE 'UTC', c_iso),
                                                                s.asset_id, s.metric_name, to_jsonb(s.avg_double), v_unit)),
                                    '[]'::jsonb),
                           count(*)
                      INTO v_part, v_part_n
                      FROM public.derived_series(v_cs, v_ce, v_step, v_cov[v_i : v_i + v_a - 1],
                                                 ARRAY[v_def ->> 'name']) s
                     WHERE s.bucket_ts >= from_ts AND s.bucket_ts < v_cut;
                    v_drows := v_drows || v_part;
                    v_dn := v_dn + v_part_n;
                    v_cs := v_cs + v_b * v_step;
                    -- The bound above says this does not happen; a count that was short stops the read.
                    EXIT WHEN v_dn > c_max_rows;
                END LOOP;
                EXIT WHEN v_dn > c_max_rows;
            END LOOP;
            EXIT WHEN v_dn > c_max_rows;
        END LOOP;

        IF v_dn > 0 THEN
            SELECT coalesce(jsonb_agg(x.e ORDER BY x.e ->> 0, x.e ->> 1, x.e ->> 2), '[]'::jsonb)
              INTO v_rows
              FROM (SELECT a.e FROM jsonb_array_elements(v_rows) AS a(e)
                    UNION ALL
                    SELECT b.e FROM jsonb_array_elements(v_drows) AS b(e)) x;
            v_n := v_n + v_dn;
        END IF;
    END IF;

    IF v_n > c_max_rows THEN
        -- A count that was short: the extra rows are not exported, and the rows end where the first began.
        v_edge := v_rows -> c_max_rows ->> 0;
        v_rows := (SELECT coalesce(jsonb_agg(x.e ORDER BY x.o), '[]'::jsonb)
                     FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS x(e, o)
                    WHERE x.o <= c_max_rows);
        v_n := c_max_rows;
        v_truncated := true;
        v_cut := v_edge::timestamp with time zone;
    END IF;

    IF v_n > 0 THEN
        v_devices := coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.aid, 'name', d.name)
                                                ORDER BY coalesce(d.name, a.aid), a.aid)
                                 FROM unnest(v_assets) AS a(aid)
                                 LEFT JOIN public.devices d ON d.sparkplug_id = a.aid), '[]'::jsonb);
        -- `name` labels the lane, as every audit row's does. The window and the cut are in UTC to
        -- the millisecond, whatever the session's zone. `derived` is there only when a derived metric
        -- was asked for.
        INSERT INTO public.audit_trail (
            entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
            causation_id, recorded_at
        ) VALUES (
            'telemetry', md5('telemetry:readings')::uuid, 'TELEMETRY_EXPORTED', NULL,
            jsonb_build_object(
                'name', 'Readings',
                'devices', v_devices,
                'metrics', to_jsonb(v_metrics),
                'from', to_char(from_ts AT TIME ZONE 'UTC', c_iso),
                'to', to_char(to_ts AT TIME ZONE 'UTC', c_iso),
                'resolution', v_res,
                'rows', v_n,
                'truncated', v_truncated,
                'read_to', to_char(v_cut AT TIME ZONE 'UTC', c_iso),
                'exported_by_email', nullif(auth.jwt() ->> 'email', ''))
            || CASE WHEN cardinality(v_derived) > 0 THEN jsonb_build_object('derived', v_derived_log) ELSE '{}'::jsonb END,
            v_uid, public.audit_actor_source(), txid_current(), now()
        )
        RETURNING id INTO v_audit_id;
    END IF;

    RETURN jsonb_build_object(
        'audit_id', v_audit_id,
        'resolution', v_res,
        'columns', jsonb_build_array('time', 'asset_id', 'metric_name', 'value', 'unit'),
        'rows', v_rows,
        'row_count', v_n,
        'max_rows', c_max_rows,
        'truncated', v_truncated,
        'read_from', to_char(v_read_from AT TIME ZONE 'UTC', c_iso),
        'read_to', to_char(v_cut AT TIME ZONE 'UTC', c_iso),
        'raw_from', to_char(v_raw_from AT TIME ZONE 'UTC', c_iso),
        'derived', v_derived_doc);
END;
$fn$;

ALTER FUNCTION public.export_telemetry(timestamp with time zone, timestamp with time zone, text[], text[], text)
    OWNER TO postgres;
REVOKE ALL ON FUNCTION public.export_telemetry(timestamp with time zone, timestamp with time zone, text[], text[], text)
    FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.export_telemetry(timestamp with time zone, timestamp with time zone, text[], text[], text)
    TO authenticated;

COMMENT ON FUNCTION public.export_telemetry(timestamp with time zone, timestamp with time zone, text[], text[], text) IS
  'Exports readings of asset_ids (Sparkplug ids) and metric_names over [from_ts, to_ts) as one '
  'jsonb document: columns, rows (time, asset_id, metric_name, value, unit), row_count, truncated, '
  'read_from, read_to, raw_from, audit_id and derived. resolution is raw or the 1m, 5m or 1h rollup''s '
  'average, never one in place of another. A derived metric is read through derived_series() in '
  'buckets of the resolution''s width, a minute for raw, and named in derived with its definition and '
  'unit. Its inputs are the ones derivation_input_names() names. An Administrator or a Shopfloor '
  'Manager only (42501), and a window no longer than '
  'history.export_max_days (22023). At most 50,000 rows, derived ones included: past that the rows '
  'end at read_to and truncated is true. Writes one TELEMETRY_EXPORTED row in the Audit Trail, and '
  'none when no row is returned (0279, 0296, 0349).';

-- -------------------------------------------------------------------------------------------------
-- 2. The export of the file
-- -------------------------------------------------------------------------------------------------
-- One derived metric in the document's shape: the definition, every key of it as it is held, with the
-- name and the description (left out where empty) beside it. A kind's own keys are written without
-- being named here. The stored row and a checked document both go through this, so "unchanged" and an
-- export agree on the shape. A definition holds no name or description: the catalogue's CHECK admits
-- only the kind's keys.
CREATE OR REPLACE FUNCTION public.derived_metric_document_of(p_name text, p_description text, p_derivation jsonb)
RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_strip_nulls(
    CASE WHEN jsonb_typeof(p_derivation) = 'object' THEN p_derivation ELSE '{}'::jsonb END
    || jsonb_build_object('name', p_name, 'description', public.derived_metric_description(p_description)));
$$;

ALTER FUNCTION public.derived_metric_document_of(text, text, jsonb) OWNER TO postgres;
-- Called by derived_metrics_document(), which runs as the signed-in caller.
REVOKE ALL ON FUNCTION public.derived_metric_document_of(text, text, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.derived_metric_document_of(text, text, jsonb) TO authenticated;

COMMENT ON FUNCTION public.derived_metric_document_of(text, text, jsonb) IS
  'A derived metric in the document''s shape: name, description (left out where empty), and every key '
  'of its definition as it is held, kind among them (0297, 0349).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  c_export CONSTANT text := 'public.export_telemetry(timestamp with time zone, timestamp with time zone, text[], text[], text)';
  c_doc    CONSTANT text := 'public.derived_metric_document_of(text, text, jsonb)';
  v_src text;
BEGIN
  -- The export is still SECURITY DEFINER with its path pinned, for signed-in roles alone, and asks
  -- derivation_input_names() for a derived metric's inputs instead of reading a key of its own.
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = c_export::regprocedure AND p.prosecdef AND 'search_path=public' = ANY (p.proconfig);
  IF v_src IS NULL THEN
    RAISE EXCEPTION '0349: % is not SECURITY DEFINER with its search_path pinned', c_export;
  END IF;
  IF position('public.derivation_input_names(c.derivation)' IN v_src) = 0
     OR position('c.derivation -> ''input''' IN v_src) > 0 THEN
    RAISE EXCEPTION '0349: export_telemetry() names a definition''s inputs itself, not through derivation_input_names()';
  END IF;
  FOREACH v_src IN ARRAY ARRAY[c_export, c_doc] LOOP
    IF has_function_privilege('anon', v_src, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_src, 'EXECUTE') THEN
      RAISE EXCEPTION '0349: % is not for signed-in roles alone', v_src;
    END IF;
  END LOOP;

  -- A document of each kind is 0297's, and a kind's own keys come through though nothing here names them.
  IF public.derived_metric_document_of('A/B', ' ', '{"kind": "counter_rate", "input": "A/X"}')
       <> '{"name": "A/B", "kind": "counter_rate", "input": "A/X"}'::jsonb
     OR public.derived_metric_document_of('A/B', ' Rate ', '{"kind": "time_in_state", "input": "A/X", "states": ["ON"]}')
       <> '{"name": "A/B", "description": "Rate", "kind": "time_in_state", "input": "A/X", "states": ["ON"]}'::jsonb
     OR public.derived_metric_document_of('A/B', NULL, '{"kind": "sum", "inputs": [{"metric": "A/X", "sign": 1}, {"metric": "A/Y", "sign": -1}]}')
       <> '{"name": "A/B", "kind": "sum", "inputs": [{"metric": "A/X", "sign": 1}, {"metric": "A/Y", "sign": -1}]}'::jsonb
     OR public.derived_metric_document_of('A/B', NULL, '{"kind": "ratio", "numerator": "A/X", "denominator": "A/Y"}')
       <> '{"name": "A/B", "kind": "ratio", "numerator": "A/X", "denominator": "A/Y"}'::jsonb
     OR public.derived_metric_document_of('A/B', 'Rate', NULL) <> '{"name": "A/B", "description": "Rate"}'::jsonb THEN
    RAISE EXCEPTION '0349: derived_metric_document_of() does not write a definition whole beside its name and description';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
