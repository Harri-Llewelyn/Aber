-- 0359: A stored birth keeps the time the device stated it at.
--
-- Ingestion keeps a DBIRTH's values in asset_config and its DDATA samples in the historian. A sample
-- keeps the device's time; a stored birth kept only updated_at, when the database wrote the row. So
-- nothing could order a stored birth against a stored sample by one clock.
--
--   * asset_config.stated_at is the time the device stated the value at: the metric's own timestamp,
--     else the payload's, as ingestion chooses a DDATA sample's time. NULL on a row stored before
--     this file, or by a caller that sends none; a reader then takes updated_at, as before.
--   * updated_at keeps its meaning, when the platform stored the row, and its readers are unchanged.
--   * ingest_store_birth_parameters() writes stated_at from each row of p_rows, as it writes the
--     value. A later birth replaces it with its own, or with NULL where it sends none. Its signature,
--     its gate, its grants and every other column it writes are 0001's. Each metric has a time of
--     its own, so the time travels in its row: a new argument would hold one time for the whole
--     birth, and would be a second form beside the one 0001 declares on every boot.
--
-- Reasoning: supabase/README.md, "A stored birth keeps the time the device stated it at (0359)".
-- Idempotent.
--
-- Redefines public.ingest_store_birth_parameters: 0359 writes each row's stated_at, the time the
--   device stated the value at. The rest is 0001's

BEGIN;

-- -------------------------------------------------------------------------------------------------
-- 1. The column
-- -------------------------------------------------------------------------------------------------
ALTER TABLE public.asset_config ADD COLUMN IF NOT EXISTS stated_at timestamp with time zone;

COMMENT ON COLUMN public.asset_config.stated_at IS 'When the device stated this value, by its own clock: the metric''s timestamp in the DBIRTH, else the payload''s, as ingestion chooses a DDATA sample''s time. NULL on a row stored before 0359 or by a caller that sent none; a reader then takes updated_at. Orders a stored birth against the historian''s samples (0359).';

COMMENT ON COLUMN public.asset_config.updated_at IS 'When the platform stored this value, by the database''s clock. The device''s own time for it is stated_at (0359).';

-- -------------------------------------------------------------------------------------------------
-- 2. The gate writes it
-- -------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ingest_store_birth_parameters(p_asset_id text, p_rows jsonb, p_observed_at timestamp with time zone DEFAULT now()) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_rows integer;
BEGIN
    PERFORM public.require_ingestion_caller('ingest_store_birth_parameters');

    IF p_asset_id IS NULL OR btrim(p_asset_id) = '' THEN
        RAISE EXCEPTION 'ingest_store_birth_parameters: p_asset_id is required'
            USING ERRCODE = 'null_value_not_allowed';
    END IF;

    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
        RAISE EXCEPTION 'ingest_store_birth_parameters: p_rows must be a JSON array, got %',
            coalesce(jsonb_typeof(p_rows), 'null')
            USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- The asset must be one this platform knows. `asset_config.asset_id` is loose text with no
    -- foreign key -- it holds a `sparkplug_id`, not a uuid -- so nothing else would catch a batch
    -- written against an id that names no device.
    IF NOT EXISTS (SELECT 1 FROM public.devices d WHERE d.sparkplug_id = p_asset_id) THEN
        RAISE EXCEPTION 'ingest_store_birth_parameters: no device with sparkplug_id %', p_asset_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    -- updated_at is the platform's time and stated_at the device's, from the row, NULL where the
    -- row has none. A later birth replaces both.
    INSERT INTO public.asset_config (asset_id, metric_name, val_double, val_string, val_bool,
                                     datatype, updated_at, stated_at)
    SELECT p_asset_id,
           r.metric_name,
           r.val_double,
           r.val_string,
           r.val_bool,
           r.datatype,
           p_observed_at,
           r.stated_at
      FROM jsonb_to_recordset(p_rows) AS r(
               metric_name text,
               val_double  double precision,
               val_string  text,
               val_bool    boolean,
               datatype    integer,
               stated_at   timestamp with time zone
           )
     WHERE r.metric_name IS NOT NULL
    ON CONFLICT (asset_id, metric_name) DO UPDATE
       SET val_double = EXCLUDED.val_double,
           val_string = EXCLUDED.val_string,
           val_bool   = EXCLUDED.val_bool,
           datatype   = EXCLUDED.datatype,
           updated_at = EXCLUDED.updated_at,
           stated_at  = EXCLUDED.stated_at;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows;
END;
$$;

ALTER FUNCTION public.ingest_store_birth_parameters(p_asset_id text, p_rows jsonb, p_observed_at timestamp with time zone) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ingest_store_birth_parameters(p_asset_id text, p_rows jsonb, p_observed_at timestamp with time zone) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.ingest_store_birth_parameters(p_asset_id text, p_rows jsonb, p_observed_at timestamp with time zone) TO service_role;
GRANT ALL ON FUNCTION public.ingest_store_birth_parameters(p_asset_id text, p_rows jsonb, p_observed_at timestamp with time zone) TO authenticated;

COMMIT;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  regprocedure := to_regprocedure('public.ingest_store_birth_parameters(text, jsonb, timestamp with time zone)');
  v_def text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = 'public.asset_config'::regclass AND a.attname = 'stated_at'
                    AND NOT a.attisdropped AND a.atttypid = 'timestamp with time zone'::regtype) THEN
    RAISE EXCEPTION '0359: public.asset_config has no stated_at timestamp with time zone';
  END IF;
  IF position('(0359)' IN coalesce(col_description('public.asset_config'::regclass,
       (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.asset_config'::regclass AND attname = 'stated_at')), '')) = 0 THEN
    RAISE EXCEPTION '0359: asset_config.stated_at has no comment of this file''s';
  END IF;

  IF v_fn IS NULL THEN
    RAISE EXCEPTION '0359: ingest_store_birth_parameters(text, jsonb, timestamp with time zone) is not declared';
  END IF;
  -- PostgREST calls by argument names, so a second form would make every call ambiguous.
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ingest_store_birth_parameters'
                AND p.oid <> v_fn) THEN
    RAISE EXCEPTION '0359: ingest_store_birth_parameters() has a second form beside (text, jsonb, timestamp with time zone)';
  END IF;

  SELECT p.prosrc INTO v_def FROM pg_proc p
   WHERE p.oid = v_fn
     AND p.prosecdef AND p.proconfig = ARRAY['search_path=public'] AND p.proowner = 'postgres'::regrole;
  IF v_def IS NULL OR position('public.require_ingestion_caller(''ingest_store_birth_parameters'')' IN v_def) = 0
     OR position('stated_at  = EXCLUDED.stated_at' IN v_def) = 0 THEN
    RAISE EXCEPTION '0359: ingest_store_birth_parameters() is not SECURITY DEFINER, pinned and the owner''s, gated to ingestion, or does not write stated_at';
  END IF;
  IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '0359: anon may execute ingest_store_birth_parameters()';
  END IF;
END
$check$;
