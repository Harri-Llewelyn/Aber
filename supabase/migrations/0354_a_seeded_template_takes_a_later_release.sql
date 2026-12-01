-- 0354: A seeded template takes a later release.
--
-- A template a released migration seeds could not take IDTA's later fix of it. db-init replays every
-- file on every boot, so a later block that seeded the fix would be undone by the released block's
-- upsert and made again by its own, each row written twice on every boot, and a release would drop
-- nothing the fix dropped. The generator refused two entries for one template for that reason.
--
--   * idta_template_release() puts two releases in order: 1.0.10 after 1.0.9, as integer arrays.
--   * idta_template_element_as_released(), a BEFORE INSERT OR UPDATE trigger on idta_template_elements,
--     skips a row of a release older than the one the table holds of its template. So a released
--     block's replay writes none of the rows a later release has replaced, and brings back none of the
--     elements it dropped.
--   * A later release is a TEMPLATES entry with `revises` (scripts/lib/idta-template.mjs), in the block
--     of the migration that brings it. Its statement upserts its rows, then deletes the rows of the
--     releases before it. The released block stays as it was released.
--
-- No release is taken here: this is the rule, ready for the first fix that needs it. Nothing is written
-- to a row a boot holds today: every row is of the one release its template has.
--
-- Reasoning: supabase/README.md, "A seeded template takes a later release (0354)". Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The order of two releases
-- -------------------------------------------------------------------------------------------------
-- NULL for a version that is not numbers joined by dots, so a comparison with it decides nothing.
-- releaseOrder() in scripts/lib/idta-template.mjs is the same rule.
CREATE OR REPLACE FUNCTION public.idta_template_release(p_version text) RETURNS integer[]
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public', 'pg_catalog'
    AS $$
  SELECT CASE WHEN p_version ~ '^[0-9]{1,9}([.][0-9]{1,9})*$' THEN string_to_array(p_version, '.')::integer[] END
$$;

ALTER FUNCTION public.idta_template_release(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.idta_template_release(text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.idta_template_release(text) IS
  'A template''s release as numbers, so two are put in order: 1.0.10 after 1.0.9, and 1.0 before 1.0.0. '
  'NULL for a version that is not numbers joined by dots (0354).';

-- -------------------------------------------------------------------------------------------------
-- 2. A released block's replay leaves a later release as it is
-- -------------------------------------------------------------------------------------------------
-- The release the table holds of a template is any of its rows': they share one, but in the statement
-- that brings a later release in, whose own rows are the later. A version either side cannot read
-- decides nothing, so the row is written.
CREATE OR REPLACE FUNCTION public.idta_template_element_as_released() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
    v_held text;
BEGIN
    SELECT e.template_version INTO v_held
      FROM public.idta_template_elements e
     WHERE e.template_id = NEW.template_id
     LIMIT 1;
    IF public.idta_template_release(NEW.template_version) < public.idta_template_release(v_held) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;

ALTER FUNCTION public.idta_template_element_as_released() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.idta_template_element_as_released() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.idta_template_element_as_released() IS
  'BEFORE INSERT OR UPDATE trigger on idta_template_elements. Skips a row of a release older than the one '
  'the table holds of its template (idta_template_release()), so a released block''s replay neither '
  'rewrites the rows a later release replaced nor brings back the elements it dropped (0354).';

SELECT public.replay_trigger('public.idta_template_elements', 'idta_template_element_as_released', $ddl$
CREATE TRIGGER idta_template_element_as_released BEFORE INSERT OR UPDATE ON public.idta_template_elements FOR EACH ROW EXECUTE FUNCTION public.idta_template_element_as_released();
$ddl$);

COMMENT ON COLUMN public.idta_template_elements.template_version IS
  'The bug-fix release of the file the rows were read from, such as 3.0.3. The template_id names the '
  'major and minor version alone. A later release of the template replaces the rows of the one before, '
  'and a replay of the earlier block writes none of them again (0320, 0354).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure, and what the pure release function answers. Nothing is planted and no row is read.
DO $check$
DECLARE
  v_fn regprocedure;
  v_type smallint;
  r text;
BEGIN
  SELECT t.tgtype INTO v_type
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.idta_template_elements'::regclass
     AND t.tgname = 'idta_template_element_as_released'
     AND t.tgfoid = 'public.idta_template_element_as_released()'::regprocedure
     AND t.tgenabled = 'O';
  -- ROW (1), BEFORE (2), INSERT (4) and UPDATE (16).
  IF v_type IS NULL OR v_type & 23 <> 23 THEN
    RAISE EXCEPTION '0354: idta_template_element_as_released is missing, disabled, or not BEFORE INSERT OR UPDATE '
      'FOR EACH ROW (tgtype %), so a released block would put an earlier release back', v_type;
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.idta_template_element_as_released()'::regprocedure,
                              'public.idta_template_release(text)'::regprocedure] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn
                    AND NOT prosecdef AND 'search_path=public, pg_catalog' = ANY (proconfig)) THEN
      RAISE EXCEPTION '0354: % lost its search_path pin or became SECURITY DEFINER', v_fn;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(r, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0354: % may execute %', r, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT (public.idta_template_release('1.0.10') > public.idta_template_release('1.0.9')
          AND public.idta_template_release('2') > public.idta_template_release('1.9.9')
          AND public.idta_template_release('1.0') < public.idta_template_release('1.0.0'))
     OR public.idta_template_release('1.0-rc1') IS NOT NULL THEN
    RAISE EXCEPTION '0354: idta_template_release() does not put releases in order';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
