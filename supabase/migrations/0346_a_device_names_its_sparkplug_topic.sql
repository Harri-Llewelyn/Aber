-- 0346: A device names its Sparkplug topic. The Asset Interfaces Description aas-api serves gains a
-- Sparkplug B interface, and its forms name the topic the device's DDATA arrives on, from one view.
--
--   * device_sparkplug_topics: one row per device, with the topic's group, its edge node, the id the
--     device publishes under, and its DDATA topic, spBv1.0/<group>/DDATA/<edge node>/<device>. The
--     device's id is ingestion's: its issued sparkplug_id, its own reported_identity once admitted
--     from Quarantine, or its Factory+ Instance_UUID, as identity_source says it last resolved. A
--     device with no gateway has no edge node and so no topic. security_invoker, so the caller's own
--     policies on devices and gateways decide what a row says.
--
-- Reasoning: supabase/README.md, "A device names its Sparkplug topic (0346)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The view
-- -------------------------------------------------------------------------------------------------
-- The device's id follows identity_source as the dashboard's deviceIds() reads it (mirror check 186):
-- the issued id, the UUID, or else the id it reported, which a device not born since the column was
-- recorded may still publish under. The group is the one the gateway last published under, else its
-- configured one, as device_uns_paths takes the enterprise: ingestion accepts a node under any group.
CREATE OR REPLACE VIEW public.device_sparkplug_topics WITH (security_invoker = true) AS
SELECT d.id AS device_id,
       t.group_id,
       g.sparkplug_id AS edge_node_id,
       w.topic_device_id,
       CASE WHEN g.id IS NOT NULL
            THEN 'spBv1.0/' || t.group_id || '/DDATA/' || g.sparkplug_id || '/' || w.topic_device_id
       END AS ddata_topic
  FROM public.devices d
  LEFT JOIN public.gateways g ON g.id = d.gateway_id
 CROSS JOIN LATERAL (
       SELECT COALESCE(g.observed_sparkplug_group, g.sparkplug_group) AS group_id) t
 CROSS JOIN LATERAL (
       SELECT CASE d.identity_source
                WHEN 'sparkplug_id' THEN d.sparkplug_id
                WHEN 'instance_uuid' THEN d.id::text
                ELSE COALESCE(NULLIF(d.reported_identity, ''), d.sparkplug_id)
              END AS topic_device_id) w;

ALTER VIEW public.device_sparkplug_topics OWNER TO postgres;

COMMENT ON VIEW public.device_sparkplug_topics IS
  'Each device''s Sparkplug B topic: ddata_topic, spBv1.0/<group_id>/DDATA/<edge_node_id>/<topic_device_id>, '
  'or NULL with group_id and edge_node_id for a device with no gateway. topic_device_id is the id the device '
  'publishes under, by identity_source: its sparkplug_id, its id (the Factory+ Instance_UUID), or else its '
  'reported_identity, else its sparkplug_id. group_id is the gateway''s observed_sparkplug_group, else its '
  'sparkplug_group, and edge_node_id its sparkplug_id. aas-api reads it for the Asset Interfaces Description. '
  'security_invoker: the caller''s RLS on devices and gateways applies (0346).';

-- As device_uns_paths: read by a signed-in caller under their own policies, and nothing to anon.
REVOKE ALL ON TABLE public.device_sparkplug_topics FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.device_sparkplug_topics TO authenticated;

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_columns text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class
                  WHERE oid = 'public.device_sparkplug_topics'::regclass
                    AND 'security_invoker=true' = ANY (coalesce(reloptions, '{}'::text[]))) THEN
    RAISE EXCEPTION '0346: device_sparkplug_topics does not run as its caller; it would bypass the RLS on devices';
  END IF;
  IF has_table_privilege('anon', 'public.device_sparkplug_topics', 'SELECT, INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION '0346: anon holds a privilege on device_sparkplug_topics';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.device_sparkplug_topics', 'SELECT') THEN
    RAISE EXCEPTION '0346: authenticated may not read device_sparkplug_topics; aas-api reads it as its caller';
  END IF;
  IF has_table_privilege('authenticated', 'public.device_sparkplug_topics', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION '0346: authenticated holds a write privilege on device_sparkplug_topics';
  END IF;

  -- aas-api selects ddata_topic by name.
  SELECT string_agg(attname, ',' ORDER BY attnum) INTO v_columns
    FROM pg_attribute
   WHERE attrelid = 'public.device_sparkplug_topics'::regclass AND attnum > 0 AND NOT attisdropped;
  IF v_columns IS DISTINCT FROM 'device_id,group_id,edge_node_id,topic_device_id,ddata_topic' THEN
    RAISE EXCEPTION '0346: device_sparkplug_topics has the columns %, not the ones aas-api and the API reference name', v_columns;
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
