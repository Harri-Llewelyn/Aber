-- 0370: A seeded vocabulary row takes a later release.
--
-- A row a released block seeds in a vocabulary could not be corrected. db-init replays every file on every
-- boot, so a later block that seeded the correction would be undone by the released block's upsert, or by a
-- released UPDATE such as 0301's or 0305's, and made again by its own: each row written twice on every boot,
-- and a row the correction dropped brought back each time. 0354 settled the rule for the IDTA templates. This
-- file gives it to the six vocabularies.
--
--   * opcua_vocabulary, mtconnect_vocabulary, iso22400_vocabulary, qudt_quantity_kinds, ashrae223_vocabulary
--     and vda5050_vocabulary each gain seed_release: integer, NOT NULL, DEFAULT 1. The released blocks do
--     not name it, so every row they seed is release 1. ADD COLUMN gives the rows an upgraded database holds
--     the default too.
--   * vocabulary_row_as_released(), a BEFORE INSERT OR UPDATE trigger on each, skips a row of a release
--     older than the one the table holds for the row's scope. It also skips an UPDATE that keeps the
--     release of a row a later release seeded. A scope is what one release covers: a companion
--     specification of the OPC UA vocabulary, and the whole table of each of the other five. So a released
--     block's replay, its upsert or its UPDATE, writes none of the rows a later release has replaced and
--     brings back none it dropped.
--   * A later release is a block of its own, in the migration that brings it. Each row names its release,
--     and the block ends with a DELETE of its scope's rows of older releases. The generators write it
--     (scripts/lib/vocabulary-release.mjs). The released blocks stay as they were released.
--
-- No release is taken here: this is the rule, ready for the first correction that needs it. Every row a boot
-- holds today is release 1, so the trigger lets through everything it let through before.
--
-- concept_definitions and concept_sources read these tables, and released files state their columns
-- inline, so seed_release stays out of both.
--
-- Reasoning: supabase/README.md, "A seeded vocabulary row takes a later release (0370)". Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The release each row was seeded from
-- -------------------------------------------------------------------------------------------------
-- A constant default, so ADD COLUMN fills the rows without rewriting the table.
ALTER TABLE public.opcua_vocabulary     ADD COLUMN IF NOT EXISTS seed_release integer NOT NULL DEFAULT 1;
ALTER TABLE public.mtconnect_vocabulary ADD COLUMN IF NOT EXISTS seed_release integer NOT NULL DEFAULT 1;
ALTER TABLE public.iso22400_vocabulary  ADD COLUMN IF NOT EXISTS seed_release integer NOT NULL DEFAULT 1;
ALTER TABLE public.qudt_quantity_kinds  ADD COLUMN IF NOT EXISTS seed_release integer NOT NULL DEFAULT 1;
ALTER TABLE public.ashrae223_vocabulary ADD COLUMN IF NOT EXISTS seed_release integer NOT NULL DEFAULT 1;
ALTER TABLE public.vda5050_vocabulary   ADD COLUMN IF NOT EXISTS seed_release integer NOT NULL DEFAULT 1;

COMMENT ON COLUMN public.opcua_vocabulary.seed_release IS
  'The release of the companion specification''s rows this row was seeded from: 1 for every row a released '
  'block seeds, which names none. A later release replaces the specification''s rows, and a replay of an '
  'earlier block writes none of them again (0370).';
COMMENT ON COLUMN public.mtconnect_vocabulary.seed_release IS
  'The release of the vocabulary this row was seeded from: 1 for every row a released block seeds, which '
  'names none. A later release replaces every row, and a replay of an earlier block writes none of them '
  'again (0370).';
COMMENT ON COLUMN public.iso22400_vocabulary.seed_release IS
  'The release of the vocabulary this row was seeded from: 1 for every row a released block seeds, which '
  'names none. A later release replaces every row, and a replay of an earlier block writes none of them '
  'again (0370).';
COMMENT ON COLUMN public.qudt_quantity_kinds.seed_release IS
  'The release of the vocabulary this row was seeded from: 1 for every row a released block seeds, which '
  'names none. A later release replaces every row, and a replay of an earlier block writes none of them '
  'again (0370).';
COMMENT ON COLUMN public.ashrae223_vocabulary.seed_release IS
  'The release of the vocabulary this row was seeded from: 1 for every row a released block seeds, which '
  'names none. A later release replaces every row, and a replay of an earlier block writes none of them '
  'again (0370).';
COMMENT ON COLUMN public.vda5050_vocabulary.seed_release IS
  'The release of the vocabulary this row was seeded from: 1 for every row a released block seeds, which '
  'names none. A later release replaces every row, and a replay of an earlier block writes none of them '
  'again (0370).';

-- -------------------------------------------------------------------------------------------------
-- 2. A released block's replay leaves a later release as it is
-- -------------------------------------------------------------------------------------------------
-- The release a scope holds is any of its rows': they share one, but in the statement that brings a later
-- release in, whose own rows are the later. An UPDATE that keeps a row's release names no release, as a
-- released block's upsert and a released UPDATE do, so it writes only a row of the first release. One
-- function serves the six tables, so NEW's companion_spec is read through to_jsonb(): a field the other
-- five lack is refused when the body is checked against them.
CREATE OR REPLACE FUNCTION public.vocabulary_row_as_released() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
    v_held integer;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.seed_release > OLD.seed_release OR (NEW.seed_release = OLD.seed_release AND OLD.seed_release = 1) THEN
            RETURN NEW;
        END IF;
        RETURN NULL;
    END IF;
    CASE TG_TABLE_NAME
        WHEN 'opcua_vocabulary' THEN
            SELECT v.seed_release INTO v_held FROM public.opcua_vocabulary v
             WHERE v.companion_spec = to_jsonb(NEW) ->> 'companion_spec' LIMIT 1;
        WHEN 'mtconnect_vocabulary' THEN
            SELECT v.seed_release INTO v_held FROM public.mtconnect_vocabulary v LIMIT 1;
        WHEN 'iso22400_vocabulary' THEN
            SELECT v.seed_release INTO v_held FROM public.iso22400_vocabulary v LIMIT 1;
        WHEN 'qudt_quantity_kinds' THEN
            SELECT v.seed_release INTO v_held FROM public.qudt_quantity_kinds v LIMIT 1;
        WHEN 'ashrae223_vocabulary' THEN
            SELECT v.seed_release INTO v_held FROM public.ashrae223_vocabulary v LIMIT 1;
        WHEN 'vda5050_vocabulary' THEN
            SELECT v.seed_release INTO v_held FROM public.vda5050_vocabulary v LIMIT 1;
    END CASE;
    IF NEW.seed_release < v_held THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;

ALTER FUNCTION public.vocabulary_row_as_released() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.vocabulary_row_as_released() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.vocabulary_row_as_released() IS
  'BEFORE INSERT OR UPDATE trigger on the six seeded vocabularies. Skips a row of a release older than the one '
  'the table holds for its scope (a companion specification of opcua_vocabulary, the whole table of the '
  'others), and an UPDATE that keeps the release of a row a later release seeded. So a released block''s '
  'replay neither rewrites the rows a later release replaced nor brings back the ones it dropped (0370).';

SELECT public.replay_trigger('public.opcua_vocabulary', 'vocabulary_row_as_released', $ddl$
CREATE TRIGGER vocabulary_row_as_released BEFORE INSERT OR UPDATE ON public.opcua_vocabulary FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released();
$ddl$);
SELECT public.replay_trigger('public.mtconnect_vocabulary', 'vocabulary_row_as_released', $ddl$
CREATE TRIGGER vocabulary_row_as_released BEFORE INSERT OR UPDATE ON public.mtconnect_vocabulary FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released();
$ddl$);
SELECT public.replay_trigger('public.iso22400_vocabulary', 'vocabulary_row_as_released', $ddl$
CREATE TRIGGER vocabulary_row_as_released BEFORE INSERT OR UPDATE ON public.iso22400_vocabulary FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released();
$ddl$);
SELECT public.replay_trigger('public.qudt_quantity_kinds', 'vocabulary_row_as_released', $ddl$
CREATE TRIGGER vocabulary_row_as_released BEFORE INSERT OR UPDATE ON public.qudt_quantity_kinds FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released();
$ddl$);
SELECT public.replay_trigger('public.ashrae223_vocabulary', 'vocabulary_row_as_released', $ddl$
CREATE TRIGGER vocabulary_row_as_released BEFORE INSERT OR UPDATE ON public.ashrae223_vocabulary FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released();
$ddl$);
SELECT public.replay_trigger('public.vda5050_vocabulary', 'vocabulary_row_as_released', $ddl$
CREATE TRIGGER vocabulary_row_as_released BEFORE INSERT OR UPDATE ON public.vda5050_vocabulary FOR EACH ROW EXECUTE FUNCTION public.vocabulary_row_as_released();
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure only. Nothing is planted and no row is read.
DO $check$
DECLARE
  v_table text;
  v_type  smallint;
  v_fn    regprocedure := 'public.vocabulary_row_as_released()'::regprocedure;
  r       text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['opcua_vocabulary', 'mtconnect_vocabulary', 'iso22400_vocabulary',
                                 'qudt_quantity_kinds', 'ashrae223_vocabulary', 'vda5050_vocabulary'] LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = v_table AND column_name = 'seed_release'
                      AND data_type = 'integer' AND is_nullable = 'NO' AND column_default = '1') THEN
      RAISE EXCEPTION '0370: %.seed_release is missing, nullable, or does not default to 1, the release every '
        'released block seeds', v_table;
    END IF;
    SELECT t.tgtype INTO v_type
      FROM pg_trigger t
     WHERE t.tgrelid = format('public.%I', v_table)::regclass
       AND t.tgname = 'vocabulary_row_as_released'
       AND t.tgfoid = v_fn
       AND t.tgenabled = 'O';
    -- ROW (1), BEFORE (2), INSERT (4) and UPDATE (16).
    IF v_type IS NULL OR v_type & 23 <> 23 THEN
      RAISE EXCEPTION '0370: vocabulary_row_as_released on % is missing, disabled, or not BEFORE INSERT OR UPDATE '
        'FOR EACH ROW (tgtype %), so a released block would put an earlier release back', v_table, v_type;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn AND prosrc LIKE format('%%WHEN %L THEN%%', v_table)) THEN
      RAISE EXCEPTION '0370: vocabulary_row_as_released() has no scope for %', v_table;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn
                  AND NOT prosecdef AND 'search_path=public, pg_catalog' = ANY (proconfig)) THEN
    RAISE EXCEPTION '0370: % lost its search_path pin or became SECURITY DEFINER', v_fn;
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(r, v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0370: % may execute %', r, v_fn;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
