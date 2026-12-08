-- 0365: Everyone who signs in sees a person's picture, and an Administrator can remove one.
--
-- 0213 gave each person a picture that only they saw. From this file every signed-in person with a
-- role reads every picture, so the dashboard can draw it beside the person's name on People,
-- Approvals and the Audit Trail. Writes stay the owner's. supabase/storage-policies.sql opens the
-- avatars bucket's read; scripts/storage-init.mjs lowers its limit to 128 KiB. This file is the
-- database half:
--
--   * remove_person_picture(p_user_id, p_check_only) is an Administrator's Remove Picture, from a
--     person's drawer on People. The manage-people edge function calls it in the caller's session
--     with p_check_only true BEFORE it deletes the object as service_role, so the rules are decided
--     first, and with false AFTER, to clear avatar_path and write one PICTURE_REMOVED row in the
--     person's lane. The same shape as record_person_mfa_reset() (0216). The person may upload
--     another.
--   * audit_trail_action_kinds() lists PICTURE_REMOVED in the person's lane. audit_domain_for() files
--     user_roles in the security lane and audit_event_class() classes that lane as configuration
--     already, so neither changes.
--   * The comments that said nobody else sees a picture say what is true now.
--
-- Reasoning: supabase/README.md, "Everyone who signs in sees a person's picture (0365)". Idempotent.
--
-- Redefines public.audit_trail_action_kinds: 0365 lists PICTURE_REMOVED in the person's lane after
--   MFA_RESET, and carries 0353's rows unchanged

-- -------------------------------------------------------------------------------------------------
-- 1. An Administrator removes a person's picture
-- -------------------------------------------------------------------------------------------------
-- Administrator only, behind the second factor (check_person_act()); never your own, which Profile
-- removes; never a machine identity, which has none; an unknown person is a 404. Writes nothing
-- unless p_check_only is false. The object is deleted between the two calls, so a value left naming
-- a missing object reads as no picture, and selecting Remove Picture again finishes.
CREATE OR REPLACE FUNCTION public.remove_person_picture(p_user_id uuid, p_check_only boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_email text;
BEGIN
  PERFORM public.check_person_act(p_user_id, 'remove a person''s picture');

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'you cannot remove your own picture here. Remove it on your Profile page''s Account tab.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- NULL checks only: the column is cleared and the row written only when the caller says the
  -- object went.
  IF p_check_only IS NOT FALSE THEN
    RETURN;
  END IF;

  DELETE FROM public.person_profiles WHERE user_id = p_user_id AND display_name IS NULL;
  UPDATE public.person_profiles SET avatar_path = NULL
   WHERE user_id = p_user_id AND avatar_path IS NOT NULL;

  SELECT u.email::text INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  INSERT INTO public.audit_trail (
      entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
      causation_id, recorded_at
  ) VALUES (
      'user_roles', p_user_id, 'PICTURE_REMOVED', NULL,
      jsonb_build_object('email', v_email),
      auth.uid(), public.audit_actor_source(), txid_current(), now()
  );
END
$$;

ALTER FUNCTION public.remove_person_picture(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.remove_person_picture(uuid, boolean) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.remove_person_picture(uuid, boolean) TO authenticated;

COMMENT ON FUNCTION public.remove_person_picture(uuid, boolean) IS
  'Administrator only, called by the manage-people edge function around its deletion of a person''s '
  'picture from the avatars bucket (Remove Picture): with p_check_only true before it, which checks '
  'and writes nothing, and with false after it, which clears person_profiles.avatar_path (deleting a '
  'row that holds no name) and writes one PICTURE_REMOVED row in the person''s lane with their email. '
  'Refuses the caller''s own picture (42501), which Profile removes, and a machine identity (22023); '
  'an unknown person is a 404. The person may upload another (0365).';

-- -------------------------------------------------------------------------------------------------
-- 2. The Audit Trail's map of kinds
-- -------------------------------------------------------------------------------------------------
-- 0353's, unchanged but for PICTURE_REMOVED: the files before replay first on every boot, and the
-- last declaration stands.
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
      -- The webhook's signing key, issued or rotated, in the webhook's lane.
      ('SIGNING_KEY_ISSUED', ARRAY['notification_channels'], ARRAY['configuration']),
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
-- 3. What is true of a picture now
-- -------------------------------------------------------------------------------------------------
COMMENT ON TABLE public.person_profiles IS
  'One row per person who has a display name, a picture or both; no row is neither. The name is '
  'written only by set_display_name(), which writes a DISPLAY_NAME_CHANGED audit row through '
  'log_display_name_change(); the picture by set_own_picture(), and cleared by an Administrator''s '
  'remove_person_picture() or, on Remove Access, forget_person_picture(). A person reads their own '
  'row; everyone else reads names through list_people(), list_user_accounts() and '
  'display_names_for(). Deleting the account deletes the row (0203, 0213, 0365).';
COMMENT ON COLUMN public.person_profiles.avatar_path IS
  'The person''s picture in the private avatars bucket: <user id>/avatar, or NULL for none. Set '
  'only by set_own_picture(), by the person, after the dashboard uploads the object; cleared by '
  'set_own_picture(), by an Administrator''s remove_person_picture() or, on Remove Access, '
  'forget_person_picture(). Every signed-in person with a role reads the object; only its owner '
  'writes it. A value naming a missing object shows the fallback (0213, 0365).';
COMMENT ON FUNCTION public.set_own_picture(p_present boolean) IS
  'Records that the caller has a picture (true), at <their id>/avatar in the avatars bucket, or '
  'that they have none (false or NULL). Returns the path now held, or NULL. Acts on the caller '
  'alone and takes no id, so nobody sets another person''s; an Administrator removes one with '
  'remove_person_picture(). The caller must hold a role, so a machine identity and a person whose '
  'access is removed are 42501. Upload the object first. Writes no audit row: a person changing '
  'their own picture is not an act on anybody else (0213, 0365).';
COMMENT ON FUNCTION public.is_own_avatar_object(p_name text) IS
  'True when an avatars object name is the caller''s own <id>/avatar and the caller holds a role. '
  'The avatars write policies in storage-policies.sql are this test and nothing else, so only the '
  'owner writes or deletes their picture; the read policy admits every role (0213, 0365).';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure, and what the pure classifiers answer. Nothing is planted and nothing gated is called.
DO $check$
DECLARE
  f      constant text := 'public.remove_person_picture(uuid, boolean)';
  v_src  text;
  v_role text;
  v_def  text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p
   WHERE p.oid = f::regprocedure AND p.prosecdef AND p.proconfig = ARRAY['search_path=public'];
  IF v_src IS NULL THEN
    RAISE EXCEPTION '0365: % is not SECURITY DEFINER with its search_path pinned', f;
  END IF;
  -- The Administrator and the second factor are check_person_act()'s; the act is the caller's own.
  IF position('PERFORM public.check_person_act(p_user_id' IN v_src) = 0
     OR position('p_user_id = auth.uid()' IN v_src) = 0
     OR position('''PICTURE_REMOVED''' IN v_src) = 0 THEN
    RAISE EXCEPTION '0365: % does not ask check_person_act(), refuse the caller''s own picture and write PICTURE_REMOVED', f;
  END IF;
  -- It clears the column; the object is the edge function's to delete, through storage-api.
  IF v_src ~ 'storage\.objects' THEN
    RAISE EXCEPTION '0365: % touches storage.objects, whose rows storage-api owns', f;
  END IF;

  FOREACH v_role IN ARRAY ARRAY['anon', 'service_role'] LOOP
    IF has_function_privilege(v_role, f, 'EXECUTE') THEN
      RAISE EXCEPTION '0365: % may execute %', v_role, f;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
    RAISE EXCEPTION '0365: authenticated may not execute %; manage-people calls it as the caller', f;
  END IF;

  -- One signature: an overload would make PostgREST's call by argument names ambiguous.
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'remove_person_picture') <> 1 THEN
    RAISE EXCEPTION '0365: remove_person_picture() has more than one signature';
  END IF;

  -- The new act, in the person's lane and its class, and its map row once.
  IF public.audit_domain_for('user_roles', 'PICTURE_REMOVED') <> 'security'
     OR public.audit_event_class('PICTURE_REMOVED', 'user_roles', 'security', NULL, '{"email": "x"}') <> 'configuration' THEN
    RAISE EXCEPTION '0365: PICTURE_REMOVED is not filed in the security lane as configuration';
  END IF;
  IF (SELECT count(*) FROM public.audit_trail_action_kinds() m
       WHERE m.action = 'PICTURE_REMOVED' AND m.entity_type = 'user_roles'
         AND m.classes = ARRAY['configuration']) <> 1 THEN
    RAISE EXCEPTION '0365: audit_trail_action_kinds() does not list PICTURE_REMOVED on user_roles once';
  END IF;
  -- The rows of the files before are carried over.
  FOR v_def IN SELECT unnest(ARRAY['SITE_TEMPLATE_REMOVED', 'SITE_VOCABULARY_SHARING_CHANGED', 'SIGNING_KEY_ISSUED',
                                   'AUTOMATION_DELETED', 'TELEMETRY_EXPORTED', 'SUPPRESSION_WINDOW_CANCELLED',
                                   'ALERT_ACKNOWLEDGEMENT_WITHDRAWN', 'CAPTURE_DELETED', 'SERVICE_LOGS_READ',
                                   'BACKUP_PRUNED', 'PROPOSAL_EXPIRED', 'MFA_RESET', 'APP_APPROVAL_REVOKED']) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.audit_trail_action_kinds() m WHERE m.action = v_def) THEN
      RAISE EXCEPTION '0365: audit_trail_action_kinds() lost %', v_def;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
