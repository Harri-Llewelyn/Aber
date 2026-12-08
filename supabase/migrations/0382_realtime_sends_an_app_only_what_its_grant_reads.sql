-- 0382: Realtime sends an app only what its grant reads.
--
-- A Realtime client sends its token inside the WebSocket's join message, where the gateway cannot
-- read it, and Realtime never runs auth_pre_request(). It checks each change against the table's
-- policies as the subscriber, so a token GoTrue issued to an app received every published row any
-- signed-in account reads: areas, cells, devices, gateways and most platform alerts. 0381 gives
-- an outside app a grant; this file makes those five tables answer it too.
--
--   * app_may_read(permission) is true for every token that names no app, and for an app's token
--     only when the reads its app's grant and its person both hold (app_token_reads(), 0381)
--     include that one.
--   * A restrictive policy on each of the five asks it for telemetry:read, so an app with no such
--     read receives nothing from them, over Realtime or the API. Every other caller is answered by
--     the table's own policies, as before. capture_jobs and playback_jobs, the other two published
--     tables, name roles, which an app's token never holds.
--
-- Reasoning: supabase/README.md, "Realtime sends an app only what its grant reads (0382)".
-- Idempotent.

CREATE OR REPLACE FUNCTION public.app_may_read(p_permission text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(auth.jwt() ->> 'client_id', '') = ''
      OR p_permission = ANY (public.app_token_reads(auth.jwt() ->> 'client_id', auth.uid()))
$$;

ALTER FUNCTION public.app_may_read(p_permission text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.app_may_read(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.app_may_read(text) TO authenticated;

COMMENT ON FUNCTION public.app_may_read(p_permission text) IS
  'For a restrictive policy. True for a token that names no app; for a token GoTrue issued to an '
  'app, true only when p_permission is among the reads its live app''s grant and its person both '
  'hold (app_token_reads(), 0381). Asked once a query, from a subquery (0382).';

BEGIN;
SELECT public.replay_policy('public.areas', 'areas_select_app_grant', $ddl$
CREATE POLICY areas_select_app_grant ON public.areas AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.app_may_read('telemetry:read'::text) AS app_may_read));
$ddl$);
SELECT public.replay_policy('public.cells', 'cells_select_app_grant', $ddl$
CREATE POLICY cells_select_app_grant ON public.cells AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.app_may_read('telemetry:read'::text) AS app_may_read));
$ddl$);
SELECT public.replay_policy('public.devices', 'devices_select_app_grant', $ddl$
CREATE POLICY devices_select_app_grant ON public.devices AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.app_may_read('telemetry:read'::text) AS app_may_read));
$ddl$);
SELECT public.replay_policy('public.gateways', 'gateways_select_app_grant', $ddl$
CREATE POLICY gateways_select_app_grant ON public.gateways AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.app_may_read('telemetry:read'::text) AS app_may_read));
$ddl$);
SELECT public.replay_policy('public.platform_alerts', 'platform_alerts_select_app_grant', $ddl$
CREATE POLICY platform_alerts_select_app_grant ON public.platform_alerts AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.app_may_read('telemetry:read'::text) AS app_may_read));
$ddl$);
COMMIT;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_table text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.app_may_read(text)'::regprocedure
                  AND provolatile = 's' AND prosecdef AND proconfig = ARRAY['search_path=public']) THEN
    RAISE EXCEPTION '0382: app_may_read() is not STABLE SECURITY DEFINER with its search_path pinned';
  END IF;
  IF has_function_privilege('anon', 'public.app_may_read(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.app_may_read(text)', 'EXECUTE') THEN
    RAISE EXCEPTION '0382: app_may_read() is not authenticated''s alone';
  END IF;

  FOREACH v_table IN ARRAY ARRAY['areas', 'cells', 'devices', 'gateways', 'platform_alerts'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies p
                    WHERE p.schemaname = 'public' AND p.tablename = v_table
                      AND p.policyname = v_table || '_select_app_grant'
                      AND p.permissive = 'RESTRICTIVE' AND p.cmd = 'SELECT'
                      AND p.roles = ARRAY['authenticated']::name[]
                      AND p.qual LIKE '%app_may_read(''telemetry:read''::text)%') THEN
      RAISE EXCEPTION '0382: % has no restrictive policy asking app_may_read() for telemetry:read', v_table;
    END IF;
  END LOOP;

  -- A token that names no app is answered as before; an app's with no grant is not.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  IF NOT public.app_may_read('telemetry:read') THEN
    RAISE EXCEPTION '0382: app_may_read() refused a token that names no app';
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated',
                      'client_id', gen_random_uuid())::text, true);
  IF public.app_may_read('telemetry:read') THEN
    RAISE EXCEPTION '0382: app_may_read() answered an app that holds no grant';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
END
$check$;

NOTIFY pgrst, 'reload schema';
