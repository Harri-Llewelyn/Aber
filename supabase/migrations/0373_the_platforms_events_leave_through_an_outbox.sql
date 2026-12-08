-- 0373: The platform's events leave through an outbox, and an Administrator subscribes a receiver.
--
-- Everything Aber knows about its devices and gateways was knowable only by polling it, or through
-- Realtime from inside the cluster. An ERP that wants to know when a machine is commissioned had no
-- supported route, and webhook_endpoints posts through pg_net once, with no retry.
--
--   * event_outbox holds one row for each audit_trail row in a small vocabulary of events, written
--     by an AFTER INSERT trigger on audit_trail, so in the transaction that writes the audit row. A
--     change that commits has its event; one that rolls back has none. The vocabulary is
--     event_outbox_vocabulary(), and event_outbox_type() says which event an audit row is, if any:
--     a device or gateway added, archived, restored or deleted, a device held in Quarantine or
--     approved out of it, a gateway's broker credential issued, and a schema added.
--   * A row belongs to no one reader. Its id increases as rows are written, for a reader that
--     resumes, and prune_event_outbox() removes rows by age alone, after event_outbox_retention().
--   * event_subscriptions says which event types go to which address, one row a receiver. The
--     address is a foreign credential in the vault, as the webhook's is (0248), and its host must be
--     on notifications.webhook_allowed_hosts when it is sent. An Administrator manages them with
--     save_event_subscription() and remove_event_subscription(), and each act is an Audit Trail row
--     in the notification channels' lane. A fresh install has none.
--   * The trigger queues one notification_deliveries row a subscription that names the event, with
--     event 'event' on the webhook channel, so notification-dispatch sends it with its retries, its
--     dead letter and its log, signed with the webhook's signing key. Nothing is queued before that
--     key is issued. notification_event_deliveries_due() is the dispatcher's read of them.
--
-- Reasoning: supabase/README.md, "The platform's events leave through an outbox (0373)".
-- Idempotent.
--
-- Redefines public.audit_trail_action_kinds: 0373 lists EVENT_SUBSCRIPTION_ADDED,
--   EVENT_SUBSCRIPTION_CHANGED and EVENT_SUBSCRIPTION_REMOVED in the notification channels' lane;
--   0365 declares the map without them
-- Redefines public.notification_deliveries_due: 0373 leaves an event's deliveries to
--   notification_event_deliveries_due(), so a dispatcher from before this file never drops one as a
--   message about no alert; 0247 selects every due row
-- Redefines public.clear_notification_webhook_url: 0373 drops only the webhook's own messages, since
--   an event's deliveries go to their subscription's address; 0248 drops every pending row on the
--   webhook channel

-- -------------------------------------------------------------------------------------------------
-- 1. The outbox
-- -------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_outbox (
    id bigint GENERATED ALWAYS AS IDENTITY,
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    type text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    subject_name text,
    audit_domain text NOT NULL,
    causation_id bigint,
    recorded_at timestamp with time zone NOT NULL,
    data jsonb NOT NULL,
    CONSTRAINT event_outbox_pkey PRIMARY KEY (id),
    CONSTRAINT event_outbox_event_id_key UNIQUE (event_id),
    CONSTRAINT event_outbox_type_valid CHECK ((type ~ '^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$'::text)),
    CONSTRAINT event_outbox_audit_domain_valid CHECK ((audit_domain = ANY (ARRAY['asset'::text, 'security'::text])))
);

ALTER TABLE public.event_outbox OWNER TO postgres;
ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.event_outbox IS
  'One row for each audit_trail row that is an event of event_outbox_vocabulary(), written by '
  'trg_audit_trail_write_event_outbox in the transaction that writes the audit row, so an event '
  'exists exactly when its change commits. It belongs to no one reader: notification-dispatch sends '
  'each subscription its own notification_deliveries row, and delivering deletes nothing. Kept '
  'event_outbox_retention() by prune_event_outbox() (0373).';
COMMENT ON COLUMN public.event_outbox.id IS
  'The event''s place in the outbox: increasing in the order the events were written, for a reader '
  'that resumes from the last it read. A row appears when its transaction commits, so a transaction '
  'still open can hold a lower id than one already read (supabase/README.md, 0373).';
COMMENT ON COLUMN public.event_outbox.event_id IS
  'The CloudEvents id: the same on every retry and for every subscription, so a receiver can drop a '
  'repeat. Also the webhook-id header the signature covers.';
COMMENT ON COLUMN public.event_outbox.type IS
  'The event, as event_outbox_vocabulary() names it, such as device.quarantined; the CloudEvents '
  'type is aber.<type>.';
COMMENT ON COLUMN public.event_outbox.entity_type IS
  'The audit row''s entity_type: devices, gateways or schemas.';
COMMENT ON COLUMN public.event_outbox.entity_id IS
  'The audit row''s entity_id, which the CloudEvents subject carries.';
COMMENT ON COLUMN public.event_outbox.subject_name IS
  'The entity''s name as the audit row''s snapshot gives it, for the delivery log. NULL when it gives none.';
COMMENT ON COLUMN public.event_outbox.audit_domain IS
  'The audit row''s lane, which decides who reads the event, as it decides who reads the audit row.';
COMMENT ON COLUMN public.event_outbox.causation_id IS
  'The audit row''s causation_id, the transaction that wrote it: the CloudEvents extension causationid.';
COMMENT ON COLUMN public.event_outbox.recorded_at IS
  'When the audit row was recorded: the CloudEvents time, and the age prune_event_outbox() reads.';
COMMENT ON COLUMN public.event_outbox.data IS
  'The CloudEvents data: the audit row''s id, entity, action, actor source, author, time and '
  'snapshots, as audit_trail holds them.';

CREATE INDEX IF NOT EXISTS event_outbox_recorded_at ON public.event_outbox USING btree (recorded_at);

-- Read by the roles that read the audit row it comes from: the asset lane by an Administrator, a
-- Shopfloor Manager, an Auditor or a holder of audit_trail:read, the security lane by an
-- Administrator or an Auditor (0001, 0177). Nobody writes it but the trigger and the prune.
REVOKE ALL ON TABLE public.event_outbox FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.event_outbox TO authenticated;

SELECT public.replay_policy('public.event_outbox', 'event_outbox_select_authenticated', $ddl$
CREATE POLICY event_outbox_select_authenticated ON public.event_outbox FOR SELECT TO authenticated USING ((((audit_domain = 'asset'::text) AND (( SELECT public.has_role(ARRAY['Administrator'::text, 'Shopfloor_Manager'::text, 'Auditor'::text]) AS has_role) OR ( SELECT public.has_authority(ARRAY['audit_trail:read'::text]) AS has_authority))) OR ((audit_domain = 'security'::text) AND ( SELECT public.has_role(ARRAY['Administrator'::text, 'Auditor'::text]) AS has_role))));
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 2. The vocabulary
-- -------------------------------------------------------------------------------------------------
-- Each event is an audit row, never one invented beside the trail: what is not worth an audit row
-- is not worth an event. Each is in the asset lane, which every role that subscribes a receiver
-- may read. An alert is not here: it reaches people through its own routes (0247).
CREATE OR REPLACE FUNCTION public.event_outbox_vocabulary()
RETURNS TABLE (type text, entity_type text, actions text[])
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT v.type, v.entity_type, v.actions
    FROM (VALUES
      ('device.created', 'devices', ARRAY['INSERT']),
      ('device.quarantined', 'devices', ARRAY['INSERT', 'UPDATE']),
      ('device.approved', 'devices', ARRAY['UPDATE']),
      ('device.archived', 'devices', ARRAY['UPDATE']),
      ('device.restored', 'devices', ARRAY['UPDATE']),
      ('device.deleted', 'devices', ARRAY['DELETE']),
      ('gateway.created', 'gateways', ARRAY['INSERT']),
      ('gateway.archived', 'gateways', ARRAY['UPDATE']),
      ('gateway.restored', 'gateways', ARRAY['UPDATE']),
      ('gateway.deleted', 'gateways', ARRAY['DELETE']),
      ('gateway.credential_issued', 'gateways', ARRAY['CREDENTIAL_ISSUED']),
      ('schema.created', 'schemas', ARRAY['INSERT'])
    ) AS v(type, entity_type, actions)
$$;

ALTER FUNCTION public.event_outbox_vocabulary() OWNER TO postgres;

COMMENT ON FUNCTION public.event_outbox_vocabulary() IS
  'The events the outbox holds, each with the audit rows it is written for: (type, entity_type, '
  'actions). event_outbox_type() decides each; a subscription names some of these types (0373).';

-- One audit row is one event at most. A device that arrives held is quarantined, not created. An
-- UPDATE is an event only where it moves a flag: Quarantine first, then archiving.
CREATE OR REPLACE FUNCTION public.event_outbox_type(p_entity_type text, p_action text, p_old jsonb, p_new jsonb)
RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN p_entity_type = 'devices' THEN CASE
      WHEN p_action = 'INSERT' AND (p_new -> 'is_quarantined') = 'true' THEN 'device.quarantined'
      WHEN p_action = 'INSERT' THEN 'device.created'
      WHEN p_action = 'DELETE' THEN 'device.deleted'
      WHEN p_action <> 'UPDATE' THEN NULL
      WHEN (p_new -> 'is_quarantined') = 'true' AND (p_old -> 'is_quarantined') IS DISTINCT FROM 'true' THEN 'device.quarantined'
      WHEN (p_old -> 'is_quarantined') = 'true' AND (p_new -> 'is_quarantined') IS DISTINCT FROM 'true' THEN 'device.approved'
      WHEN (p_new -> 'is_archived') = 'true' AND (p_old -> 'is_archived') IS DISTINCT FROM 'true' THEN 'device.archived'
      WHEN (p_old -> 'is_archived') = 'true' AND (p_new -> 'is_archived') IS DISTINCT FROM 'true' THEN 'device.restored'
    END
    WHEN p_entity_type = 'gateways' THEN CASE
      WHEN p_action = 'INSERT' THEN 'gateway.created'
      WHEN p_action = 'DELETE' THEN 'gateway.deleted'
      WHEN p_action = 'CREDENTIAL_ISSUED' THEN 'gateway.credential_issued'
      WHEN p_action <> 'UPDATE' THEN NULL
      WHEN (p_new -> 'is_archived') = 'true' AND (p_old -> 'is_archived') IS DISTINCT FROM 'true' THEN 'gateway.archived'
      WHEN (p_old -> 'is_archived') = 'true' AND (p_new -> 'is_archived') IS DISTINCT FROM 'true' THEN 'gateway.restored'
    END
    WHEN p_entity_type = 'schemas' AND p_action = 'INSERT' THEN 'schema.created'
  END
$$;

ALTER FUNCTION public.event_outbox_type(text, text, jsonb, jsonb) OWNER TO postgres;

COMMENT ON FUNCTION public.event_outbox_type(text, text, jsonb, jsonb) IS
  'The event an audit row is, as event_outbox_vocabulary() names it, or NULL when it is none: from '
  'its entity_type, action and snapshots. One row is one event at most (0373).';

-- -------------------------------------------------------------------------------------------------
-- 3. The subscriptions
-- -------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    event_types text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_subscriptions_pkey PRIMARY KEY (id),
    CONSTRAINT event_subscriptions_name_key UNIQUE (name),
    CONSTRAINT event_subscriptions_name_valid CHECK (((char_length(name) >= 1) AND (char_length(name) <= 80) AND (name = btrim(name)))),
    CONSTRAINT event_subscriptions_types_valid CHECK ((cardinality(event_types) >= 1))
);

ALTER TABLE public.event_subscriptions OWNER TO postgres;
ALTER TABLE public.event_subscriptions ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.event_subscriptions IS
  'Which events go to which receiver: one row a receiver, its name and the event types it is sent. '
  'Its address is a foreign credential in the vault, under event_subscription_url_name(id). Every '
  'role reads the rows, as every role reads who is emailed; only save_event_subscription() and '
  'remove_event_subscription(), an Administrator''s, write them. A fresh install has none (0373).';
COMMENT ON COLUMN public.event_subscriptions.name IS
  'What the Settings page and the delivery log call the receiver: 1 to 80 characters, unique.';
COMMENT ON COLUMN public.event_subscriptions.event_types IS
  'The event types it is sent, each one of event_outbox_vocabulary(), in that function''s order.';

REVOKE ALL ON TABLE public.event_subscriptions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.event_subscriptions TO authenticated;

SELECT public.replay_policy('public.event_subscriptions', 'event_subscriptions_select_authenticated', $ddl$
CREATE POLICY event_subscriptions_select_authenticated ON public.event_subscriptions FOR SELECT TO authenticated USING (true);
$ddl$);

-- Where a subscription's address is kept in the vault.
CREATE OR REPLACE FUNCTION public.event_subscription_url_name(p_id uuid) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT 'event_subscription_url_' || p_id::text;
$$;

ALTER FUNCTION public.event_subscription_url_name(uuid) OWNER TO postgres;

COMMENT ON FUNCTION public.event_subscription_url_name(uuid) IS
  'The vault name of a subscription''s address: event_subscription_url_<id> (0373).';

-- -------------------------------------------------------------------------------------------------
-- 4. An event's deliveries, in the queue every message shares
-- -------------------------------------------------------------------------------------------------
-- The webhook channel, since each is a signed post; event 'event', with the outbox row it carries
-- and the subscription it goes to. The channel list is 0262's CHECK, which a replay states again,
-- so it is not widened here. A removed subscription leaves its rows in the log.
ALTER TABLE public.notification_deliveries
    ADD COLUMN IF NOT EXISTS outbox_id bigint
        CONSTRAINT notification_deliveries_outbox_id_fkey REFERENCES public.event_outbox(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS subscription_id uuid
        CONSTRAINT notification_deliveries_subscription_id_fkey REFERENCES public.event_subscriptions(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.notification_deliveries.outbox_id IS
  'For an event, the event_outbox row it carries; NULL for an alert or a test. Deleted with it (0373).';
COMMENT ON COLUMN public.notification_deliveries.subscription_id IS
  'For an event, the subscription it goes to; NULL for an alert or a test, and once the '
  'subscription is removed (0373).';
COMMENT ON COLUMN public.notification_deliveries.event IS
  'firing, resolved, reminder or test: the CloudEvents type aber.alert.<event>, or aber.test. event: '
  'an event_outbox row, whose type is aber.<type> (0373).';

CREATE INDEX IF NOT EXISTS notification_deliveries_by_outbox
    ON public.notification_deliveries USING btree (outbox_id) WHERE (outbox_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS notification_deliveries_by_subscription
    ON public.notification_deliveries USING btree (subscription_id) WHERE (subscription_id IS NOT NULL);

-- 0247 states both CHECKs in its CREATE TABLE, which a table that exists skips, so this guard alone
-- keeps them: an event names no alert, and carries its outbox row.
DO $c$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conname = 'notification_deliveries_event_valid'
                AND conrelid = 'public.notification_deliveries'::regclass
                AND public.live_constraint_definition(conrelid, conname) <> 'CHECK ((event = ANY (ARRAY[''firing''::text, ''resolved''::text, ''reminder''::text, ''test''::text, ''event''::text])))') THEN
    ALTER TABLE public.notification_deliveries DROP CONSTRAINT notification_deliveries_event_valid;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'notification_deliveries_event_valid'
                    AND conrelid = 'public.notification_deliveries'::regclass) THEN
    ALTER TABLE public.notification_deliveries
        ADD CONSTRAINT notification_deliveries_event_valid CHECK ((event = ANY (ARRAY['firing'::text, 'resolved'::text, 'reminder'::text, 'test'::text, 'event'::text])));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conname = 'notification_deliveries_alert_unless_test'
                AND conrelid = 'public.notification_deliveries'::regclass
                AND public.live_constraint_definition(conrelid, conname) <> 'CHECK (((alert_id IS NULL) = (event = ANY (ARRAY[''test''::text, ''event''::text]))))') THEN
    ALTER TABLE public.notification_deliveries DROP CONSTRAINT notification_deliveries_alert_unless_test;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'notification_deliveries_alert_unless_test'
                    AND conrelid = 'public.notification_deliveries'::regclass) THEN
    ALTER TABLE public.notification_deliveries
        ADD CONSTRAINT notification_deliveries_alert_unless_test CHECK (((alert_id IS NULL) = (event = ANY (ARRAY['test'::text, 'event'::text]))));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE conname = 'notification_deliveries_outbox_iff_event'
                AND conrelid = 'public.notification_deliveries'::regclass
                AND public.live_constraint_definition(conrelid, conname) <> 'CHECK (((outbox_id IS NOT NULL) = (event = ''event''::text)))') THEN
    ALTER TABLE public.notification_deliveries DROP CONSTRAINT notification_deliveries_outbox_iff_event;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'notification_deliveries_outbox_iff_event'
                    AND conrelid = 'public.notification_deliveries'::regclass) THEN
    ALTER TABLE public.notification_deliveries
        ADD CONSTRAINT notification_deliveries_outbox_iff_event CHECK (((outbox_id IS NOT NULL) = (event = 'event'::text)));
  END IF;
END $c$;

-- Every role reads the log (0247), and an event's row only where the reader may read the event, as
-- an alert's row only where they may read the alert. Restrictive, so it narrows 0247's policy and
-- changes nothing for an alert or a test. SECURITY INVOKER: the lookup runs under the reader's own
-- policy on event_outbox.
CREATE OR REPLACE FUNCTION public.notification_event_is_readable(p_outbox_id bigint) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT p_outbox_id IS NULL OR EXISTS (SELECT 1 FROM public.event_outbox o WHERE o.id = p_outbox_id);
$$;

ALTER FUNCTION public.notification_event_is_readable(bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.notification_event_is_readable(bigint) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.notification_event_is_readable(bigint) TO authenticated;

COMMENT ON FUNCTION public.notification_event_is_readable(bigint) IS
  'Whether the caller may read a delivery log row carrying outbox row p_outbox_id: always for a row '
  'that carries none, else when event_outbox''s own policy lets them read the event (0373).';

SELECT public.replay_policy('public.notification_deliveries', 'notification_deliveries_select_event_readable', $ddl$
CREATE POLICY notification_deliveries_select_event_readable ON public.notification_deliveries AS RESTRICTIVE FOR SELECT TO authenticated USING (public.notification_event_is_readable(outbox_id));
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 5. Writing the outbox, in the audit row's transaction
-- -------------------------------------------------------------------------------------------------
-- The trigger's WHEN keeps every other kind from calling the function: most audit rows are none of
-- these. A delivery is queued for each subscription that names the event, once the signing key is
-- issued, since every post is signed; each queued row asks for a pass (0247).
CREATE OR REPLACE FUNCTION public.write_event_outbox() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_type text := public.event_outbox_type(NEW.entity_type, NEW.action, NEW.old_data, NEW.new_data);
  v_id   bigint;
BEGIN
  IF v_type IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.event_outbox
      (type, entity_type, entity_id, subject_name, audit_domain, causation_id, recorded_at, data)
  VALUES (
      v_type, NEW.entity_type, NEW.entity_id,
      coalesce(NEW.new_data ->> 'name', NEW.old_data ->> 'name',
               NEW.new_data ->> 'schema_name', NEW.old_data ->> 'schema_name'),
      NEW.audit_domain, NEW.causation_id, NEW.recorded_at,
      jsonb_build_object(
        'audit_id', NEW.id,
        'entity_type', NEW.entity_type,
        'entity_id', NEW.entity_id,
        'action', NEW.action,
        'actor_source', NEW.actor_source,
        'changed_by', NEW.changed_by,
        'recorded_at', NEW.recorded_at,
        'old_data', NEW.old_data,
        'new_data', NEW.new_data))
  RETURNING id INTO v_id;

  IF EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'notification_webhook_signing_key') THEN
    INSERT INTO public.notification_deliveries (event, channel, outbox_id, subscription_id)
    SELECT 'event', 'webhook', v_id, s.id
      FROM public.event_subscriptions s
     WHERE v_type = ANY (s.event_types);
  END IF;
  RETURN NULL;
END
$$;

ALTER FUNCTION public.write_event_outbox() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.write_event_outbox() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.write_event_outbox() IS
  'AFTER INSERT on audit_trail, for the kinds event_outbox_vocabulary() names: writes the event the '
  'audit row is into event_outbox, in the same transaction, and queues a delivery for each '
  'subscription that names it once the signing key is issued. A row that is no event writes '
  'nothing (0373).';

SELECT public.replay_trigger('public.audit_trail', 'trg_audit_trail_write_event_outbox', $ddl$
CREATE TRIGGER trg_audit_trail_write_event_outbox AFTER INSERT ON public.audit_trail FOR EACH ROW WHEN ((new.entity_type = ANY (ARRAY['devices'::text, 'gateways'::text, 'schemas'::text]))) EXECUTE FUNCTION public.write_event_outbox();
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 6. An Administrator's subscriptions
-- -------------------------------------------------------------------------------------------------
-- One writer for a new subscription and a change: p_id NULL adds one, which needs its address; a
-- change keeps the address unless p_url gives another. The address is checked as the webhook's is
-- (0248), and its host against the allowed hosts when each event is sent. Each act writes one row in
-- the notification channels' lane, which never holds the address.
CREATE OR REPLACE FUNCTION public.save_event_subscription(p_id uuid, p_name text, p_event_types text[],
                                                          p_url text DEFAULT NULL)
RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_name    text := btrim(coalesce(p_name, ''));
  v_url     text := nullif(btrim(coalesce(p_url, '')), '');
  v_unknown text;
  v_types   text[];
  v_old     public.event_subscriptions;
  v_id      uuid := p_id;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator']) THEN
    RAISE EXCEPTION 'only an Administrator may change a subscription'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();

  IF char_length(v_name) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'A subscription''s name is 1 to 80 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT t INTO v_unknown
    FROM unnest(coalesce(p_event_types, ARRAY[]::text[])) AS e(t)
   WHERE t IS NULL OR NOT EXISTS (SELECT 1 FROM public.event_outbox_vocabulary() v WHERE v.type = e.t)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% is not an event Aber sends.', coalesce(quote_literal(v_unknown), 'NULL')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- Each once, in the vocabulary's order, so a list reads the same however it was ticked.
  SELECT array_agg(v.type ORDER BY v.ord) INTO v_types
    FROM public.event_outbox_vocabulary() WITH ORDINALITY AS v(type, entity_type, actions, ord)
   WHERE v.type = ANY (p_event_types);
  IF coalesce(cardinality(v_types), 0) = 0 THEN
    RAISE EXCEPTION 'Choose at least one event to send.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_url IS NOT NULL AND (char_length(v_url) > 2048 OR v_url !~ '^https?://[^\s/?#@]+(/[^\s]*)?$') THEN
    RAISE EXCEPTION 'A subscription''s address is a URL starting http:// or https://, with no spaces and no user name in it.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_subscriptions s WHERE s.name = v_name AND s.id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION 'A subscription named % already exists.', quote_literal(v_name)
      USING ERRCODE = 'unique_violation';
  END IF;

  IF p_id IS NULL THEN
    IF v_url IS NULL THEN
      RAISE EXCEPTION 'A new subscription needs the address to post to.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO public.event_subscriptions (name, event_types)
    VALUES (v_name, v_types)
    RETURNING id INTO v_id;
    INSERT INTO public.audit_trail (
        entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
        causation_id, recorded_at
    ) VALUES (
        'notification_channels', v_id, 'EVENT_SUBSCRIPTION_ADDED', NULL,
        jsonb_build_object('name', v_name, 'event_types', to_jsonb(v_types)),
        v_uid, public.audit_actor_source(), txid_current(), now()
    );
  ELSE
    SELECT * INTO v_old FROM public.event_subscriptions WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM public.raise_not_found('That subscription no longer exists.');
    END IF;
    IF v_old.name IS DISTINCT FROM v_name OR v_old.event_types IS DISTINCT FROM v_types OR v_url IS NOT NULL THEN
      UPDATE public.event_subscriptions
         SET name = v_name, event_types = v_types, updated_at = now()
       WHERE id = p_id;
      INSERT INTO public.audit_trail (
          entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
          causation_id, recorded_at
      ) VALUES (
          'notification_channels', p_id, 'EVENT_SUBSCRIPTION_CHANGED',
          jsonb_build_object('name', v_old.name, 'event_types', to_jsonb(v_old.event_types)),
          jsonb_build_object('name', v_name, 'event_types', to_jsonb(v_types), 'address_replaced', v_url IS NOT NULL),
          v_uid, public.audit_actor_source(), txid_current(), now()
      );
    END IF;
  END IF;

  IF v_url IS NOT NULL THEN
    PERFORM public.set_foreign_credential(public.event_subscription_url_name(v_id), v_url,
      'the subscription''s address',
      'Where notification-dispatch posts the events of subscription ' || v_id::text
        || ' (0373). A foreign credential: the receiver issued it.');
  END IF;
  RETURN v_id;
END
$$;

ALTER FUNCTION public.save_event_subscription(uuid, text, text[], text) OWNER TO postgres;

COMMENT ON FUNCTION public.save_event_subscription(uuid, text, text[], text) IS
  'Add a subscription (p_id NULL, p_url required) or change one: its name (1 to 80 characters, '
  'unique), the event types it is sent (each of event_outbox_vocabulary(), at least one), and when '
  'p_url is given its address, written to the vault through set_foreign_credential(). Returns its '
  'id. Administrator only (42501), behind require_mfa(); a bad name, type or address is 22023, a '
  'name in use 23505, a subscription gone 404. Writes EVENT_SUBSCRIPTION_ADDED or _CHANGED, which '
  'never holds the address; a change that changes nothing writes nothing (0373).';

-- Removing one stops it: what was waiting for it is dropped, and the log keeps every row.
CREATE OR REPLACE FUNCTION public.remove_event_subscription(p_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_old     public.event_subscriptions;
  v_dropped integer;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(ARRAY['Administrator']) THEN
    RAISE EXCEPTION 'only an Administrator may remove a subscription'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();

  SELECT * INTO v_old FROM public.event_subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM public.raise_not_found('That subscription no longer exists.');
  END IF;

  UPDATE public.notification_deliveries
     SET state = 'dropped', finished_at = now()
   WHERE subscription_id = p_id AND state = 'pending';
  GET DIAGNOSTICS v_dropped = ROW_COUNT;
  DELETE FROM vault.secrets WHERE name = public.event_subscription_url_name(p_id);
  DELETE FROM public.event_subscriptions WHERE id = p_id;

  INSERT INTO public.audit_trail (
      entity_type, entity_id, action, old_data, new_data, changed_by, actor_source,
      causation_id, recorded_at
  ) VALUES (
      'notification_channels', p_id, 'EVENT_SUBSCRIPTION_REMOVED',
      jsonb_build_object('name', v_old.name, 'event_types', to_jsonb(v_old.event_types)),
      jsonb_build_object('dropped', v_dropped),
      v_uid, public.audit_actor_source(), txid_current(), now()
  );
  RETURN v_dropped;
END
$$;

ALTER FUNCTION public.remove_event_subscription(uuid) OWNER TO postgres;

COMMENT ON FUNCTION public.remove_event_subscription(uuid) IS
  'Remove a subscription and its address, and drop what was still waiting for it; the delivery log '
  'keeps every row. Returns how many were dropped. Administrator only (42501), behind '
  'require_mfa(); a subscription gone is 404. Writes EVENT_SUBSCRIPTION_REMOVED (0373).';

-- -------------------------------------------------------------------------------------------------
-- 7. What the dispatcher reads
-- -------------------------------------------------------------------------------------------------
-- An event's due deliveries, oldest first, each with its subscription's address (NULL once it is
-- removed) and the event. For the pass holding the lease, as every read of the queue is (0247).
CREATE OR REPLACE FUNCTION public.notification_event_deliveries_due(p_holder uuid, p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, attempts integer, created_at timestamp with time zone, url text, event jsonb)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  PERFORM public.require_notification_dispatch_holder(p_holder);
  RETURN QUERY
  SELECT d.id, d.attempts, d.created_at,
         (SELECT s.decrypted_secret FROM vault.decrypted_secrets s
           WHERE d.subscription_id IS NOT NULL
             AND s.name = public.event_subscription_url_name(d.subscription_id)),
         jsonb_build_object(
           'id', o.event_id,
           'position', o.id,
           'type', o.type,
           'entity_type', o.entity_type,
           'entity_id', o.entity_id,
           'name', o.subject_name,
           'causation_id', o.causation_id,
           'recorded_at', o.recorded_at,
           'data', o.data)
    FROM public.notification_deliveries d
    JOIN public.event_outbox o ON o.id = d.outbox_id
   WHERE d.state = 'pending'
     AND d.event = 'event'
     AND d.next_attempt_at <= now()
   ORDER BY d.created_at, d.id
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 100);
END
$$;

ALTER FUNCTION public.notification_event_deliveries_due(uuid, integer) OWNER TO postgres;

COMMENT ON FUNCTION public.notification_event_deliveries_due(uuid, integer) IS
  'The pending deliveries of events that are due, oldest first, at most p_limit (1 to 100), each with '
  'its subscription''s address (NULL once the subscription is removed) and the event: its CloudEvents '
  'id, its place in the outbox, type, entity, name, causation id, time and data. For the pass '
  'holding the lease (0373).';

-- 0247's, whole, with event rows left to the function above: a dispatcher from before 0373 drops a
-- row that names no alert, so it is never shown one.
CREATE OR REPLACE FUNCTION public.notification_deliveries_due(p_holder uuid, p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, event text, channel text, attempts integer, created_at timestamp with time zone,
               alert jsonb)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  PERFORM public.require_notification_dispatch_holder(p_holder);
  RETURN QUERY
  SELECT d.id, d.event, d.channel, d.attempts, d.created_at,
         CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object(
           'id', a.id,
           'name', a.alert_name,
           'severity', a.severity,
           'status', a.status,
           'subject', jsonb_build_object(
             'type', a.entity_type,
             'id', a.entity_id,
             'sparkplug_id', a.sparkplug_id,
             'name', public.alert_audit_identity(a) ->> 'subject_name'),
           'starts_at', a.starts_at,
           'ends_at', a.ends_at,
           'summary', a.summary,
           'labels', a.labels,
           'values', a."values") END
    FROM public.notification_deliveries d
    LEFT JOIN public.platform_alerts a ON a.id = d.alert_id
   WHERE d.state = 'pending'
     AND d.event <> 'event'
     AND d.next_attempt_at <= now()
     AND NOT (d.channel = 'webhook' AND a.entity_type IS NOT DISTINCT FROM 'service_identity')
   ORDER BY d.created_at, d.id
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 100);
END
$$;

ALTER FUNCTION public.notification_deliveries_due(uuid, integer) OWNER TO postgres;

COMMENT ON FUNCTION public.notification_deliveries_due(uuid, integer) IS
  'The pending rows about an alert or a test that are due, oldest first, at most p_limit (1 to 100), '
  'each with the alert it is about: its name, severity, status, subject (type, id, Sparkplug id and '
  'name), start, end, summary, labels and values. An event''s rows are '
  'notification_event_deliveries_due()''s. For the pass holding the lease (0247, 0373).';

-- 0248's, whole, with the drop kept to the webhook's own messages.
CREATE OR REPLACE FUNCTION public.clear_notification_webhook_url() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
  v_dropped integer;
BEGIN
  IF NOT public.has_role(ARRAY['Administrator']) THEN
    RAISE EXCEPTION 'only an Administrator may remove the webhook'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.require_mfa();
  DELETE FROM vault.secrets WHERE name = 'notification_webhook_url';
  UPDATE public.notification_deliveries
     SET state = 'dropped', finished_at = now()
   WHERE channel = 'webhook' AND state = 'pending' AND event <> 'event';
  GET DIAGNOSTICS v_dropped = ROW_COUNT;
  RETURN v_dropped;
END
$$;

ALTER FUNCTION public.clear_notification_webhook_url() OWNER TO postgres;

COMMENT ON FUNCTION public.clear_notification_webhook_url() IS
  'Remove the webhook''s address from the vault, which stops the webhook, and drop what was still '
  'waiting for it; an event''s deliveries go to their subscription''s address and stay. '
  'Administrator only (42501). Returns how many were dropped. The signing key is kept (0248, 0373).';

-- -------------------------------------------------------------------------------------------------
-- 8. How long an event is kept
-- -------------------------------------------------------------------------------------------------
-- By age alone, read or not: a reader that has not passed a row by then has lost it. Its deliveries
-- go with it, so the delivery log keeps an event's rows this long, as it keeps an alert's for the
-- alert's own retention (alerts.retention_days).
CREATE OR REPLACE FUNCTION public.event_outbox_retention() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT interval '30 days';
$$;

ALTER FUNCTION public.event_outbox_retention() OWNER TO postgres;

COMMENT ON FUNCTION public.event_outbox_retention() IS
  'How long an event is kept in event_outbox, with its deliveries: 30 days from recorded_at (0373).';

CREATE OR REPLACE FUNCTION public.prune_event_outbox() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.event_outbox WHERE recorded_at < now() - public.event_outbox_retention();
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END
$$;

ALTER FUNCTION public.prune_event_outbox() OWNER TO postgres;

COMMENT ON FUNCTION public.prune_event_outbox() IS
  'Delete the events older than event_outbox_retention(), with their deliveries, whether or not a '
  'reader has passed them. Returns how many. Scheduled nightly as prune_event_outbox (0373).';

-- -------------------------------------------------------------------------------------------------
-- 9. The Audit Trail's map of kinds
-- -------------------------------------------------------------------------------------------------
-- 0365's, whole, with a subscription's three acts in the notification channels' lane, beside the
-- signing key's. audit_domain_for() files that lane as security by its fail-closed default, and
-- audit_event_class() classes the lane as configuration, so neither changes.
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
-- 10. Who may call what
-- -------------------------------------------------------------------------------------------------
DO $grants$
DECLARE
  v_fn text;
BEGIN
  -- An Administrator's, from the Settings page; each checks the role itself.
  FOREACH v_fn IN ARRAY ARRAY['public.save_event_subscription(uuid, text, text[], text)',
                              'public.remove_event_subscription(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_fn);
  END LOOP;
  -- The dispatcher's.
  REVOKE ALL ON FUNCTION public.notification_event_deliveries_due(uuid, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.notification_event_deliveries_due(uuid, integer) TO service_role;
  -- CREATE OR REPLACE keeps the grants the earlier files gave; restated, so this file stands alone.
  REVOKE ALL ON FUNCTION public.notification_deliveries_due(uuid, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.notification_deliveries_due(uuid, integer) TO service_role;
  REVOKE ALL ON FUNCTION public.clear_notification_webhook_url() FROM PUBLIC, anon, service_role;
  GRANT EXECUTE ON FUNCTION public.clear_notification_webhook_url() TO authenticated;
  -- Nobody's call: the trigger's, the prune's and the writers' helpers.
  FOREACH v_fn IN ARRAY ARRAY['public.event_outbox_type(text, text, jsonb, jsonb)',
                              'public.event_subscription_url_name(uuid)', 'public.event_outbox_retention()',
                              'public.prune_event_outbox()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_fn);
  END LOOP;
  -- The vocabulary is no secret, and the page offers it.
  REVOKE ALL ON FUNCTION public.event_outbox_vocabulary() FROM PUBLIC, anon, service_role;
  GRANT EXECUTE ON FUNCTION public.event_outbox_vocabulary() TO authenticated;
END
$grants$;

-- Nightly, between the audit partitions (03:20) and the archive purge (03:30). After the function,
-- so the first run finds it; ensure_cron_job() unschedules first, so a replay keeps one job.
SELECT public.ensure_cron_job(
  'prune_event_outbox',
  '25 3 * * *',
  $job$SELECT public.prune_event_outbox()$job$
);

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider.
-- -------------------------------------------------------------------------------------------------
-- Structure, and what the pure classifiers answer. Nothing is planted and nothing gated is called.
DO $check$
DECLARE
  v_fn   text;
  v_src  text;
  v_row  record;
  v_kind text;
BEGIN
  -- The two tables: RLS on, read by authenticated alone, written by no API role.
  FOREACH v_fn IN ARRAY ARRAY['public.event_outbox', 'public.event_subscriptions'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = v_fn::regclass) THEN
      RAISE EXCEPTION '0373: % has RLS off', v_fn;
    END IF;
    IF NOT has_table_privilege('authenticated', v_fn, 'SELECT') OR has_table_privilege('anon', v_fn, 'SELECT') THEN
      RAISE EXCEPTION '0373: % is not readable by authenticated alone', v_fn;
    END IF;
    FOREACH v_kind IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
      IF has_table_privilege('authenticated', v_fn, v_kind) OR has_table_privilege('service_role', v_fn, v_kind) THEN
        RAISE EXCEPTION '0373: an API role may % %', v_kind, v_fn;
      END IF;
    END LOOP;
  END LOOP;

  -- The trigger: AFTER INSERT FOR EACH ROW on audit_trail, on, and calling the writer.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.audit_trail'::regclass
                    AND t.tgname = 'trg_audit_trail_write_event_outbox'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype = 5
                    AND t.tgfoid = 'public.write_event_outbox()'::regprocedure) THEN
    RAISE EXCEPTION '0373: trg_audit_trail_write_event_outbox is not AFTER INSERT FOR EACH ROW on audit_trail';
  END IF;

  -- The vocabulary: each type once, each kind in the trigger's WHEN, each in the asset lane, and
  -- each written for an audit row event_outbox_type() turns into it.
  IF (SELECT count(*) FROM public.event_outbox_vocabulary()) <> (SELECT count(DISTINCT type) FROM public.event_outbox_vocabulary()) THEN
    RAISE EXCEPTION '0373: event_outbox_vocabulary() names a type twice';
  END IF;
  FOR v_row IN SELECT * FROM public.event_outbox_vocabulary() LOOP
    IF position(quote_literal(v_row.entity_type) || '::text' IN public.live_trigger_statement('public.audit_trail'::regclass, 'trg_audit_trail_write_event_outbox')) = 0 THEN
      RAISE EXCEPTION '0373: the trigger''s WHEN does not admit %, which % is written for', v_row.entity_type, v_row.type;
    END IF;
    FOREACH v_kind IN ARRAY v_row.actions LOOP
      IF public.audit_domain_for(v_row.entity_type, v_kind) <> 'asset' THEN
        RAISE EXCEPTION '0373: % is written for % % rows, which are not in the asset lane', v_row.type, v_row.entity_type, v_kind;
      END IF;
    END LOOP;
  END LOOP;
  IF public.event_outbox_type('devices', 'INSERT', NULL, '{"is_quarantined": false}') IS DISTINCT FROM 'device.created'
     OR public.event_outbox_type('devices', 'INSERT', NULL, '{"is_quarantined": true}') IS DISTINCT FROM 'device.quarantined'
     OR public.event_outbox_type('devices', 'UPDATE', '{"is_quarantined": false}', '{"is_quarantined": true}') IS DISTINCT FROM 'device.quarantined'
     OR public.event_outbox_type('devices', 'UPDATE', '{"is_quarantined": true}', '{"is_quarantined": false}') IS DISTINCT FROM 'device.approved'
     OR public.event_outbox_type('devices', 'UPDATE', '{"is_archived": false}', '{"is_archived": true}') IS DISTINCT FROM 'device.archived'
     OR public.event_outbox_type('devices', 'UPDATE', '{"is_archived": true}', '{"is_archived": false}') IS DISTINCT FROM 'device.restored'
     OR public.event_outbox_type('devices', 'DELETE', '{}', NULL) IS DISTINCT FROM 'device.deleted'
     OR public.event_outbox_type('gateways', 'INSERT', NULL, '{}') IS DISTINCT FROM 'gateway.created'
     OR public.event_outbox_type('gateways', 'UPDATE', '{"is_archived": false}', '{"is_archived": true}') IS DISTINCT FROM 'gateway.archived'
     OR public.event_outbox_type('gateways', 'UPDATE', '{"is_archived": true}', '{"is_archived": false}') IS DISTINCT FROM 'gateway.restored'
     OR public.event_outbox_type('gateways', 'DELETE', '{}', NULL) IS DISTINCT FROM 'gateway.deleted'
     OR public.event_outbox_type('gateways', 'CREDENTIAL_ISSUED', NULL, '{}') IS DISTINCT FROM 'gateway.credential_issued'
     OR public.event_outbox_type('schemas', 'INSERT', NULL, '{}') IS DISTINCT FROM 'schema.created' THEN
    RAISE EXCEPTION '0373: event_outbox_type() does not turn each audit row its vocabulary names into its event';
  END IF;
  -- And nothing else: a status change, a flow deployed, a cell, a schema changed.
  IF public.event_outbox_type('devices', 'UPDATE', '{"status": "ONLINE"}', '{"status": "OFFLINE"}') IS NOT NULL
     OR public.event_outbox_type('gateways', 'FLOW_DEPLOYED', NULL, '{}') IS NOT NULL
     OR public.event_outbox_type('cells', 'INSERT', NULL, '{}') IS NOT NULL
     OR public.event_outbox_type('schemas', 'UPDATE', '{}', '{}') IS NOT NULL THEN
    RAISE EXCEPTION '0373: event_outbox_type() turns an audit row its vocabulary does not name into an event';
  END IF;
  -- Every type it can answer is one the vocabulary lists.
  IF EXISTS (SELECT 1 FROM regexp_matches(pg_get_functiondef('public.event_outbox_type(text, text, jsonb, jsonb)'::regprocedure),
                                          'THEN ''([a-z_.]+)''', 'g') AS m(t)
              WHERE NOT EXISTS (SELECT 1 FROM public.event_outbox_vocabulary() v WHERE v.type = m.t[1])) THEN
    RAISE EXCEPTION '0373: event_outbox_type() answers a type event_outbox_vocabulary() does not list';
  END IF;

  -- The queue's CHECKs admit an event, and the policies read it as its outbox row is read.
  IF position('''event''' IN public.live_constraint_definition('public.notification_deliveries'::regclass,
                                                               'notification_deliveries_event_valid')) = 0
     OR public.live_constraint_definition('public.notification_deliveries'::regclass, 'notification_deliveries_outbox_iff_event') IS NULL THEN
    RAISE EXCEPTION '0373: notification_deliveries does not admit an event carrying its outbox row';
  END IF;
  IF public.live_policy_statement('public.notification_deliveries'::regclass, 'notification_deliveries_select_event_readable') IS NULL
     OR public.live_policy_statement('public.event_outbox'::regclass, 'event_outbox_select_authenticated') IS NULL
     OR public.live_policy_statement('public.event_subscriptions'::regclass, 'event_subscriptions_select_authenticated') IS NULL THEN
    RAISE EXCEPTION '0373: a read policy of the outbox, the subscriptions or an event''s delivery is missing';
  END IF;

  -- The writers and the dispatcher's read: SECURITY DEFINER with the search path pinned, and only
  -- their callers may run them.
  FOREACH v_fn IN ARRAY ARRAY['public.save_event_subscription(uuid, text, text[], text)',
                              'public.remove_event_subscription(uuid)'] LOOP
    SELECT p.prosrc INTO v_src FROM pg_proc p
     WHERE p.oid = v_fn::regprocedure AND p.prosecdef AND 'search_path=public, pg_catalog' = ANY (p.proconfig);
    IF v_src IS NULL THEN
      RAISE EXCEPTION '0373: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
    IF position('has_role(ARRAY[''Administrator''])' IN v_src) = 0 OR position('PERFORM public.require_mfa();' IN v_src) = 0 THEN
      RAISE EXCEPTION '0373: % does not ask for an Administrator behind the second factor', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('service_role', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0373: % is not a signed-in person''s to call', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.notification_event_deliveries_due(uuid, integer)',
                              'public.notification_deliveries_due(uuid, integer)'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn::regprocedure AND prosecdef
                    AND 'search_path=public' = ANY (proconfig)) THEN
      RAISE EXCEPTION '0373: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
       OR has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0373: % is not the service role''s alone to run', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.write_event_outbox()', 'public.prune_event_outbox()',
                              'public.event_outbox_type(text, text, jsonb, jsonb)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0373: an API role may execute %', v_fn;
    END IF;
  END LOOP;

  -- The two redeclared readers keep an event's rows apart, and keep every arm they had.
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.notification_deliveries_due(uuid, integer)'::regprocedure;
  IF position('d.event <> ''event''' IN v_src) = 0 OR position('service_identity' IN v_src) = 0 THEN
    RAISE EXCEPTION '0373: notification_deliveries_due() selects an event''s rows, or lost the machine identity''s exclusion';
  END IF;
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.clear_notification_webhook_url()'::regprocedure;
  IF position('event <> ''event''' IN v_src) = 0 OR position('PERFORM public.require_mfa();' IN v_src) = 0 THEN
    RAISE EXCEPTION '0373: clear_notification_webhook_url() drops an event''s deliveries, or lost its second factor';
  END IF;

  -- The subscription's three acts, in the channels' lane as configuration, and the rows before kept.
  FOREACH v_kind IN ARRAY ARRAY['EVENT_SUBSCRIPTION_ADDED', 'EVENT_SUBSCRIPTION_CHANGED', 'EVENT_SUBSCRIPTION_REMOVED'] LOOP
    IF public.audit_domain_for('notification_channels', v_kind) <> 'security'
       OR public.audit_event_class(v_kind, 'notification_channels', 'security', NULL, '{"name": "x"}') <> 'configuration' THEN
      RAISE EXCEPTION '0373: % is not filed in the security lane as configuration', v_kind;
    END IF;
    IF (SELECT count(*) FROM public.audit_trail_action_kinds() m
         WHERE m.action = v_kind AND m.entity_type = 'notification_channels' AND m.classes = ARRAY['configuration']) <> 1 THEN
      RAISE EXCEPTION '0373: audit_trail_action_kinds() does not list % on notification_channels once', v_kind;
    END IF;
  END LOOP;
  FOREACH v_kind IN ARRAY ARRAY['PICTURE_REMOVED', 'SITE_TEMPLATE_REMOVED', 'SITE_VOCABULARY_SHARING_CHANGED',
                                'SIGNING_KEY_ISSUED', 'AUTOMATION_DELETED', 'TELEMETRY_EXPORTED',
                                'SUPPRESSION_WINDOW_CANCELLED', 'ALERT_ACKNOWLEDGEMENT_WITHDRAWN', 'CAPTURE_DELETED',
                                'SERVICE_LOGS_READ', 'BACKUP_PRUNED', 'PROPOSAL_EXPIRED', 'MFA_RESET',
                                'APP_APPROVAL_REVOKED'] LOOP
    IF NOT EXISTS (SELECT 1 FROM public.audit_trail_action_kinds() m WHERE m.action = v_kind) THEN
      RAISE EXCEPTION '0373: audit_trail_action_kinds() lost %', v_kind;
    END IF;
  END LOOP;

  IF public.event_outbox_retention() <> interval '30 days' THEN
    RAISE EXCEPTION '0373: event_outbox_retention() is not 30 days, which the README and the help say';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'prune_event_outbox' AND schedule = '25 3 * * *') THEN
    RAISE EXCEPTION '0373: the prune_event_outbox job is not scheduled nightly at 03:25';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
