-- 0363: A capture records the gateway's own metric names apart.
--
-- A capture's manifest listed every metric name it saw in one list, metric_names, whether an edge node
-- published it about itself or about a device. So the Capture page could tell a gateway's own metrics
-- from a device's only by the names Aber's appliance uses, and a third-party edge node's own metrics
-- were listed with its devices', each opening a Metrics page search that finds nothing.
--
--   * The manifest's node_metric_names lists the names that arrived in a node-level message (NBIRTH,
--     NDATA, NDEATH), as the capture worker and the browser write it. They stay in metric_names too, so
--     metric_names keeps its meaning, every machine metric the file holds, for every older reader.
--   * capped_capture_manifest() caps each list on its own: the first 50 names, with the true count
--     beside them (metric_name_count, node_metric_name_count). A manifest without node_metric_names, a
--     capture stored before this file, is capped as before. It is STABLE now, as its to_jsonb() is.
--   * captures.manifest's COMMENT, which is the authority on the manifest's fields, names the new list.
--
-- Redefines public.capped_capture_manifest: 0363 caps node_metric_names beside metric_names, each with
--   its own count, and is STABLE. The rest is 0001's
--
-- Reasoning: supabase/README.md, "A capture records the gateway's own metric names apart (0363)".
-- Idempotent.

BEGIN;

-- -------------------------------------------------------------------------------------------------
-- 1. capped_capture_manifest()
-- -------------------------------------------------------------------------------------------------
-- 0001's, with each list capped on its own. A list that is missing or not an array is left as it is,
-- and gets no count, as metric_names always has.
CREATE OR REPLACE FUNCTION public.capped_capture_manifest(p_manifest jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
    c_max_listed CONSTANT integer := 50;
    -- Each list, and the key of its true count.
    c_lists      CONSTANT text[] := ARRAY['metric_names', 'node_metric_names'];
    c_counts     CONSTANT text[] := ARRAY['metric_name_count', 'node_metric_name_count'];
    v_manifest   jsonb := p_manifest;
    v_names      jsonb;
    v_total      integer;
BEGIN
    IF p_manifest IS NULL OR jsonb_typeof(p_manifest) <> 'object' THEN
        RETURN '{}'::jsonb;
    END IF;

    FOR i IN 1 .. array_length(c_lists, 1) LOOP
        -- IS DISTINCT FROM, NOT <>. A manifest with no such key yields NULL here, and `NULL <> 'array'`
        -- is NULL, which IF treats as false: the guard would fall through into jsonb_array_length(NULL).
        CONTINUE WHEN jsonb_typeof(v_manifest -> c_lists[i]) IS DISTINCT FROM 'array';

        v_total := jsonb_array_length(v_manifest -> c_lists[i]);
        IF v_total > c_max_listed THEN
            SELECT jsonb_agg(value ORDER BY ord) INTO v_names
              FROM (
                SELECT value, ordinality AS ord
                  FROM jsonb_array_elements(v_manifest -> c_lists[i]) WITH ORDINALITY AS t(value, ordinality)
                 ORDER BY ordinality
                 LIMIT c_max_listed
              ) capped;
            v_manifest := jsonb_set(v_manifest, ARRAY[c_lists[i]], coalesce(v_names, '[]'::jsonb));
        END IF;
        v_manifest := jsonb_set(v_manifest, ARRAY[c_counts[i]], to_jsonb(v_total));
    END LOOP;

    RETURN v_manifest;
END;
$$;

ALTER FUNCTION public.capped_capture_manifest(p_manifest jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.capped_capture_manifest(p_manifest jsonb) FROM PUBLIC, anon;

COMMENT ON FUNCTION public.capped_capture_manifest(p_manifest jsonb) IS
  'A capture''s manifest as it is stored: metric_names and node_metric_names each keep their first 50 '
  'names, in order, with the true count beside them (metric_name_count, node_metric_name_count). A '
  'list that is missing or not an array is left as it is. Anything but an object is {} (0363).';

-- -------------------------------------------------------------------------------------------------
-- 2. The manifest's fields
-- -------------------------------------------------------------------------------------------------
-- 0190's, with node_metric_names.
COMMENT ON COLUMN public.captures.manifest IS
  'What is in the file, so the list can describe a capture nobody has downloaded: metric_names (the '
  'machine''s metrics, leaving out bdSeq, Node Control/*, Device Control/* and the identity metrics; '
  'capped at 50, with metric_name_count beside it), node_metric_names (those of metric_names an edge '
  'node published about itself, in an NBIRTH, NDATA or NDEATH; capped at 50, with '
  'node_metric_name_count beside it; absent from a capture stored before 0363), topic_count, '
  'observed_rate_hz, birth_captured, uses_aliases, the edge_node_ids / device_ids the recording '
  'publishes under, and for a recording stop_reason (duration, operator, message_cap, size_cap, '
  'restart), duration_ms and requested_seconds. birth_captured=false means no NBIRTH was recorded, so '
  'a playback refuses the capture: a replay opens with the edge node''s birth certificate. A capture '
  'stored before 0190 set it for a DBIRTH too. device_ids is what the playback dialog and '
  'ensure_shadow_devices() build the device map from.';

COMMIT;

-- -------------------------------------------------------------------------------------------------
-- 3. Self-check: structure only.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_proc regprocedure := 'public.capped_capture_manifest(jsonb)'::regprocedure;
  v_src  text := (SELECT prosrc FROM pg_proc WHERE oid = v_proc);
BEGIN
  IF position('''node_metric_names''' IN v_src) = 0 OR position('''node_metric_name_count''' IN v_src) = 0
     OR position('''metric_names''' IN v_src) = 0 OR position('''metric_name_count''' IN v_src) = 0 THEN
    RAISE EXCEPTION '0363: capped_capture_manifest() does not cap both metric_names and node_metric_names with their counts';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_proc AND provolatile = 's' AND NOT prosecdef
                    AND proconfig = ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0363: capped_capture_manifest() is not STABLE, SECURITY INVOKER, with its search_path pinned';
  END IF;

  IF has_function_privilege('anon', v_proc, 'EXECUTE') THEN
    RAISE EXCEPTION '0363: anon may execute capped_capture_manifest()';
  END IF;

  IF position('node_metric_names (those of metric_names an edge node published about itself'
              IN coalesce(col_description('public.captures'::regclass,
                                          (SELECT attnum FROM pg_attribute
                                            WHERE attrelid = 'public.captures'::regclass AND attname = 'manifest')), '')) = 0 THEN
    RAISE EXCEPTION '0363: captures.manifest''s comment does not name node_metric_names';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
