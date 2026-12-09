-- 0377: The Audit Trail files a blueprint's acts.
--
-- 0376 writes three acts on a blueprint: AUTOMATION_BLUEPRINT_CREATED, _CHANGED and _DELETED, on
-- entity_type automation_blueprints. Unclassified, the lane would be security, fail-closed, and an
-- Auditor would not see a rule change that an automation's own change beside it shows. This file files
-- them as an automation's are: in the asset lane, classed created, configuration and lifecycle, and
-- listed in the map of kinds the Audit Trail's filters read.
--
-- Reasoning: supabase/README.md, "The Audit Trail files a blueprint's acts (0377)". Idempotent.
--
-- Redefines public.audit_domain_for: 0353 files site_templates in the asset lane. 0377 files
--   automation_blueprints there too, and carries 0353's other arms unchanged
-- Redefines public.audit_event_class: 0353 classes a template's two acts. 0377 classes a blueprint's
--   three (created, configuration, lifecycle) after an automation's, and carries 0353's rules unchanged
-- Redefines public.audit_trail_action_kinds: 0373 lists a subscription's three acts. 0377 lists a
--   blueprint's three after an automation's, and carries 0373's rows unchanged

-- -------------------------------------------------------------------------------------------------
-- 1. The lane, the class and the map of kinds
-- -------------------------------------------------------------------------------------------------
-- Each function is redeclared whole, unchanged but for a blueprint's three acts: the files before replay
-- first on every boot, and the last declaration stands.
CREATE OR REPLACE FUNCTION public.audit_domain_for(p_entity_type text, p_action text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    -- Identity and authority. Every act on these is Administrator-only to perform AND the table
    -- itself is Administrator-only to read, which is what makes the lane agree with its contents.
    WHEN p_entity_type IN ('service_principals', 'user_roles', 'system_settings')
      THEN 'security'

    -- The asset trail: the shopfloor's own history. CREDENTIAL_ISSUED lands here on `gateways`
    -- deliberately: a Manager may mint a host-run gateway's broker credential. `schemas` and
    -- `metric_catalog` are Administrator-only writes to tables every authenticated user reads.
    -- The capture and playback acts are a Manager's, on tables the same three roles read. An
    -- alert's acknowledgement is an Operator's, a Manager's or an Administrator's. An automation is
    -- written by a Manager or an Administrator, and read by every role. An export of readings is a
    -- Manager's or an Administrator's, and an Auditor reads it with them. A metric's further semantic ids are
    -- written by the catalogue's writers, so they are filed beside it. An imported vocabulary is imported,
    -- removed and shared by an Administrator, and read by every role, as the catalogue is, and so is a
    -- template the site added. A blueprint is written by a Manager or an Administrator, and read by
    -- every role, as an automation is.
    WHEN p_entity_type IN ('areas', 'cells', 'devices', 'gateways', 'links',
                           'schemas', 'device_nameplate', 'device_submodels', 'change_proposals',
                           'cell_links', 'gateway_links', 'device_links',
                           'metric_catalog', 'metric_semantic_ids', 'captures', 'capture_jobs', 'playback_jobs',
                           'platform_alerts', 'automations', 'automation_blueprints', 'telemetry', 'site_vocabularies',
                           'site_templates')
      THEN 'asset'

    -- Fail-closed: a new entity_type nobody classified is restricted rather than exposed.
    ELSE 'security'
  END
$$;

ALTER FUNCTION public.audit_domain_for(p_entity_type text, p_action text) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.audit_event_class(p_action text, p_entity_type text, p_audit_domain text,
                                                    p_old_data jsonb, p_new_data jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE
    WHEN p_action IN ('SERVICE_LOGS_READ', 'CREDENTIAL_SHOWN', 'CAPTURE_DOWNLOAD_ISSUED', 'EXPORTED',
                      'TELEMETRY_EXPORTED')
      THEN 'read'
    -- An alert acknowledged or its acknowledgement withdrawn, in either lane.
    WHEN p_action IN ('ALERT_ACKNOWLEDGED', 'ALERT_ACKNOWLEDGEMENT_WITHDRAWN')
      THEN 'operational'
    -- An automation: written, changed, switched on or off, or deleted, whatever its snapshots say.
    WHEN p_action = 'AUTOMATION_CREATED'
      THEN 'created'
    WHEN p_action = 'AUTOMATION_CHANGED'
      THEN 'configuration'
    WHEN p_action IN ('AUTOMATION_ENABLED', 'AUTOMATION_DISABLED')
      THEN 'operational'
    WHEN p_action = 'AUTOMATION_DELETED'
      THEN 'lifecycle'
    -- A blueprint: saved, changed or deleted, whatever its snapshots say.
    WHEN p_action = 'AUTOMATION_BLUEPRINT_CREATED'
      THEN 'created'
    WHEN p_action = 'AUTOMATION_BLUEPRINT_CHANGED'
      THEN 'configuration'
    WHEN p_action = 'AUTOMATION_BLUEPRINT_DELETED'
      THEN 'lifecycle'
    -- A site's imported vocabulary: imported, shared or not, or removed, whatever its snapshots say.
    WHEN p_action = 'SITE_VOCABULARY_IMPORTED'
      THEN 'created'
    WHEN p_action = 'SITE_VOCABULARY_SHARING_CHANGED'
      THEN 'configuration'
    WHEN p_action = 'SITE_VOCABULARY_REMOVED'
      THEN 'lifecycle'
    -- A template the site added, or removed.
    WHEN p_action = 'SITE_TEMPLATE_ADDED'
      THEN 'created'
    WHEN p_action = 'SITE_TEMPLATE_REMOVED'
      THEN 'lifecycle'
    WHEN p_audit_domain = 'security'
      THEN 'configuration'
    WHEN p_action IN ('SCHEMA_REJECTION', 'TOKEN_MINTED', 'TOKEN_REVOKED', 'ROLE_GRANTED', 'ROLE_REVOKED')
      THEN 'configuration'
    -- The capture lane: a start makes the row its lane is about, a deletion ends it.
    WHEN p_action IN ('CAPTURE_STARTED', 'CAPTURE_RECORDED', 'CAPTURE_UPLOADED', 'PLAYBACK_STARTED')
      THEN 'created'
    WHEN p_action = 'CAPTURE_DELETED'
      THEN 'lifecycle'
    WHEN p_action IN ('CAPTURE_STOPPED', 'PLAYBACK_STOPPED')
      THEN 'operational'
    -- A schema attached to or detached from a device, whatever its verb.
    WHEN p_entity_type = 'device_submodels'
      THEN 'configuration'
    WHEN p_action = 'DELETE'
      THEN 'lifecycle'
    WHEN p_action = 'INSERT'
      THEN 'created'
    -- Archived, quarantined, or a metric deprecated: the flag is true now and was not before.
    WHEN (p_new_data -> 'is_archived') = 'true' AND (p_old_data -> 'is_archived') IS DISTINCT FROM 'true'
      OR (p_new_data -> 'is_quarantined') = 'true' AND (p_old_data -> 'is_quarantined') IS DISTINCT FROM 'true'
      OR (p_new_data -> 'deprecated') = 'true' AND (p_old_data -> 'deprecated') IS DISTINCT FROM 'true'
      THEN 'lifecycle'
    -- A configuration field changed. A missing field and a JSON null are the same value.
    WHEN CASE
           WHEN jsonb_typeof(p_old_data) IN ('object', 'array') AND jsonb_typeof(p_new_data) IN ('object', 'array') THEN
                nullif(p_old_data -> 'schema_id', 'null') IS DISTINCT FROM nullif(p_new_data -> 'schema_id', 'null')
             OR nullif(p_old_data -> 'asset_config', 'null') IS DISTINCT FROM nullif(p_new_data -> 'asset_config', 'null')
             OR nullif(p_old_data -> 'connection_method', 'null') IS DISTINCT FROM nullif(p_new_data -> 'connection_method', 'null')
             OR nullif(p_old_data -> 'grafana_url', 'null') IS DISTINCT FROM nullif(p_new_data -> 'grafana_url', 'null')
             OR nullif(p_old_data -> 'access_url', 'null') IS DISTINCT FROM nullif(p_new_data -> 'access_url', 'null')
           WHEN jsonb_typeof(p_new_data) IN ('object', 'array') THEN
                coalesce((p_new_data -> 'schema_id') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'asset_config') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'connection_method') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'grafana_url') NOT IN ('null', '""'), false)
             OR coalesce((p_new_data -> 'access_url') NOT IN ('null', '""'), false)
           WHEN jsonb_typeof(p_old_data) IN ('object', 'array') THEN
                coalesce((p_old_data -> 'schema_id') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'asset_config') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'connection_method') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'grafana_url') NOT IN ('null', '""'), false)
             OR coalesce((p_old_data -> 'access_url') NOT IN ('null', '""'), false)
           ELSE false
         END
      THEN 'configuration'
    ELSE 'operational'
  END
$$;

ALTER FUNCTION public.audit_event_class(text, text, text, jsonb, jsonb) OWNER TO postgres;

COMMENT ON FUNCTION public.audit_event_class(text, text, text, jsonb, jsonb) IS
  'Which class an audit_trail row is in: created, operational, configuration, lifecycle or read (0228). '
  'Read is a row that records access and changes nothing, decided before the security lane''s rule, and '
  'an alert''s acknowledgement and its withdrawal are operational in either lane (0232), and an imported vocabulary''s three acts are created, configuration and lifecycle (0306), '
  'and a template the site added or removed is created or lifecycle (0353), and a blueprint saved, changed or deleted is created, configuration or lifecycle (0377). '
  'Unpinned on purpose: a SET clause stops the planner inlining it, and the class indexes on audit_trail '
  'are built on it. It reads no table and calls only built-in operators. A change to its rules rebuilds '
  'those indexes in the same file.';

-- The new rules class three actions no row was written for before this release, so no class index holds
-- an entry the rules now answer differently, and a site with none rebuilds nothing. The rebuild is the
-- one 0353 makes, each index a statement of its own, for a row of the new actions written on a boot
-- before.
SELECT EXISTS (SELECT 1 FROM public.audit_trail
                WHERE action IN ('AUTOMATION_BLUEPRINT_CREATED', 'AUTOMATION_BLUEPRINT_CHANGED',
                                 'AUTOMATION_BLUEPRINT_DELETED'))
       AS aber_0377_rebuild_class_indexes
\gset
\if :aber_0377_rebuild_class_indexes
REINDEX INDEX public.idx_audit_trail_class_created;
REINDEX INDEX public.idx_audit_trail_class_operational;
REINDEX INDEX public.idx_audit_trail_class_configuration;
REINDEX INDEX public.idx_audit_trail_class_lifecycle;
REINDEX INDEX public.idx_audit_trail_class_read;
\endif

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
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- What the pure classifiers answer. Nothing is planted and nothing gated is called.
DO $check$
BEGIN
  IF public.audit_domain_for('automation_blueprints', 'AUTOMATION_BLUEPRINT_CREATED') <> 'asset' THEN
    RAISE EXCEPTION '0377: audit_domain_for() files automation_blueprints in the % lane; it must be asset',
      public.audit_domain_for('automation_blueprints', 'AUTOMATION_BLUEPRINT_CREATED');
  END IF;
  IF public.audit_event_class('AUTOMATION_BLUEPRINT_CREATED', 'automation_blueprints', 'asset', NULL, '{"key": "x"}') <> 'created'
     OR public.audit_event_class('AUTOMATION_BLUEPRINT_CHANGED', 'automation_blueprints', 'asset', '{"key": "x"}', '{"key": "x"}') <> 'configuration'
     OR public.audit_event_class('AUTOMATION_BLUEPRINT_DELETED', 'automation_blueprints', 'asset', '{"key": "x"}', NULL) <> 'lifecycle' THEN
    RAISE EXCEPTION '0377: audit_event_class() does not class a blueprint''s acts as created, configuration and lifecycle';
  END IF;
  IF (SELECT count(*) FROM public.audit_trail_action_kinds() k
       WHERE k.entity_type = 'automation_blueprints' AND k.action LIKE 'AUTOMATION_BLUEPRINT_%') <> 3 THEN
    RAISE EXCEPTION '0377: audit_trail_action_kinds() does not list a blueprint''s three acts';
  END IF;
  -- The kinds of the files before still read as they did.
  IF public.audit_domain_for('site_templates', 'SITE_TEMPLATE_ADDED') <> 'asset'
     OR public.audit_domain_for('automations', 'AUTOMATION_CREATED') <> 'asset'
     OR public.audit_domain_for('user_roles', 'ROLE_GRANTED') <> 'security'
     OR public.audit_domain_for('something_new', 'INSERT') <> 'security'
     OR public.audit_event_class('AUTOMATION_CHANGED', 'automations', 'asset', '{}', '{}') <> 'configuration'
     OR public.audit_event_class('SITE_TEMPLATE_REMOVED', 'site_templates', 'asset', '{"name": "x"}', NULL) <> 'lifecycle'
     OR NOT EXISTS (SELECT 1 FROM public.audit_trail_action_kinds() k WHERE k.action = 'PICTURE_REMOVED') THEN
    RAISE EXCEPTION '0377: a classifier answers a kind of an earlier file otherwise';
  END IF;
END
$check$;
