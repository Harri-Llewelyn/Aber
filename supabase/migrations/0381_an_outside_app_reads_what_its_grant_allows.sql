-- 0381: An outside app reads what its grant allows.
--
-- 0235 refused every token GoTrue's OAuth server issued to an app on the API, and 0260 let an
-- Administrator register an app that signs people in and reaches nothing else. An app such as an AAS
-- viewer or an MCP host could not read as the person who signed in. Now an Administrator gives each
-- outside app a grant, on Access Control › Apps:
--
--   * app_grants holds it, a row per read, keyed by the app's client_id. The menu is reads alone
--     (app_grantable_reads()), because GoTrue issues every app's token at aal1 and a write would be
--     refused for the people MFA covers. set_app_grant() is the one writer: Administrator only,
--     through require_mfa(), never one of the stack's own four apps, and one APP_GRANT_CHANGED row
--     in the app's lane of the Audit Trail.
--   * app_read_routes() names the PostgREST requests each read opens. app_token_reads() is what a
--     token reaches: the reads its live app's grant names and its person's own role holds.
--   * cold_storage_rows(), gated on roles, answers an app's token that reads telemetry for a person
--     whose role reads the Cold Storage page.
--   * auth_pre_request() serves an app's token on GET or HEAD of those routes alone, in the public
--     schema; with no read it is refused as 0235 refused it. has_authority() answers the same intersection, and has_role()
--     stays false for an app's token.
--   * list_app_grants() for the Apps tab and app_reads_for_consent() for the consent page.
--
-- Realtime is 0382's. The gateway admits an outside app's reads in supabase/envoy.yaml.
--
-- Reasoning: supabase/README.md, "An outside app reads what its grant allows (0381)".
-- Idempotent.
--
-- Redefines public.has_authority: an app's token holds the permissions its live app's grant and its
--   person both hold, where 0235 gave it none; 0001's arms for a person and a machine are unchanged
-- Redefines public.auth_pre_request: an app's token is served on GET or HEAD of the routes its reads
--   open, then meets the arms after it; with no read it is refused first, as 0235 refused it. 0205's
--   body is otherwise unchanged
-- Redefines public.audit_trail_action_kinds: lists APP_GRANT_CHANGED in the app's lane after
--   APP_RESTORED, and carries 0377's rows unchanged
-- Redefines public.cold_storage_rows: an app's token reads the catalogue where its grant and its
--   person read telemetry and the person's role reads the Cold Storage page; 0001's role arm and
--   columns are unchanged

-- -------------------------------------------------------------------------------------------------
-- 1. The grant
-- -------------------------------------------------------------------------------------------------
-- No key to auth.oauth_clients: GoTrue owns that table and its migrations. Every reader joins the
-- live app instead, so a removed app's rows grant nothing.
CREATE TABLE IF NOT EXISTS public.app_grants (
    client_id uuid NOT NULL,
    permission_id uuid NOT NULL,
    granted_by uuid,
    granted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT app_grants_pkey PRIMARY KEY (client_id, permission_id),
    CONSTRAINT app_grants_permission_id_fkey FOREIGN KEY (permission_id) REFERENCES public.permissions(id) ON DELETE CASCADE,
    CONSTRAINT app_grants_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE public.app_grants OWNER TO postgres;
ALTER TABLE public.app_grants ENABLE ROW LEVEL SECURITY;

-- Read through list_app_grants() and written through set_app_grant(), never directly.
REVOKE ALL ON TABLE public.app_grants FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.app_grants IS
  'What an outside app may read as the person who signed in to it: one row per read, keyed by the '
  'app''s client_id (auth.oauth_clients.id), naming a permission app_grantable_reads() offers. A '
  'token the app holds reaches the reads its grant names and its person''s own role holds '
  '(app_token_reads()). Written only by set_app_grant(), Administrator only (0381).';

-- -------------------------------------------------------------------------------------------------
-- 2. The menu, and the requests each read opens
-- -------------------------------------------------------------------------------------------------
-- Mirrored by APP_READS in frontend/src/utils/apps.js (mirror check 242).
CREATE OR REPLACE FUNCTION public.app_grantable_reads() RETURNS text[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT ARRAY['telemetry:read', 'audit_trail:read']
$$;

ALTER FUNCTION public.app_grantable_reads() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.app_grantable_reads() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.app_grantable_reads() IS
  'The reads an Administrator may grant an outside app, in the order the Apps tab lists them: '
  'telemetry:read (assets, readings, alerts, the AAS and what data is held) and audit_trail:read '
  '(the Audit Trail''s asset lane). Reads alone (0381).';

-- A route is PostgREST's request.path: a relation, or rpc/ and a function. Each is STABLE or a
-- relation, so a GET of it runs in a read-only transaction. The two probes are what i3X and aas-api
-- ask before they read as the caller.
CREATE OR REPLACE FUNCTION public.app_read_routes()
RETURNS TABLE(permission text, route text)
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT r.permission, r.route
    FROM (VALUES
      -- The assets, and what their metrics mean.
      ('telemetry:read', '/areas'),
      ('telemetry:read', '/cells'),
      ('telemetry:read', '/gateways'),
      ('telemetry:read', '/devices'),
      ('telemetry:read', '/device_locations'),
      ('telemetry:read', '/device_nameplate'),
      ('telemetry:read', '/device_schemas'),
      ('telemetry:read', '/device_sparkplug_topics'),
      ('telemetry:read', '/device_uns_paths'),
      ('telemetry:read', '/asset_config'),
      ('telemetry:read', '/schemas'),
      ('telemetry:read', '/metric_catalog'),
      ('telemetry:read', '/metric_semantic_ids'),
      ('telemetry:read', '/metric_semantic_id_crosswalk'),
      ('telemetry:read', '/concept_definitions'),
      ('telemetry:read', '/concept_sources'),
      ('telemetry:read', '/site_vocabularies'),
      ('telemetry:read', '/site_vocabulary_concepts'),
      ('telemetry:read', '/idta_submodel_templates'),
      ('telemetry:read', '/idta_template_elements'),
      -- The readings, live and past. History is read through the functions, which bound a read;
      -- the raw table and its rollups are not opened.
      ('telemetry:read', '/telemetry_latest'),
      ('telemetry:read', '/rpc/telemetry_page'),
      ('telemetry:read', '/rpc/telemetry_rollup_page'),
      ('telemetry:read', '/rpc/telemetry_carried'),
      ('telemetry:read', '/rpc/telemetry_changes'),
      ('telemetry:read', '/rpc/telemetry_hour_of_day'),
      ('telemetry:read', '/rpc/derived_series'),
      -- What data is held, and which spans are on Cold Storage.
      ('telemetry:read', '/telemetry_horizons'),
      ('telemetry:read', '/rpc/telemetry_coverage'),
      ('telemetry:read', '/rpc/cold_storage_rows'),
      -- The alerts.
      ('telemetry:read', '/platform_alerts'),
      ('telemetry:read', '/platform_alerts_active'),
      ('telemetry:read', '/rpc/alert_occurrences'),
      ('telemetry:read', '/rpc/i3x_auth_probe'),
      ('telemetry:read', '/rpc/auth_probe'),
      -- The Audit Trail's asset lane, which its policies admit on audit_trail:read, and the record
      -- of deleted assets.
      ('audit_trail:read', '/audit_trail'),
      ('audit_trail:read', '/rpc/audit_trail_page'),
      ('audit_trail:read', '/rpc/audit_trail_page_ordered'),
      ('audit_trail:read', '/retired_entities'),
      -- The names of the people they show, where Aber names them to the person.
      ('audit_trail:read', '/rpc/display_names_for'),
      ('audit_trail:read', '/rpc/i3x_auth_probe'),
      ('audit_trail:read', '/rpc/auth_probe')
    ) AS r(permission, route)
$$;

ALTER FUNCTION public.app_read_routes() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.app_read_routes() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.app_read_routes() IS
  'The PostgREST requests each read an outside app may be granted opens, as request.path: a '
  'relation, or /rpc/ and a STABLE function. auth_pre_request() serves an app''s token on a GET or '
  'HEAD of these alone (0381).';

-- -------------------------------------------------------------------------------------------------
-- 3. What a token issued to an app reaches
-- -------------------------------------------------------------------------------------------------
-- The reads the app's grant names that its person's role holds too; none for a removed or unknown
-- app, a stack app or a person with no role. The client is compared as text, so a claim that is no
-- uuid matches nothing rather than failing the request.
CREATE OR REPLACE FUNCTION public.app_token_reads(p_client_id text, p_user_id uuid) RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(array_agg(DISTINCT p.name ORDER BY p.name), '{}')
    FROM public.app_grants g
    JOIN auth.oauth_clients c ON c.id = g.client_id AND c.deleted_at IS NULL
    JOIN public.permissions p ON p.id = g.permission_id
   WHERE g.client_id::text = p_client_id
     AND p.name = ANY (public.app_grantable_reads())
     AND EXISTS (SELECT 1
                   FROM public.user_roles ur
                   JOIN public.role_permissions rp ON rp.role_id = ur.role_id
                  WHERE ur.user_id = p_user_id
                    AND rp.permission_id = g.permission_id)
$$;

ALTER FUNCTION public.app_token_reads(p_client_id text, p_user_id uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.app_token_reads(text, uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.app_token_reads(p_client_id text, p_user_id uuid) IS
  'The reads a token GoTrue issued to app p_client_id for person p_user_id reaches: those the live '
  'app''s grant names (app_grants) that the person''s own role also holds, sorted. Empty for a '
  'removed or unknown app, an app with no grant or a person with no role. Called by '
  'has_authority(), auth_pre_request() and cold_storage_rows() (0381) and app_may_read() (0382).';

-- 0001's body but for the app arm: an app's token holds the intersection, never a machine's arm.
CREATE OR REPLACE FUNCTION public.has_authority(allowed_permissions text[]) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    -- One arm or another, never two: the trigger on user_roles guarantees an identity cannot be in
    -- both of the last two sets. An anonymous caller takes the person arm, matches nothing, and
    -- returns false. A token GoTrue issued to an app carries its client_id and holds what the app's
    -- grant and the person both hold (0381).
    SELECT CASE
        WHEN coalesce(auth.jwt() ->> 'client_id', '') <> '' THEN
            public.app_token_reads(auth.jwt() ->> 'client_id', auth.uid()) && allowed_permissions
        WHEN public.is_machine_principal(auth.uid()) THEN EXISTS (
            SELECT 1
              FROM public.principal_permissions pp
              JOIN public.permissions p ON p.id = pp.permission_id
             WHERE pp.principal_id = auth.uid()
               AND p.name = ANY (allowed_permissions)
        )
        ELSE EXISTS (
            SELECT 1
              FROM public.user_roles ur
              JOIN public.role_permissions rp ON rp.role_id = ur.role_id
              JOIN public.permissions p ON p.id = rp.permission_id
             WHERE ur.user_id = auth.uid()
               AND p.name = ANY (allowed_permissions)
        )
    END;
$$;

ALTER FUNCTION public.has_authority(allowed_permissions text[]) OWNER TO postgres;

COMMENT ON FUNCTION public.has_authority(allowed_permissions text[]) IS 'True when the caller holds any of these PERMISSIONS. A machine principal resolves through principal_permissions, a person through user_roles -> role_permissions, and nothing resolves through both. A token GoTrue issued to an app, which carries a client_id, holds the permissions its live app''s grant names and its person''s role also holds (app_token_reads(), 0381), and no role. Use it where a policy would otherwise name a role that machine principals happen to share; has_role() remains the predicate for the 58 sites that name Administrator or Shopfloor_Manager, which no machine has ever satisfied.';

-- 0205's body, with 0235's arm now serving an app's token on the reads it holds.
CREATE OR REPLACE FUNCTION public.auth_pre_request() RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_claims  text;
  v_jti     text;
  v_sub     text;
  v_session text;
  v_client  text;
  v_reads   text[];
  v_method  text;
  v_path    text;
  v_schema  text;
BEGIN
  -- NO CLAIMS IS THE COMMON CASE, NOT AN ANOMALY. Every unauthenticated request arrives here with
  -- this GUC unset -- the `true` argument is what makes that return NULL instead of raising.
  v_claims := current_setting('request.jwt.claims', true);
  IF v_claims IS NULL OR v_claims = '' THEN
    RETURN;
  END IF;

  BEGIN
    v_jti     := (v_claims::jsonb) ->> 'jti';
    v_sub     := (v_claims::jsonb) ->> 'sub';
    v_session := (v_claims::jsonb) ->> 'session_id';
    v_client  := (v_claims::jsonb) ->> 'client_id';
  EXCEPTION WHEN others THEN
    -- CLAIMS THAT WILL NOT PARSE ARE NOT THIS FUNCTION'S BUSINESS. PostgREST has already validated
    -- the signature to get here, so malformed JSON in this GUC is a PostgREST-side surprise rather
    -- than an attack this can meaningfully answer -- and raising would take the whole API down
    -- over a condition that has nothing to do with revocation.
    RETURN;
  END;

  -- ------------------------------------------------------------------------------------------
  -- A token GoTrue issued to an app (0235, 0381)
  -- ------------------------------------------------------------------------------------------
  -- Its client_id names the app. It reaches the reads its app's grant and its person both hold, on
  -- a GET or HEAD of the routes they open, whoever relays the request. With none it is refused
  -- first, as no other state could lift that; a served one meets the arms below.
  IF v_client IS NOT NULL AND v_client <> '' THEN
    IF v_sub ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_reads := public.app_token_reads(v_client, v_sub::uuid);
    END IF;
    IF coalesce(cardinality(v_reads), 0) = 0 THEN
      RAISE EXCEPTION 'this token was issued to an app, and reaches only that app''s own routes'
        USING ERRCODE = 'insufficient_privilege',
              DETAIL = 'client ' || v_client,
              HINT   = 'An app reads the API only where an Administrator has given it a grant on '
                       'Access Control > Apps, and only what the person''s own role reads too. This '
                       'one reads nothing as this person. Call the API with the person''s own '
                       'session or a machine identity''s token.';
    END IF;
    v_method := current_setting('request.method', true);
    v_path   := current_setting('request.path', true);
    IF v_method IS NULL OR v_method NOT IN ('GET', 'HEAD') THEN
      RAISE EXCEPTION 'a token issued to an app only reads'
        USING ERRCODE = 'insufficient_privilege',
              DETAIL = 'client ' || v_client || ', ' || coalesce(v_method, 'no method') || ' '
                       || coalesce(v_path, 'no path'),
              HINT   = 'An app is granted reads alone. Send GET or HEAD.';
    END IF;
    -- The routes are public's; a request for another schema the API serves reaches none of them.
    v_schema := coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'accept-profile',
                         'public');
    IF v_schema <> 'public' OR NOT EXISTS (SELECT 1 FROM public.app_read_routes() r
                                            WHERE r.permission = ANY (v_reads) AND r.route = v_path) THEN
      RAISE EXCEPTION 'this app''s grant does not reach %', coalesce(v_path, 'this request')
        USING ERRCODE = 'insufficient_privilege',
              DETAIL = 'client ' || v_client || ', reads ' || array_to_string(v_reads, ', ')
                       || ', schema ' || v_schema,
              HINT   = 'An Administrator chooses what an app reads on Access Control > Apps. It '
                       'reaches what its grant names and the person''s own role reads too.';
    END IF;
  END IF;

  -- ------------------------------------------------------------------------------------------
  -- The principal denylist, checked first
  -- ------------------------------------------------------------------------------------------
  -- The order is about the message: after a principal revocation both arms match, and "this
  -- identity has been revoked" is the fact that explains both. The cast is guarded because `sub`
  -- is a claim, and a bare cast on a malformed one would abort every request through this hook.
  IF v_sub IS NOT NULL AND v_sub <> '' THEN
    BEGIN
      IF EXISTS (
        SELECT 1 FROM public.revoked_service_principals WHERE principal_id = v_sub::uuid
      ) THEN
        RAISE EXCEPTION 'this identity has been revoked'
          USING ERRCODE = 'insufficient_privilege',
                DETAIL = 'principal ' || v_sub,
                HINT   = 'The service principal this token names was withdrawn by an '
                         'Administrator. Every token naming it is refused, including ones issued '
                         'afterwards, until the principal is reinstated.';
      END IF;
    EXCEPTION
      -- RE-RAISED, NOT SWALLOWED. Only the CAST is being guarded here; the refusal above must
      -- travel. Catching everything would make the control silently fail open, which is the one
      -- failure mode a denylist must not have.
      WHEN insufficient_privilege THEN RAISE;
      WHEN invalid_text_representation THEN NULL;
    END;
  END IF;

  -- ------------------------------------------------------------------------------------------
  -- A person whose access an Administrator removed (0170)
  -- ------------------------------------------------------------------------------------------
  -- Their role went at once, but a token issued before the removal is still signed and unexpired.
  -- restore_person_access() deletes the row, so the same token is served again straight away.
  -- A pattern test before the cast rather than an exception block: a second subtransaction on
  -- every request is the cost this arm avoids. GoTrue writes `sub` in this canonical form.
  IF v_sub ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    IF EXISTS (SELECT 1 FROM public.access_removals WHERE user_id = v_sub::uuid) THEN
      RAISE EXCEPTION 'this person''s access has been removed'
        USING ERRCODE = 'insufficient_privilege',
              DETAIL = 'user ' || v_sub,
              HINT   = 'An Administrator removed this person''s access on the People tab. Every '
                       'token naming them is refused until an Administrator restores it.';
    END IF;
  END IF;

  -- ------------------------------------------------------------------------------------------
  -- A session that has ended (0205)
  -- ------------------------------------------------------------------------------------------
  -- After the removal arm, whose message explains both when both match. Raised as
  -- raise_not_found() (0165) raises its 404: PostgREST answers the status in the detail, and
  -- the code in the message reaches the dashboard, which reads it as a session to sign in again.
  IF v_session ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND NOT EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_session::uuid) THEN
    RAISE SQLSTATE 'PGRST'
      USING MESSAGE = json_build_object(
              'code', 'session_not_found',
              'message', 'this session has ended',
              'details', 'session ' || v_session,
              'hint', 'The session was signed out, or its password was changed. Sign in again '
                      'for a new token.')::text,
            DETAIL = json_build_object(
              'status', 401,
              'headers', json_build_object(
                'WWW-Authenticate',
                'Bearer error="invalid_token", error_description="the session has ended"'))::text;
  END IF;

  -- ------------------------------------------------------------------------------------------
  -- The token denylist (0074)
  -- ------------------------------------------------------------------------------------------
  -- A token with no `jti` (every human session, the anon and service_role keys) is unrevokable by
  -- this arm and must still be served. The subject arm above does not share that exemption.
  IF v_jti IS NOT NULL AND v_jti <> '' AND EXISTS (
    SELECT 1 FROM public.revoked_service_tokens
     WHERE jti = v_jti AND expires_at > now()
  ) THEN
    RAISE EXCEPTION 'this token has been revoked'
      USING ERRCODE = 'insufficient_privilege',
            DETAIL = 'jti ' || v_jti,
            HINT   = 'This credential was withdrawn by an Administrator. Minting a new token is '
                     'the only way back; the revoked one cannot be reinstated.';
  END IF;
END;
$$;

ALTER FUNCTION public.auth_pre_request() OWNER TO postgres;

COMMENT ON FUNCTION public.auth_pre_request() IS 'PostgREST db-pre-request hook: aborts the request when the caller''s JWT carries a revoked jti (0074), names a revoked service principal (0076), names a person whose access an Administrator removed, until it is restored (0170), or names a GoTrue session that has ended, with 401 session_not_found (0205). A token GoTrue issued to an app, which carries a client_id, is served only on a GET or HEAD of the routes app_read_routes() gives the reads its app''s grant and its person both hold, in the public schema, and then meets those arms; with no such read it is refused before any of them (0235, 0381). Returns quietly for every other condition -- no claims, unparseable claims, a token with no jti or session_id, a sub that is not a uuid -- because those are the ordinary majority and refusing them would take the whole API down.';

-- -------------------------------------------------------------------------------------------------
-- 4. Giving an app a grant, and reading it
-- -------------------------------------------------------------------------------------------------
-- The whole grant at once: p_permissions replaces it, and an empty list leaves the app sign-in
-- only. A grant the app already holds writes nothing. Returns the grant, in the menu's order.
CREATE OR REPLACE FUNCTION public.set_app_grant(p_client_id uuid, p_permissions text[]) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_menu  text[] := public.app_grantable_reads();
  v_want  text[];
  v_old   text[];
  v_name  text;
  v_perm  text;
BEGIN
  IF NOT public.has_role(ARRAY['Administrator']) THEN
    RAISE EXCEPTION 'insufficient privileges to change what an app may read'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  IF p_client_id = ANY (public.stack_app_ids()) THEN
    RAISE EXCEPTION 'this app is part of Aber: it reaches its own routes, and is given no grant'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOREACH v_perm IN ARRAY coalesce(p_permissions, '{}') LOOP
    IF v_perm IS NULL OR NOT v_perm = ANY (v_menu) THEN
      RAISE EXCEPTION 'an app may be granted reads alone, and % is not one: choose from %',
        coalesce(v_perm, 'NULL'), array_to_string(v_menu, ', ')
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  SELECT coalesce(array_agg(m.perm ORDER BY m.n), '{}') INTO v_want
    FROM unnest(v_menu) WITH ORDINALITY AS m(perm, n)
   WHERE m.perm = ANY (coalesce(p_permissions, '{}'));

  -- One change to an app's grant at a time, so two Administrators cannot interleave theirs.
  PERFORM pg_advisory_xact_lock(hashtextextended('public.set_app_grant:' || p_client_id::text, 0));
  SELECT c.client_name INTO v_name
    FROM auth.oauth_clients c
   WHERE c.id = p_client_id AND c.deleted_at IS NULL;
  IF NOT FOUND THEN
    PERFORM public.raise_not_found(format('app %s not found: it was removed, or was never registered',
                                          coalesce(p_client_id::text, 'NULL')));
  END IF;

  SELECT coalesce(array_agg(m.perm ORDER BY m.n), '{}') INTO v_old
    FROM unnest(v_menu) WITH ORDINALITY AS m(perm, n)
   WHERE EXISTS (SELECT 1 FROM public.app_grants g JOIN public.permissions p ON p.id = g.permission_id
                  WHERE g.client_id = p_client_id AND p.name = m.perm);
  IF v_old = v_want THEN
    RETURN v_want;
  END IF;

  DELETE FROM public.app_grants g
   WHERE g.client_id = p_client_id
     AND g.permission_id NOT IN (SELECT p.id FROM public.permissions p WHERE p.name = ANY (v_want));
  INSERT INTO public.app_grants (client_id, permission_id, granted_by)
  SELECT p_client_id, p.id, auth.uid()
    FROM public.permissions p
   WHERE p.name = ANY (v_want)
  ON CONFLICT (client_id, permission_id) DO NOTHING;

  INSERT INTO public.audit_trail (
      entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
      causation_id, recorded_at
  ) VALUES (
      'oauth_clients', p_client_id, 'APP_GRANT_CHANGED',
      jsonb_build_object('name', v_name, 'grant', to_jsonb(v_old)),
      jsonb_build_object('name', v_name, 'grant', to_jsonb(v_want)),
      auth.uid(), public.audit_actor_source(), txid_current(), now()
  );
  RETURN v_want;
END
$$;

ALTER FUNCTION public.set_app_grant(p_client_id uuid, p_permissions text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_app_grant(uuid, text[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_app_grant(uuid, text[]) TO authenticated;

COMMENT ON FUNCTION public.set_app_grant(p_client_id uuid, p_permissions text[]) IS
  'Administrator only, with a second factor while Settings requires one. Replaces what an outside '
  'app may read with p_permissions, each one of app_grantable_reads(); an empty list leaves it '
  'sign-in only. The stack''s own four apps are refused (42501), a removed or unknown app is a 404, '
  'and a grant it already holds writes nothing. Otherwise one APP_GRANT_CHANGED row in the app''s '
  'lane, with the grant before and after. Returns the grant in the menu''s order (0381).';

-- The Apps tab's read: each live app that holds a grant, with the grant in the menu's order.
CREATE OR REPLACE FUNCTION public.list_app_grants()
RETURNS TABLE(client_id uuid, permissions text[])
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.has_role(ARRAY['Administrator']) THEN
    RAISE EXCEPTION 'insufficient privileges to list what the apps may read'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT g.client_id,
         array_agg(p.name ORDER BY array_position(public.app_grantable_reads(), p.name))
    FROM public.app_grants g
    JOIN auth.oauth_clients c ON c.id = g.client_id AND c.deleted_at IS NULL
    JOIN public.permissions p ON p.id = g.permission_id
   WHERE p.name = ANY (public.app_grantable_reads())
   GROUP BY g.client_id
   ORDER BY g.client_id;
END
$$;

ALTER FUNCTION public.list_app_grants() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_app_grants() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_app_grants() TO authenticated;

COMMENT ON FUNCTION public.list_app_grants() IS
  'Administrator only. Every live app that holds a grant: its client_id and the reads it names, in '
  'the order app_grantable_reads() lists them. An app with none has no row (0381).';

-- The consent page's read, in the person's own session: what the app's grant names, and whether
-- their own role holds each, so the page can say what the app will read as them.
CREATE OR REPLACE FUNCTION public.app_reads_for_consent(p_client_id uuid)
RETURNS TABLE(permission text, held boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL OR coalesce(auth.jwt() ->> 'client_id', '') <> ''
     OR NOT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager', 'Operator', 'Auditor']) THEN
    RAISE EXCEPTION 'insufficient privileges to read what an app may read: sign in as a person with a role'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT p.name,
         EXISTS (SELECT 1 FROM public.user_roles ur
                   JOIN public.role_permissions rp ON rp.role_id = ur.role_id
                  WHERE ur.user_id = v_caller AND rp.permission_id = p.id)
    FROM public.app_grants g
    JOIN auth.oauth_clients c ON c.id = g.client_id AND c.deleted_at IS NULL
    JOIN public.permissions p ON p.id = g.permission_id
   WHERE g.client_id = p_client_id
     AND p.name = ANY (public.app_grantable_reads())
   ORDER BY array_position(public.app_grantable_reads(), p.name);
END
$$;

ALTER FUNCTION public.app_reads_for_consent(p_client_id uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.app_reads_for_consent(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.app_reads_for_consent(uuid) TO authenticated;

COMMENT ON FUNCTION public.app_reads_for_consent(p_client_id uuid) IS
  'Any person with a role, in their own session. The reads a live app''s grant names, in the menu''s '
  'order, each with whether the caller''s own role holds it: the app reads only those it does. No '
  'row for an app with no grant, a removed or unknown one, or one of the stack''s own. A token '
  'issued to an app is refused (0381).';

-- -------------------------------------------------------------------------------------------------
-- 5. The Audit Trail's map of kinds
-- -------------------------------------------------------------------------------------------------
-- 0377's, unchanged but for APP_GRANT_CHANGED. audit_domain_for() files oauth_clients in the
-- security lane and audit_event_class() classes that lane as configuration already, so neither
-- changes.
CREATE OR REPLACE FUNCTION public.audit_trail_action_kinds()
RETURNS TABLE (action text, entity_type text, classes text[])
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT m.action, k.kind, m.classes
    FROM (VALUES
      -- The audit trigger, on every table it is attached to.
      ('INSERT', ARRAY['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
                 ARRAY['created']),
      ('INSERT', ARRAY['device_submodels', 'system_settings', 'service_principals', 'broker_accounts'],
                 ARRAY['configuration']),
      ('UPDATE', ARRAY['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
                 ARRAY['operational', 'configuration', 'lifecycle']),
      ('UPDATE', ARRAY['device_submodels', 'system_settings'], ARRAY['configuration']),
      ('DELETE', ARRAY['areas', 'cells', 'devices', 'gateways', 'metric_catalog', 'metric_semantic_ids', 'schemas', 'device_nameplate'],
                 ARRAY['lifecycle']),
      ('DELETE', ARRAY['device_submodels', 'system_settings', 'broker_accounts'], ARRAY['configuration']),
      -- The plant and the model.
      ('SCHEMA_REJECTION', ARRAY['devices'], ARRAY['configuration']),
      ('PROPOSAL_APPLIED', ARRAY['areas', 'cells', 'devices', 'device_nameplate', 'gateways', 'schemas'],
                           ARRAY['operational', 'configuration', 'lifecycle']),
      ('PROPOSAL_EXPIRED', ARRAY['change_proposals'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('EXPORTED', ARRAY['devices'], ARRAY['read']),
      -- Readings exported from History (0279): one row an export, in the one lane for readings.
      ('TELEMETRY_EXPORTED', ARRAY['telemetry'], ARRAY['read']),
      ('FLOW_DEPLOYED', ARRAY['gateways'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('CREDENTIAL_ISSUED', ARRAY['gateways'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('CREDENTIAL_SHOWN', ARRAY['gateways'], ARRAY['read']),
      -- Capture and playback.
      ('CAPTURE_STARTED', ARRAY['capture_jobs'], ARRAY['created']),
      ('CAPTURE_STOPPED', ARRAY['capture_jobs'], ARRAY['operational']),
      ('CAPTURE_RECORDED', ARRAY['captures'], ARRAY['created']),
      ('CAPTURE_UPLOADED', ARRAY['captures'], ARRAY['created']),
      ('CAPTURE_DOWNLOAD_ISSUED', ARRAY['captures'], ARRAY['read']),
      ('CAPTURE_DELETED', ARRAY['captures'], ARRAY['lifecycle']),
      ('PLAYBACK_STARTED', ARRAY['playback_jobs'], ARRAY['created']),
      ('PLAYBACK_STOPPED', ARRAY['playback_jobs'], ARRAY['operational']),
      -- People and access, in the person's lane.
      ('PERSON_ADDED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ROLE_GRANTED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ROLE_REVOKED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ACCESS_REMOVED', ARRAY['user_roles'], ARRAY['configuration']),
      ('ACCESS_RESTORED', ARRAY['user_roles'], ARRAY['configuration']),
      ('PASSWORD_SET', ARRAY['user_roles'], ARRAY['configuration']),
      ('DISPLAY_NAME_CHANGED', ARRAY['user_roles'], ARRAY['configuration']),
      ('EMAIL_CHANGED', ARRAY['user_roles'], ARRAY['configuration']),
      ('SESSIONS_ENDED', ARRAY['user_roles'], ARRAY['configuration']),
      ('MFA_RESET', ARRAY['user_roles'], ARRAY['configuration']),
      -- An Administrator's Remove Picture (0365).
      ('PICTURE_REMOVED', ARRAY['user_roles'], ARRAY['configuration']),
      ('APP_APPROVED', ARRAY['user_roles'], ARRAY['configuration']),
      ('APP_APPROVAL_REVOKED', ARRAY['user_roles'], ARRAY['configuration']),
      -- Apps, in the app's lane.
      ('APP_REGISTERED', ARRAY['oauth_clients'], ARRAY['configuration']),
      ('APP_REMOVED', ARRAY['oauth_clients'], ARRAY['configuration']),
      ('APP_RESTORED', ARRAY['oauth_clients'], ARRAY['configuration']),
      -- What an outside app may read, changed by an Administrator (0381).
      ('APP_GRANT_CHANGED', ARRAY['oauth_clients'], ARRAY['configuration']),
      -- Machine identities and credentials.
      ('PRINCIPAL_REVOKED', ARRAY['service_principals'], ARRAY['configuration']),
      ('PRINCIPAL_REINSTATED', ARRAY['service_principals'], ARRAY['configuration']),
      ('PRINCIPAL_DESCRIBED', ARRAY['service_principals'], ARRAY['configuration']),
      ('TOKEN_MINTED', ARRAY['service_principals'], ARRAY['configuration']),
      ('TOKEN_REVOKED', ARRAY['service_principals'], ARRAY['configuration']),
      -- Backups: the request, then the backup it took.
      ('BACKUP_REQUESTED', ARRAY['backup_jobs'], ARRAY['configuration']),
      ('BACKUP_CANCELLED', ARRAY['backup_jobs'], ARRAY['configuration']),
      ('BACKUP_FAILED', ARRAY['backup_jobs'], ARRAY['configuration']),
      ('BACKUP_TAKEN', ARRAY['backups'], ARRAY['configuration']),
      ('BACKUP_RELEASED', ARRAY['backups'], ARRAY['configuration']),
      ('BACKUP_PRUNED', ARRAY['backups'], ARRAY['configuration']),
      -- The System page.
      ('SERVICE_LOGS_READ', ARRAY['service_logs'], ARRAY['read']),
      -- Alerts, in the alert's lane, or a machine identity's alert in the identity's.
      ('ALERT_ACKNOWLEDGED', ARRAY['platform_alerts', 'service_principals'], ARRAY['operational']),
      ('ALERT_ACKNOWLEDGEMENT_WITHDRAWN', ARRAY['platform_alerts', 'service_principals'], ARRAY['operational']),
      -- A suppression window's acts, in its subject's lane. Named acts on an asset row, so the
      -- snapshots decide the class.
      ('SUPPRESSION_WINDOW_SCHEDULED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('SUPPRESSION_WINDOW_CHANGED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('SUPPRESSION_WINDOW_ENDED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      ('SUPPRESSION_WINDOW_CANCELLED', ARRAY['devices', 'gateways', 'cells'], ARRAY['operational', 'configuration', 'lifecycle']),
      -- An automation's acts, in its own lane (0232 files the lane and the classes). Each is one row
      -- per automation, naming who did it.
      ('AUTOMATION_CREATED', ARRAY['automations'], ARRAY['created']),
      ('AUTOMATION_CHANGED', ARRAY['automations'], ARRAY['configuration']),
      ('AUTOMATION_ENABLED', ARRAY['automations'], ARRAY['operational']),
      ('AUTOMATION_DISABLED', ARRAY['automations'], ARRAY['operational']),
      ('AUTOMATION_DELETED', ARRAY['automations'], ARRAY['lifecycle']),
      -- A blueprint's acts, in its own lane (0377): saved, changed and deleted.
      ('AUTOMATION_BLUEPRINT_CREATED', ARRAY['automation_blueprints'], ARRAY['created']),
      ('AUTOMATION_BLUEPRINT_CHANGED', ARRAY['automation_blueprints'], ARRAY['configuration']),
      ('AUTOMATION_BLUEPRINT_DELETED', ARRAY['automation_blueprints'], ARRAY['lifecycle']),
      -- The webhook's signing key, issued or rotated, in the webhook's lane.
      ('SIGNING_KEY_ISSUED', ARRAY['notification_channels'], ARRAY['configuration']),
      -- A subscription's acts, each in its own lane among the channels (0373): added, changed, removed.
      ('EVENT_SUBSCRIPTION_ADDED', ARRAY['notification_channels'], ARRAY['configuration']),
      ('EVENT_SUBSCRIPTION_CHANGED', ARRAY['notification_channels'], ARRAY['configuration']),
      ('EVENT_SUBSCRIPTION_REMOVED', ARRAY['notification_channels'], ARRAY['configuration']),
      -- A site's imported vocabulary, in its own lane (0306): imported, removed, and shared or not.
      ('SITE_VOCABULARY_IMPORTED', ARRAY['site_vocabularies'], ARRAY['created']),
      ('SITE_VOCABULARY_REMOVED', ARRAY['site_vocabularies'], ARRAY['lifecycle']),
      ('SITE_VOCABULARY_SHARING_CHANGED', ARRAY['site_vocabularies'], ARRAY['configuration']),
      -- A template the site added, in its own lane (0353): added and removed.
      ('SITE_TEMPLATE_ADDED', ARRAY['site_templates'], ARRAY['created']),
      ('SITE_TEMPLATE_REMOVED', ARRAY['site_templates'], ARRAY['lifecycle'])
    ) AS m(action, kinds, classes)
   CROSS JOIN LATERAL unnest(m.kinds) AS k(kind)
$$;

ALTER FUNCTION public.audit_trail_action_kinds() OWNER TO postgres;

-- -------------------------------------------------------------------------------------------------
-- 6. The Cold Storage catalogue
-- -------------------------------------------------------------------------------------------------
-- 0001's body but for the app arm. has_role() is false for an app's token, so the role gate alone
-- would answer an empty catalogue to every app. An app reads it where its grant and its person both
-- read telemetry and the person's role reads the Cold Storage page. The arm asks app_token_reads()
-- and not has_authority(), which a machine passes: a machine's token is unchanged.
CREATE OR REPLACE FUNCTION public.cold_storage_rows() RETURNS TABLE(chunk_name text, range_start timestamp with time zone, range_end timestamp with time zone, row_count bigint, object_key text, object_bytes bigint, state text, on_cold_storage boolean, claimed_at timestamp with time zone, dropped_at timestamp with time zone, last_error text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
    -- Gated on Administrator, Shopfloor_Manager and Auditor, or an app reading telemetry as one of
    -- them, checked here because a hidden tab is not a gate and this function is SECURITY DEFINER.
    SELECT m.chunk_name,
           m.range_start,
           m.range_end,
           m.row_count,
           m.object_key,
           m.object_bytes,
           CASE
               WHEN m.dropped_at  IS NOT NULL THEN 'archived'
               WHEN m.verified_at IS NOT NULL THEN 'verified'
               WHEN m.exported_at IS NOT NULL THEN 'exported'
               WHEN m.last_error  IS NOT NULL THEN 'failed'
               ELSE 'claimed'
           END AS state,
           m.dropped_at IS NOT NULL AS on_cold_storage,
           m.claimed_at,
           m.dropped_at,
           m.last_error
      FROM timescale.telemetry_archive_manifest m
     WHERE public.has_role(ARRAY['Administrator', 'Shopfloor_Manager', 'Auditor'])
        OR (coalesce(auth.jwt() ->> 'client_id', '') <> ''
            AND 'telemetry:read' = ANY (public.app_token_reads(auth.jwt() ->> 'client_id', auth.uid()))
            AND EXISTS (SELECT 1
                          FROM public.user_roles ur
                          JOIN public.roles r ON r.id = ur.role_id
                         WHERE ur.user_id = auth.uid()
                           AND r.name = ANY (ARRAY['Administrator', 'Shopfloor_Manager', 'Auditor'])))
     ORDER BY m.range_start DESC;
$$;

ALTER FUNCTION public.cold_storage_rows() OWNER TO postgres;

COMMENT ON FUNCTION public.cold_storage_rows() IS 'The cold telemetry catalogue, read over the FDW from the historian''s manifest. `state` is derived here so no consumer re-implements the claimed->exported->verified->dropped ordering that timescaledb/cold_archive.sql enforces with CHECK constraints. An Administrator, a Shopfloor Manager or an Auditor reads it, and an outside app''s token reads it where the app''s grant and its person both read telemetry and the person holds one of those roles (0381).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn    text;
  v_role  text;
  v_src   text;
  v_msg   text;
  v_route record;
BEGIN
  -- The grant is read and written through the functions alone.
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_role, 'public.app_grants', 'SELECT')
       OR has_table_privilege(v_role, 'public.app_grants', 'INSERT')
       OR has_table_privilege(v_role, 'public.app_grants', 'UPDATE')
       OR has_table_privilege(v_role, 'public.app_grants', 'DELETE') THEN
      RAISE EXCEPTION '0381: % reaches app_grants directly', v_role;
    END IF;
  END LOOP;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.app_grants'::regclass) THEN
    RAISE EXCEPTION '0381: app_grants has no row-level security';
  END IF;

  -- The menu is reads, each a permission on record, and each opens a route.
  IF EXISTS (SELECT 1 FROM unnest(public.app_grantable_reads()) r(name)
              WHERE NOT EXISTS (SELECT 1 FROM public.permissions p WHERE p.name = r.name)
                 OR r.name !~ ':read$'
                 OR NOT EXISTS (SELECT 1 FROM public.app_read_routes() t WHERE t.permission = r.name)) THEN
    RAISE EXCEPTION '0381: app_grantable_reads() names a permission that is not on record, not a read, or opens no route';
  END IF;
  FOR v_route IN SELECT * FROM public.app_read_routes() LOOP
    IF NOT v_route.permission = ANY (public.app_grantable_reads()) OR v_route.route !~ '^/(rpc/)?[a-z0-9_]+$' THEN
      RAISE EXCEPTION '0381: app_read_routes() gives % the route %', v_route.permission, v_route.route;
    END IF;
    IF v_route.route LIKE '/rpc/%' THEN
      IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
                      AND p.proname = substr(v_route.route, 6) AND p.provolatile IN ('s', 'i')) THEN
        RAISE EXCEPTION '0381: % is no STABLE function, so a GET of it is not a read', v_route.route;
      END IF;
    ELSIF to_regclass('public.' || substr(v_route.route, 2)) IS NULL THEN
      RAISE EXCEPTION '0381: % names no relation', v_route.route;
    END IF;
  END LOOP;

  -- Who may call what.
  FOREACH v_fn IN ARRAY ARRAY['public.app_grantable_reads()', 'public.app_read_routes()',
                              'public.app_token_reads(text, uuid)'] LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0381: % may execute %', v_role, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.set_app_grant(uuid, text[])', 'public.list_app_grants()',
                              'public.app_reads_for_consent(uuid)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn::regprocedure
                    AND prosecdef AND proconfig = ARRAY['search_path=public']) THEN
      RAISE EXCEPTION '0381: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('service_role', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0381: % is not the dashboard''s alone', v_fn;
    END IF;
  END LOOP;
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.set_app_grant(uuid, text[])'::regprocedure;
  IF position('public.has_role(ARRAY[''Administrator''])' IN v_src) = 0
     OR position('PERFORM public.require_mfa();' IN v_src) = 0 THEN
    RAISE EXCEPTION '0381: set_app_grant() does not ask for an Administrator and the second factor';
  END IF;

  -- The two redeclared checks keep their form, and read the grant.
  FOREACH v_fn IN ARRAY ARRAY['public.auth_pre_request()', 'public.has_authority(text[])'] LOOP
    SELECT prosrc INTO v_src FROM pg_proc
     WHERE oid = v_fn::regprocedure AND provolatile = 's' AND prosecdef
       AND proconfig = ARRAY['search_path=public'];
    IF v_src IS NULL OR position('public.app_token_reads(' IN v_src) = 0 THEN
      RAISE EXCEPTION '0381: % is not STABLE SECURITY DEFINER and pinned, or does not read the grant', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['authenticated', 'service_role'] LOOP
      IF NOT has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0381: % may not execute %; every request it guards would fail', v_role, v_fn;
      END IF;
    END LOOP;
  END LOOP;
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.auth_pre_request()'::regprocedure;
  IF position('public.access_removals' IN v_src) = 0 OR position('auth.sessions' IN v_src) = 0
     OR position('public.revoked_service_tokens' IN v_src) = 0 OR position('request.method' IN v_src) = 0 THEN
    RAISE EXCEPTION '0381: auth_pre_request() lost an arm of 0205''s, or does not read the method';
  END IF;
  IF NOT has_function_privilege('anon', 'public.auth_pre_request()', 'EXECUTE') THEN
    RAISE EXCEPTION '0381: anon may not execute auth_pre_request(); PostgREST would refuse every request';
  END IF;

  -- The Cold Storage catalogue keeps 0001's role arm, and opens to an app only through the grant.
  SELECT prosrc INTO v_src FROM pg_proc
   WHERE oid = 'public.cold_storage_rows()'::regprocedure AND provolatile = 's' AND prosecdef;
  IF v_src IS NULL
     OR position('public.has_role(ARRAY[''Administrator'', ''Shopfloor_Manager'', ''Auditor''])' IN v_src) = 0
     OR position('''telemetry:read'' = ANY (public.app_token_reads(' IN v_src) = 0
     OR position('public.has_authority(' IN v_src) > 0 THEN
    RAISE EXCEPTION '0381: cold_storage_rows() is not STABLE SECURITY DEFINER, lost 0001''s role arm, or opens to anything but an app''s reach';
  END IF;
  IF has_function_privilege('anon', 'public.cold_storage_rows()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.cold_storage_rows()', 'EXECUTE') THEN
    RAISE EXCEPTION '0381: cold_storage_rows() is not for the signed-in roles alone';
  END IF;

  -- An app with no grant is refused as 0235 refused it, and a token with no client_id is served.
  BEGIN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', gen_random_uuid(), 'role', 'authenticated',
                        'client_id', gen_random_uuid())::text, true);
    PERFORM set_config('request.method', 'GET', true);
    PERFORM set_config('request.path', '/areas', true);
    PERFORM public.auth_pre_request();
    RAISE EXCEPTION '0381: auth_pre_request() served a token issued to an app that holds no grant';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg <> 'this token was issued to an app, and reaches only that app''s own routes' THEN
      RAISE EXCEPTION '0381: an app with no grant was refused as "%"', v_msg;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'client_id', '')::text, true);
  PERFORM public.auth_pre_request();
  IF public.has_authority(ARRAY['telemetry:read']) THEN
    RAISE EXCEPTION '0381: has_authority() gave a permission to a person with no role';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.method', '', true);
  PERFORM set_config('request.path', '', true);

  -- A request with no person behind it changes and reads nothing.
  BEGIN
    PERFORM public.set_app_grant(gen_random_uuid(), ARRAY['telemetry:read']);
    RAISE EXCEPTION '0381: set_app_grant() answered a caller with no identity';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.list_app_grants();
    RAISE EXCEPTION '0381: list_app_grants() answered a caller with no identity';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.app_reads_for_consent(gen_random_uuid());
    RAISE EXCEPTION '0381: app_reads_for_consent() answered a caller with no identity';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- The new act, in the app's lane, and the rows of the file before carried over.
  IF public.audit_domain_for('oauth_clients', 'APP_GRANT_CHANGED') <> 'security'
     OR public.audit_event_class('APP_GRANT_CHANGED', 'oauth_clients', 'security', '{"grant": []}', '{"grant": ["telemetry:read"]}') <> 'configuration' THEN
    RAISE EXCEPTION '0381: APP_GRANT_CHANGED is not filed in the security lane as configuration';
  END IF;
  IF (SELECT count(*) FROM public.audit_trail_action_kinds() m
       WHERE m.action = 'APP_GRANT_CHANGED' AND m.entity_type = 'oauth_clients') <> 1 THEN
    RAISE EXCEPTION '0381: audit_trail_action_kinds() does not list APP_GRANT_CHANGED on oauth_clients once';
  END IF;
  FOR v_msg IN SELECT unnest(ARRAY['PICTURE_REMOVED', 'APP_RESTORED', 'SITE_TEMPLATE_REMOVED', 'SIGNING_KEY_ISSUED',
                                   'AUTOMATION_DELETED', 'TELEMETRY_EXPORTED', 'PROPOSAL_EXPIRED']) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.audit_trail_action_kinds() m WHERE m.action = v_msg) THEN
      RAISE EXCEPTION '0381: audit_trail_action_kinds() lost %', v_msg;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
