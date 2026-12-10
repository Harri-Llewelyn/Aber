-- 0383: Many alerts raised at once queue their notifications in one pass.
--
-- An alert's notifications were queued by a trigger run once for each row of platform_alerts (0247,
-- 0262). Each new alert asked by itself which channels reach it, whether each route carries its
-- severity and whether each channel is set up: about ten function calls a row, each reading the
-- settings or the vault. A site-wide outage raises one alert a series, in one statement of the
-- evaluator, so 10,000 alerts asked them 10,000 times, and that was most of the raise.
--
--   * notification_channels_carrying(entity_type, severity) answers those three questions once, for
--     an alert of one subject and one severity: the channels that carry it.
--   * queue_platform_alerts_inserted(), AFTER INSERT FOR EACH STATEMENT, sees the statement's rows as
--     new_alerts. It asks for each subject and severity among the new firing alerts once, and queues
--     a firing message on each channel that carries each of them, in one INSERT.
--   * queue_platform_alerts_updated(), AFTER UPDATE FOR EACH STATEMENT, sees the rows before and after
--     as old_alerts and new_alerts. It queues a resolve on each channel an occurrence was queued its
--     firing message on when it resolves, and a firing message when one fires again. A trigger with
--     transition tables takes one event and no column list, so it runs on every UPDATE and finds the
--     status changes itself: a repeat upsert, a stamp or an acknowledgement queues nothing.
--   * queue_platform_alert_notifications() is declared again, and does nothing. 0247 states its row
--     trigger with replay_trigger() and checks it on every boot, so the trigger stays: dropping it
--     here would have each boot create it and drop it again, under ACCESS EXCLUSIVE locks.
--
-- What is queued is as it was: one firing message and one resolve per occurrence and channel, which
-- notification_deliveries_once_per_occurrence holds. 0247 and 0262 declare the row function with its
-- old body first on each boot, so until this file runs a row is queued by both; the index keeps one.
--
-- Reasoning: supabase/README.md, "Many alerts raised at once queue their notifications in one pass
-- (0383)". Idempotent.
--
-- Redefines public.queue_platform_alert_notifications: 0383 returns at once, and two statement
--   triggers queue; 0247 and 0262 queued each row's messages, which 0247's self-check keeps its
--   trigger for

-- -------------------------------------------------------------------------------------------------
-- 1. The channels that carry an alert
-- -------------------------------------------------------------------------------------------------
-- 0262's three questions, in its order, for one subject and one severity. Asked once for each kind of
-- alert a statement wrote, not once for each row.
CREATE OR REPLACE FUNCTION public.notification_channels_carrying(p_entity_type text, p_severity text) RETURNS text[]
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT ARRAY(SELECT c.channel
                 FROM unnest(ARRAY['webhook', 'email']) WITH ORDINALITY AS c(channel, n)
                WHERE public.notification_channel_reaches(c.channel, p_entity_type)
                  AND public.notification_severity_carried(p_severity, c.channel)
                  AND public.notification_channel_is_configured(c.channel)
                ORDER BY c.n);
$$;

ALTER FUNCTION public.notification_channels_carrying(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.notification_channels_carrying(text, text) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.notification_channels_carrying(text, text) IS
  'The channels that carry an alert about a subject of p_entity_type at p_severity: each that may carry '
  'it (notification_channel_reaches()), whose route admits its severity and that is configured. For '
  'the queue triggers, which ask once for each kind of alert a statement wrote (0383).';

-- -------------------------------------------------------------------------------------------------
-- 2. Queueing, once for each statement
-- -------------------------------------------------------------------------------------------------
-- A row that arrives resolved was never announced and queues nothing. Each new firing row looks its
-- channels up by its subject and severity. SECURITY DEFINER: the queue and the vault are its owner's.
CREATE OR REPLACE FUNCTION public.queue_platform_alerts_inserted() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_carried jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(k.entity_type || ' ' || k.severity,
                                   to_jsonb(public.notification_channels_carrying(k.entity_type, k.severity))),
                  '{}'::jsonb)
    INTO v_carried
    FROM (SELECT DISTINCT n.entity_type, n.severity FROM new_alerts n WHERE n.status = 'firing') k;

  INSERT INTO public.notification_deliveries (alert_id, event, channel)
  SELECT n.id, 'firing', c.channel
    FROM new_alerts n
   CROSS JOIN LATERAL jsonb_array_elements_text(v_carried -> (n.entity_type || ' ' || n.severity)) AS c(channel)
   WHERE n.status = 'firing'
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;

ALTER FUNCTION public.queue_platform_alerts_inserted() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_platform_alerts_inserted() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.queue_platform_alerts_inserted() IS
  'AFTER INSERT FOR EACH STATEMENT on platform_alerts: queues a firing message on each channel that '
  'carries each new firing occurrence, asking which channels carry it once for each subject and '
  'severity among them. A row that arrives resolved queues nothing (0247, 0262, 0383).';

-- A status that did not change queues nothing: the webhook's upsert names status on every repeat, and
-- the evaluator stamps every firing alert each run. Each row looks its old status up in an object keyed
-- by id, built once, so no statement joins the rows before to the rows after: a join the planner ran as
-- a loop compared every row with every other, and took 15 s to stamp 10,000. A resolve follows each
-- channel's own firing message, whatever the route says now, so a route raised in between does not
-- leave a receiver holding an alert that never ends.
CREATE OR REPLACE FUNCTION public.queue_platform_alerts_updated() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_was     jsonb;
  v_changed jsonb;
  v_carried jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(o.id, o.status), '{}'::jsonb) INTO v_was FROM old_alerts o;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'status', n.status, 'entity_type', n.entity_type,
                                               'severity', n.severity)), '[]'::jsonb)
    INTO v_changed
    FROM new_alerts n
   WHERE n.status IS DISTINCT FROM v_was ->> n.id::text;
  IF v_changed = '[]'::jsonb THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.notification_deliveries (alert_id, event, channel)
  SELECT c.id, 'resolved', f.channel
    FROM jsonb_to_recordset(v_changed) AS c(id uuid, status text)
   CROSS JOIN LATERAL (SELECT d.channel FROM public.notification_deliveries d
                        WHERE d.alert_id = c.id AND d.event = 'firing') f
   WHERE c.status = 'resolved'
  ON CONFLICT DO NOTHING;

  SELECT coalesce(jsonb_object_agg(k.entity_type || ' ' || k.severity,
                                   to_jsonb(public.notification_channels_carrying(k.entity_type, k.severity))),
                  '{}'::jsonb)
    INTO v_carried
    FROM (SELECT DISTINCT c.entity_type, c.severity
            FROM jsonb_to_recordset(v_changed) AS c(status text, entity_type text, severity text)
           WHERE c.status = 'firing') k;
  INSERT INTO public.notification_deliveries (alert_id, event, channel)
  SELECT c.id, 'firing', x.channel
    FROM jsonb_to_recordset(v_changed) AS c(id uuid, status text, entity_type text, severity text)
   CROSS JOIN LATERAL jsonb_array_elements_text(v_carried -> (c.entity_type || ' ' || c.severity)) AS x(channel)
   WHERE c.status = 'firing'
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;

ALTER FUNCTION public.queue_platform_alerts_updated() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_platform_alerts_updated() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.queue_platform_alerts_updated() IS
  'AFTER UPDATE FOR EACH STATEMENT on platform_alerts: for each occurrence whose status the statement '
  'changed, queues a resolve on each channel that was queued its firing message when it resolves, and '
  'a firing message on each channel that carries it when it fires again. A repeat, a stamp or an '
  'acknowledgement queues nothing (0247, 0262, 0383).';

SELECT public.replay_trigger('public.platform_alerts', 'trg_platform_alerts_queue_inserted', $ddl$
CREATE TRIGGER trg_platform_alerts_queue_inserted AFTER INSERT ON public.platform_alerts REFERENCING NEW TABLE AS new_alerts FOR EACH STATEMENT EXECUTE FUNCTION public.queue_platform_alerts_inserted();
$ddl$);

SELECT public.replay_trigger('public.platform_alerts', 'trg_platform_alerts_queue_updated', $ddl$
CREATE TRIGGER trg_platform_alerts_queue_updated AFTER UPDATE ON public.platform_alerts REFERENCING OLD TABLE AS old_alerts NEW TABLE AS new_alerts FOR EACH STATEMENT EXECUTE FUNCTION public.queue_platform_alerts_updated();
$ddl$);

-- -------------------------------------------------------------------------------------------------
-- 3. The row trigger 0247 keeps
-- -------------------------------------------------------------------------------------------------
-- After the statement triggers, so a boot that applies this file first never leaves a row unqueued.
-- 0247 states trg_platform_alerts_queue_notifications and its self-check asserts it on every boot.
CREATE OR REPLACE FUNCTION public.queue_platform_alert_notifications() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  RETURN NULL;
END
$$;

ALTER FUNCTION public.queue_platform_alert_notifications() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_platform_alert_notifications() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.queue_platform_alert_notifications() IS
  'AFTER INSERT OR UPDATE OF status FOR EACH ROW on platform_alerts, as 0247 states it: does nothing. '
  'trg_platform_alerts_queue_inserted and trg_platform_alerts_queue_updated queue once for each '
  'statement (0247, 0262, 0383).';

-- -------------------------------------------------------------------------------------------------
-- 4. Self-check
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_fn  text;
  v_src text;
BEGIN
  -- AFTER and FOR EACH STATEMENT (no ROW bit), on INSERT (4) or UPDATE (16) alone, enabled, with the
  -- transition tables the functions read.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.platform_alerts'::regclass
                    AND t.tgname = 'trg_platform_alerts_queue_inserted'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = 'public.queue_platform_alerts_inserted()'::regprocedure
                    AND t.tgtype = 4 AND t.tgoldtable IS NULL AND t.tgnewtable = 'new_alerts') THEN
    RAISE EXCEPTION '0383: trg_platform_alerts_queue_inserted is not AFTER INSERT FOR EACH STATEMENT with new_alerts';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.platform_alerts'::regclass
                    AND t.tgname = 'trg_platform_alerts_queue_updated'
                    AND NOT t.tgisinternal AND t.tgenabled = 'O'
                    AND t.tgfoid = 'public.queue_platform_alerts_updated()'::regprocedure
                    AND t.tgtype = 16 AND t.tgoldtable = 'old_alerts' AND t.tgnewtable = 'new_alerts') THEN
    RAISE EXCEPTION '0383: trg_platform_alerts_queue_updated is not AFTER UPDATE FOR EACH STATEMENT with old_alerts and new_alerts';
  END IF;

  -- The channels are asked 0262's three questions, and each statement trigger asks through them.
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.notification_channels_carrying(text, text)'::regprocedure;
  IF position('notification_channel_reaches(c.channel, p_entity_type)' IN v_src) = 0
     OR position('notification_severity_carried(p_severity, c.channel)' IN v_src) = 0
     OR position('notification_channel_is_configured(c.channel)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0383: notification_channels_carrying() does not ask what 0262''s queue asked';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.queue_platform_alerts_inserted()', 'public.queue_platform_alerts_updated()'] LOOP
    SELECT prosrc INTO v_src FROM pg_proc WHERE oid = v_fn::regprocedure;
    IF position('notification_channels_carrying(k.entity_type, k.severity)' IN v_src) = 0
       OR position('ON CONFLICT DO NOTHING' IN v_src) = 0 THEN
      RAISE EXCEPTION '0383: % does not ask notification_channels_carrying(), or may queue a message twice', v_fn;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn::regprocedure
                    AND prosecdef AND 'search_path=public' = ANY (proconfig)) THEN
      RAISE EXCEPTION '0383: % is not SECURITY DEFINER with its search_path pinned', v_fn;
    END IF;
  END LOOP;
  -- The rows after look their old status up, and a resolve its firing messages, so no statement joins a
  -- set of rows to another.
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.queue_platform_alerts_updated()'::regprocedure;
  IF position('WHERE d.alert_id = c.id AND d.event = ''firing''' IN v_src) = 0
     OR position('v_was ->> n.id::text' IN v_src) = 0
     OR regexp_count(v_src, 'JOIN') <> regexp_count(v_src, 'CROSS JOIN LATERAL') THEN
    RAISE EXCEPTION '0383: queue_platform_alerts_updated() joins a set of rows to another, or does not follow each channel''s firing message with its resolve';
  END IF;

  -- The row trigger queues nothing, so nothing is queued twice.
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = 'public.queue_platform_alert_notifications()'::regprocedure;
  IF position('notification_deliveries' IN v_src) > 0 THEN
    RAISE EXCEPTION '0383: queue_platform_alert_notifications() still queues for each row';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY['public.notification_channels_carrying(text, text)', 'public.queue_platform_alerts_inserted()',
                              'public.queue_platform_alerts_updated()', 'public.queue_platform_alert_notifications()'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0383: an API role may execute %', v_fn;
    END IF;
  END LOOP;
END
$check$;
