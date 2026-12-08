-- 0366: Apps names the people who allow each app.
--
-- Access Control › Apps showed how many people allow each app (list_apps()'s people_allowing, 0217)
-- and named them only in the app's drawer, read by app_approvals() once the drawer opens. The table's
-- People column now names the first few as chips, each opening the person on People, with "and N more"
-- to the app's drawer. So the table reads them all in one call, not app_approvals() once a row.
--
--   * list_app_people(p_most) answers, for every app not removed, the first p_most people who allow
--     it now: newest approval first, as the drawer lists them. Administrator only, as list_apps() is.
--     The count stays list_apps()'s, so the column says how many more there are.
--
-- It is a function of its own, not a column more on list_apps(). list_apps() is declared in 0217, and
-- CREATE OR REPLACE cannot change a function's result: 0217 replays before this file on every boot,
-- and would fail on the second one against a list_apps() this file had widened.
--
-- Reasoning: supabase/README.md, "Apps names the people who allow each app (0366)". Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The first people who allow each app
-- -------------------------------------------------------------------------------------------------
-- The same rows app_approvals() reads for one app, for every app at once, cut to p_most each. An app
-- nobody allows has no row; a removed app is left out, as list_apps() leaves it out.
CREATE OR REPLACE FUNCTION public.list_app_people(p_most integer)
RETURNS TABLE(client_id uuid, user_id uuid, email text, display_name text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.has_role(ARRAY['Administrator']) THEN
    RAISE EXCEPTION 'insufficient privileges to list who allows the apps that sign people in'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_most IS NULL OR p_most < 1 OR p_most > 50 THEN
    RAISE EXCEPTION 'p_most is how many people to name for each app, from 1 to 50, not %',
                    coalesce(p_most::text, 'NULL')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT a.client_id, a.user_id, a.email, a.display_name
    FROM (SELECT k.client_id, k.user_id, u.email::text AS email, p.display_name,
                 row_number() OVER (PARTITION BY k.client_id ORDER BY k.granted_at DESC, k.user_id) AS n
            FROM auth.oauth_consents k
            JOIN auth.oauth_clients c ON c.id = k.client_id AND c.deleted_at IS NULL
            JOIN auth.users u ON u.id = k.user_id
            LEFT JOIN public.person_profiles p ON p.user_id = k.user_id
           WHERE k.revoked_at IS NULL) a
   WHERE a.n <= p_most
   ORDER BY a.client_id, a.n;
END
$$;

ALTER FUNCTION public.list_app_people(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_app_people(integer) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_app_people(integer) TO authenticated;

COMMENT ON FUNCTION public.list_app_people(integer) IS
  'Administrator only. For every app not removed, the first p_most people (1 to 50) who allow it now, '
  'newest approval first as app_approvals() lists them: the app''s id, the person''s id, email and '
  'display name. list_apps() counts them all (people_allowing). For the Apps table''s People column, '
  'which names them in one call (0366).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure only. Nothing is planted and nothing gated is called.
DO $check$
DECLARE
  f      constant text := 'public.list_app_people(integer)';
  v_src  text;
  v_role text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = f::regprocedure AND p.prosecdef AND p.provolatile = 's'
     AND p.proconfig = ARRAY['search_path=public'];
  IF v_src IS NULL THEN
    RAISE EXCEPTION '0366: % is not a STABLE SECURITY DEFINER function with its search_path pinned', f;
  END IF;
  IF position('public.has_role(ARRAY[''Administrator''])' IN v_src) = 0
     OR position('k.revoked_at IS NULL' IN v_src) = 0
     OR position('c.deleted_at IS NULL' IN v_src) = 0 THEN
    RAISE EXCEPTION '0366: % does not gate on Administrator and read the approvals in force of the apps not removed', f;
  END IF;

  FOREACH v_role IN ARRAY ARRAY['anon', 'service_role'] LOOP
    IF has_function_privilege(v_role, f, 'EXECUTE') THEN
      RAISE EXCEPTION '0366: % may execute %', v_role, f;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
    RAISE EXCEPTION '0366: authenticated may not execute %; the Apps table calls it', f;
  END IF;

  -- One signature: an overload would make PostgREST's call by argument names ambiguous.
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'list_app_people') <> 1 THEN
    RAISE EXCEPTION '0366: list_app_people() has more than one signature';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
