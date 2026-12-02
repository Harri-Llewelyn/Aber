-- 0357: A missing imported vocabulary answers not found.
--
-- remove_site_vocabulary() and set_site_vocabulary_sharing() (0306) raised no_data_found (P0002)
-- themselves for an id no imported vocabulary holds. PostgREST answers the whole P0 class 500, so a
-- client could not tell a missing vocabulary from a fault. Both now call raise_not_found() (0165), as
-- the rule for saying "not found" asks: the API answers 404, and the body still carries code P0002 and
-- the same message.
--
--   * Each function is 0306's body with that one line changed. Its gate, its second factor, its row
--     lock, its Audit Trail row and its answer are 0306's.
--   * raise_not_found() runs only for a SECURITY DEFINER function owned by postgres, so the owner is
--     stated again with the grants.
--   * No other function's latest body raises P0002 itself: 0165 brought 0001's under the rule.
--
-- Reasoning: supabase/README.md, "A missing imported vocabulary answers not found (0357)".
-- Idempotent.
--
-- Redefines public.remove_site_vocabulary: 0357 answers 404 for an id no vocabulary holds, through
--   raise_not_found(); 0306 raises P0002 itself, which PostgREST answers 500. The rest is 0306's
-- Redefines public.set_site_vocabulary_sharing: 0357 answers 404 for an id no vocabulary holds,
--   through raise_not_found(); 0306 raises P0002 itself, which PostgREST answers 500. The rest is
--   0306's

BEGIN;

CREATE OR REPLACE FUNCTION public.remove_site_vocabulary(p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
DECLARE
    v_uid      uuid := auth.uid();
    v_row      public.site_vocabularies%ROWTYPE;
    v_concepts integer;
    v_metrics  integer;
BEGIN
    IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator']) THEN
        RAISE EXCEPTION 'Only an Administrator may remove an imported vocabulary.'
              USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.require_mfa();

    SELECT * INTO v_row FROM public.site_vocabularies WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        PERFORM public.raise_not_found('No imported vocabulary has that id. It may have been removed already.');
    END IF;
    SELECT count(*) INTO v_concepts FROM public.site_vocabulary_concepts WHERE vocabulary_id = p_id;
    SELECT count(*) INTO v_metrics FROM public.metric_catalog WHERE site_vocabulary_id = p_id;

    -- The file's concepts go with it, and a linked metric keeps its id and loses the link.
    DELETE FROM public.site_vocabularies WHERE id = p_id;

    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source, causation_id, recorded_at
    ) VALUES (
        'site_vocabularies', p_id, 'SITE_VOCABULARY_REMOVED',
        jsonb_strip_nulls(jsonb_build_object(
            'name', v_row.name,
            'kind', v_row.kind,
            'source_format', v_row.source_format,
            'standard_name', v_row.standard_name,
            'standard_edition', v_row.standard_edition,
            'standard_publisher', v_row.standard_publisher,
            'version', v_row.version,
            'sha256', v_row.sha256,
            'concepts', v_concepts,
            'metrics_linked', v_metrics,
            'definitions_shareable', v_row.definitions_shareable)),
        NULL, v_uid, public.audit_actor_source(), txid_current(), now()
    );

    RETURN jsonb_build_object('id', p_id, 'name', v_row.name, 'concepts', v_concepts, 'metrics_linked', v_metrics);
END;
$fn$;

ALTER FUNCTION public.remove_site_vocabulary(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.remove_site_vocabulary(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.remove_site_vocabulary(uuid) TO authenticated;

COMMENT ON FUNCTION public.remove_site_vocabulary(uuid) IS
  'Removes an imported vocabulary and its concepts. A metric that was started from it keeps its id and loses the link, and an export falls back to the catalog description. Administrator only, behind the second factor (42501); an id that is not held is P0002, through raise_not_found(), which PostgREST answers 404. Returns { id, name, concepts, metrics_linked }, and files SITE_VOCABULARY_REMOVED (0306, 0357).';

CREATE OR REPLACE FUNCTION public.set_site_vocabulary_sharing(p_id uuid, p_shareable boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
DECLARE
    v_uid uuid := auth.uid();
    v_row public.site_vocabularies%ROWTYPE;
BEGIN
    IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator']) THEN
        RAISE EXCEPTION 'Only an Administrator may change whether an imported vocabulary''s definitions are shared.'
              USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM public.require_mfa();
    IF p_shareable IS NULL THEN
        RAISE EXCEPTION 'Say whether the definitions are shared: true or false.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_row FROM public.site_vocabularies WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        PERFORM public.raise_not_found('No imported vocabulary has that id. It may have been removed.');
    END IF;

    -- The answer it already has is not a change, so it leaves no row.
    IF v_row.definitions_shareable IS DISTINCT FROM p_shareable THEN
        UPDATE public.site_vocabularies SET definitions_shareable = p_shareable WHERE id = p_id;
        INSERT INTO public.audit_trail (
            entity_type, entity_id, action, old_data, new_data, changed_by, actor_source, causation_id, recorded_at
        ) VALUES (
            'site_vocabularies', p_id, 'SITE_VOCABULARY_SHARING_CHANGED',
            jsonb_build_object('name', v_row.name, 'definitions_shareable', v_row.definitions_shareable),
            jsonb_build_object('name', v_row.name, 'definitions_shareable', p_shareable,
                               'changed_by_email', nullif(auth.jwt() ->> 'email', '')),
            v_uid, public.audit_actor_source(), txid_current(), now()
        );
    END IF;

    RETURN jsonb_build_object('id', p_id, 'name', v_row.name, 'definitions_shareable', p_shareable);
END;
$fn$;

ALTER FUNCTION public.set_site_vocabulary_sharing(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_site_vocabulary_sharing(uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_site_vocabulary_sharing(uuid, boolean) TO authenticated;

COMMENT ON FUNCTION public.set_site_vocabulary_sharing(uuid, boolean) IS
  'The Administrator''s confirmation that the licence lets an imported vocabulary''s definitions be shared (true), or that it does not (false). Until it is true concept_definitions leaves the definitions out and an export carries the ids and preferred names. Administrator only, behind the second factor (42501); an id that is not held is P0002, through raise_not_found(), which PostgREST answers 404. A change files SITE_VOCABULARY_SHARING_CHANGED; the answer it already has files nothing (0306, 0357).';

COMMIT;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn   text;
  v_role text;
  v_def  text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.remove_site_vocabulary(uuid)', 'public.set_site_vocabulary_sharing(uuid, boolean)'] LOOP
    -- raise_not_found() runs only for a SECURITY DEFINER function owned by postgres.
    SELECT p.prosrc INTO v_def FROM pg_proc p
     WHERE p.oid = v_fn::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=public']
       AND p.proowner = 'postgres'::regrole;
    IF v_def IS NULL THEN
      RAISE EXCEPTION '0357: % is not SECURITY DEFINER, owned by postgres and pinned; raise_not_found() would refuse it', v_fn;
    END IF;
    IF position('PERFORM public.raise_not_found(''No imported vocabulary has that id.' IN v_def) = 0
       OR position('P0002' IN v_def) > 0 THEN
      RAISE EXCEPTION '0357: % does not say a missing vocabulary through raise_not_found(); PostgREST would answer 500', v_fn;
    END IF;
    IF position('public.has_role(ARRAY[''Administrator''])' IN v_def) = 0
       OR position('PERFORM public.require_mfa();' IN v_def) = 0 THEN
      RAISE EXCEPTION '0357: % does not ask for an Administrator and the second factor', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['anon', 'service_role'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0357: % may execute %', v_role, v_fn;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0357: authenticated may not execute %; the dashboard calls it', v_fn;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
