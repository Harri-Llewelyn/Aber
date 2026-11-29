-- 0345: A stale System figure reads not observed. The System page reads directory_figures through a
-- view that blanks every figure Prometheus did not evaluate within the last 3 minutes, as the
-- Gateways drawer reads gateway_arrivals (0303).
--
--   * directory_figures_fresh: directory_figures as the System page reads it. A figure whose answer is
--     more than 3 minutes old, or was never written, reads NULL in value, observed_at and detail, so a
--     job that has stopped reads not observed and never the last value. security_invoker, so the
--     table's own policy decides who reads a row.
--
-- Reasoning: supabase/README.md, "A stale System figure reads not observed (0345)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The figures as the System page reads them
-- -------------------------------------------------------------------------------------------------
-- Fresh is an answer evaluated within the last 3 minutes, as in gateway_arrivals: the answer collected
-- is a minute old and the next one comes a minute later, so one missed run still reads, and a stopped
-- job reads not observed within 3 minutes. The columns are the table's, so a reader of one reads the
-- other.
CREATE OR REPLACE VIEW public.directory_figures_fresh WITH (security_invoker = true) AS
SELECT f.key,
       CASE WHEN f.observed_at >= now() - interval '3 minutes' THEN f.value END
           AS value,
       CASE WHEN f.observed_at >= now() - interval '3 minutes' THEN f.observed_at END
           AS observed_at,
       CASE WHEN f.observed_at >= now() - interval '3 minutes' THEN f.detail END
           AS detail
  FROM public.directory_figures f;

ALTER VIEW public.directory_figures_fresh OWNER TO postgres;

COMMENT ON VIEW public.directory_figures_fresh IS
  'directory_figures with every figure NULL unless Prometheus evaluated it within the last 3 minutes: '
  'not observed, never the last value. One row per figure, read by every signed-in user for the System '
  'page (0345).';

-- As the table: every signed-in user reads it, no role writes it, and anon is refused by name.
REVOKE ALL ON TABLE public.directory_figures_fresh FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.directory_figures_fresh TO authenticated;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_role text;
BEGIN
  -- The view runs as the reader, or it would read the table with its owner's rights.
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.directory_figures_fresh'::regclass
                    AND 'security_invoker=true' = ANY (reloptions)) THEN
    RAISE EXCEPTION '0345: directory_figures_fresh is not a security_invoker view';
  END IF;

  -- Read by every signed-in user, written by no role, and nothing to anon.
  IF has_table_privilege('anon', 'public.directory_figures_fresh', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.directory_figures_fresh', 'SELECT') THEN
    RAISE EXCEPTION '0345: directory_figures_fresh must be readable by authenticated and by no one signed out';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_role, 'public.directory_figures_fresh', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
      RAISE EXCEPTION '0345: % may write directory_figures_fresh; only refresh_directory_figures() writes the figures', v_role;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
