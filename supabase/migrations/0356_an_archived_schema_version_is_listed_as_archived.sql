-- 0356: An archived schema version is listed as archived.
--
-- entity_directory (0321) gave every schema version the state active and its status as its variant, so
-- the Entities page listed a version a newer one replaced under Active, badged "Archived version". A
-- person reads Active as in service and Archived as archived. Now a version whose status is archived
-- has the state archived, and the page lists it on its Archived tab.
--
--   * Only the schemas arm changes: its state follows its status. Its variant is still its status, and
--     every other arm, column and order is 0321's. A draft and an active version are active.
--   * The archive lifecycle's acts are an area's, a cell's, a gateway's and a device's alone. A version
--     was archived by the publish of the next one, so nothing restores, deletes or purges it: it has no
--     row in retired_entities and no timer. The comment says so.
--   * find_entities() reads the view, so a search finds such a version on the Archived tab, and a
--     whole id opens it there. Its rank among a kind's rows puts it after what is in service, as for
--     every archived row.
--
-- 0321 states the view inline and replays first on every boot, so its column list cannot change here:
-- it is the same twelve columns, in the same order.
--
-- Reasoning: supabase/README.md, "An archived schema version is listed as archived (0356)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The view
-- -------------------------------------------------------------------------------------------------
-- `state` is the archive lifecycle's for an area, a cell, a gateway and a device, and a schema version's
-- status where a newer version replaced it. A deprecated metric and a disabled automation are active,
-- and `variant` says which. `second_ids` are ids alone, the row's own: a capture's subject is in
-- gateway_id or device_id, so a device's id finds the device and not its captures.
CREATE OR REPLACE VIEW public.entity_directory WITH (security_invoker='true') AS
 SELECT 'areas'::text AS kind,
    (a.id)::text AS id,
    a.name,
    a.description,
        CASE
            WHEN a.is_archived THEN 'archived'::text
            ELSE 'active'::text
        END AS state,
    NULL::text AS variant,
    '{}'::text[] AS second_ids,
    NULL::uuid AS area_id,
    NULL::uuid AS cell_id,
    NULL::uuid AS gateway_id,
    NULL::uuid AS device_id,
    (a.id)::text AS page_id
   FROM public.areas a
UNION ALL
 SELECT 'cells'::text,
    (c.id)::text,
    c.name,
    c.description,
        CASE
            WHEN COALESCE(c.is_archived, false) THEN 'archived'::text
            ELSE 'active'::text
        END,
    NULL::text,
    '{}'::text[],
    c.area_id,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    (c.id)::text
   FROM public.cells c
UNION ALL
 SELECT 'gateways'::text,
    (g.id)::text,
    g.name,
    g.description,
        CASE
            WHEN COALESCE(g.is_archived, false) THEN 'archived'::text
            ELSE 'active'::text
        END,
        CASE
            WHEN g.is_shadow THEN 'playback'::text
            ELSE NULL::text
        END,
    array_remove(ARRAY[g.sparkplug_id], NULL::text),
    COALESCE(g.area_id, c.area_id),
    g.cell_id,
    NULL::uuid,
    NULL::uuid,
    (g.id)::text
   FROM public.gateways g
     LEFT JOIN public.cells c ON c.id = g.cell_id
UNION ALL
 SELECT 'devices'::text,
    (d.id)::text,
    d.name,
    d.description,
        CASE
            WHEN COALESCE(d.is_archived, false) THEN 'archived'::text
            ELSE 'active'::text
        END,
        CASE
            WHEN d.shadow_of IS NOT NULL THEN 'replay_lane'::text
            WHEN COALESCE(d.is_quarantined, false) THEN 'quarantined'::text
            ELSE NULL::text
        END,
    array_remove(ARRAY[d.sparkplug_id, NULLIF(d.reported_identity, d.sparkplug_id)], NULL::text),
    dl.effective_area_id,
    dl.effective_cell_id,
    d.gateway_id,
    NULL::uuid,
    (d.id)::text
   FROM public.devices d
     LEFT JOIN public.device_locations dl ON dl.device_id = d.id
  WHERE d.shadow_of IS NULL OR COALESCE(d.is_archived, false)
UNION ALL
 SELECT 'schemas'::text,
    (s.id)::text,
    s.schema_name,
    s.description,
        CASE
            WHEN ((s.status)::text = 'archived'::text) THEN 'archived'::text
            ELSE 'active'::text
        END,
    (s.status)::text,
    array_remove(ARRAY[s.semantic_id], NULL::text),
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    (s.id)::text
   FROM public.schemas s
UNION ALL
 SELECT 'metric_catalog'::text,
    (m.id)::text,
    m.name,
    m.description,
    'active'::text,
        CASE
            WHEN m.deprecated THEN 'deprecated'::text
            WHEN m.derivation IS NOT NULL THEN 'derived'::text
            ELSE NULL::text
        END,
    array_remove(m.semantic_id || ARRAY( SELECT i.semantic_id
           FROM public.metric_semantic_ids i
          WHERE i.metric_id = m.id AND i.semantic_id IS DISTINCT FROM m.semantic_id
          ORDER BY i.semantic_id), NULL::text),
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    (m.id)::text
   FROM public.metric_catalog m
UNION ALL
 SELECT 'captures'::text,
    (k.id)::text,
    COALESCE(d.name, g.name, k.subject_sparkplug_id),
    k.note,
    'active'::text,
    k.subject_kind,
    ARRAY[k.storage_path],
    NULL::uuid,
    NULL::uuid,
    k.gateway_id,
    k.device_id,
    (COALESCE(k.device_id, k.gateway_id))::text
   FROM public.captures k
     LEFT JOIN public.devices d ON d.id = k.device_id
     LEFT JOIN public.gateways g ON g.id = k.gateway_id
UNION ALL
 SELECT 'backups'::text,
    (b.id)::text,
    b.stamp,
    b.note,
    'active'::text,
    b.origin,
    ARRAY[b.stamp],
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    (b.job_id)::text
   FROM public.backups b
UNION ALL
 SELECT 'automations'::text,
    (u.id)::text,
    u.alias,
    NULLIF(u.description, ''::text),
    'active'::text,
        CASE
            WHEN u.enabled THEN NULL::text
            ELSE 'disabled'::text
        END,
    ARRAY[u.key],
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    u.key
   FROM public.automations u
UNION ALL
 SELECT 'service_principals'::text,
    (p.principal_id)::text,
    p.name,
    p.purpose,
    'active'::text,
        CASE
            WHEN w.principal_id IS NOT NULL THEN 'withdrawn'::text
            ELSE NULL::text
        END,
    '{}'::text[],
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    (p.principal_id)::text
   FROM public.machine_principals p
     LEFT JOIN public.revoked_service_principals w ON w.principal_id = p.principal_id
UNION ALL
 SELECT r.entity_type,
    (r.entity_id)::text,
    r.name,
    (r.old_data ->> 'description'::text),
    'retired'::text,
        CASE
            WHEN (r.old_data ->> 'shadow_of'::text) IS NOT NULL THEN 'replay_lane'::text
            ELSE NULL::text
        END,
    array_remove(ARRAY[r.sparkplug_id, NULLIF(r.old_data ->> 'reported_identity'::text, r.sparkplug_id)], NULL::text),
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::uuid,
    NULL::text
   FROM public.retired_entities r;

ALTER VIEW public.entity_directory OWNER TO postgres;

COMMENT ON VIEW public.entity_directory IS 'Every entity a page of the dashboard lists by its id, one row each: areas, cells, gateways, devices, schema versions, metrics, captures, backups, automations and the machine identities an Administrator made, and the areas, cells, gateways and devices archived and then deleted. kind is the word audit_trail.entity_type uses. state is active, archived or retired: the archive lifecycle''s for an area, a cell, a gateway or a device, and archived for a schema version a newer one replaced, which nothing restores, deletes or purges. variant is what sets a row apart within its kind: a schema version''s status, a capture''s subject (gateway or device), a backup''s origin, or playback, quarantined, replay_lane, deprecated, derived, disabled or withdrawn. second_ids are its further ids: a Sparkplug id, a reported identity, semantic ids, a capture''s stored path, a backup''s stamp, an automation''s key. area_id and cell_id are where it is, gateway_id a device''s gateway, and a capture''s subject is in gateway_id and device_id. page_id is what its own page opens it by: a capture''s subject, a backup''s job (NULL once the job is gone), an automation''s key, else its id; NULL for a retired one, which has no page. A replay lane is listed only once archived. People are not here: list_user_accounts() is the read of them. security_invoker: the caller''s RLS on every table beneath applies (0321, 0356).';

-- One transaction, so no read during a later boot is refused between the two.
BEGIN;
REVOKE ALL ON TABLE public.entity_directory FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.entity_directory TO authenticated;
COMMIT;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_columns text;
  v_view    text := pg_get_viewdef('public.entity_directory'::regclass);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class
                  WHERE oid = 'public.entity_directory'::regclass
                    AND 'security_invoker=true' = ANY (coalesce(reloptions, '{}'::text[]))) THEN
    RAISE EXCEPTION '0356: entity_directory does not run as its caller; it would bypass the RLS of every table beneath it';
  END IF;
  SELECT string_agg(attname, ',' ORDER BY attnum) INTO v_columns
    FROM pg_attribute
   WHERE attrelid = 'public.entity_directory'::regclass AND attnum > 0 AND NOT attisdropped;
  IF v_columns IS DISTINCT FROM 'kind,id,name,description,state,variant,second_ids,area_id,cell_id,gateway_id,device_id,page_id' THEN
    RAISE EXCEPTION '0356: entity_directory has the columns %, not the ones the Entities page reads', v_columns;
  END IF;
  IF has_table_privilege('anon', 'public.entity_directory', 'SELECT, INSERT, UPDATE, DELETE')
     OR NOT has_table_privilege('authenticated', 'public.entity_directory', 'SELECT')
     OR has_table_privilege('authenticated', 'public.entity_directory', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION '0356: entity_directory is not for signed-in readers alone';
  END IF;
  -- The schemas arm takes its state from the status: the one arm this file changes.
  IF position('WHEN ((s.status)::text = ''archived''::text) THEN ''archived''::text' IN v_view) = 0 THEN
    RAISE EXCEPTION '0356: entity_directory does not list a schema version a newer one replaced as archived';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
