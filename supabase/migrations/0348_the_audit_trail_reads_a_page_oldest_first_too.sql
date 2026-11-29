-- 0348: The Audit Trail reads a page oldest first, as well as newest first.
--
-- The Audit Trail's List view sorts by Time both ways. It is paged, 200 events at a time, so the
-- database orders it: a sort in the browser would sort only the events on screen.
--
--   * audit_trail_page_ordered() is audit_trail_page() with p_oldest_first, its last argument. With
--     it, the page is the oldest events after the cursor rather than the newest before it, and
--     next_cursor is the newest event on the page. The cursor is p_cursor_recorded_at and
--     p_cursor_id, both halves or neither, as before. Every other arm, argument and figure is 0339's.
--   * audit_trail_page() keeps its signature and calls it, newest first. A new argument on it would be
--     a second form beside the one 0001 and 0168 declare on every boot, and 0222, 0227 and 0228
--     assert that it has one form.
--
-- Redefines public.audit_trail_page: it is audit_trail_page_ordered(), newest first.
--
-- Reasoning: supabase/README.md, "The Audit Trail reads a page oldest first too (0348)".
-- Idempotent.

-- -------------------------------------------------------------------------------------------------
-- 1. The page, in either order
-- -------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_trail_page_ordered(p_limit integer DEFAULT 200, p_include_purged boolean DEFAULT false, p_entity_type text[] DEFAULT NULL::text[], p_action text[] DEFAULT NULL::text[], p_entity_ids uuid[] DEFAULT NULL::uuid[], p_since timestamp with time zone DEFAULT NULL::timestamp with time zone, p_until timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_recorded_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_id bigint DEFAULT NULL::bigint, p_search text DEFAULT NULL::text, p_changed_by uuid[] DEFAULT NULL::uuid[], p_class text[] DEFAULT NULL::text[], p_counts boolean DEFAULT false, p_oldest_first boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    SET plan_cache_mode TO 'force_custom_plan'
    AS $_$
-- PLANNED FOR EACH CALL, WITH ITS VALUES. force_custom_plan makes every argument a constant to the
-- planner, so a filter nobody chose folds away, a window prunes the months outside it, a class not
-- asked for drops its branch, and so does the order not asked for. A generic plan keeps all of them.
--
-- THE CLASSES ARE READ FROM THEIR INDEXES. audit_trail_matching() returns one class's rows, and each
-- class has a partial index on (recorded_at DESC, id DESC) covering what the filters, the policies and
-- the counts read. So the counts are an index-only scan, and the page is the newest few of each
-- class, or the oldest few read from the index's other end, merged.
DECLARE
  v_all       text[] := ARRAY['created', 'operational', 'configuration', 'lifecycle', 'read'];
  v_raw       text := nullif(btrim(p_search), '');
  v_pattern   text;
  v_id_term   bigint;
  -- Ids the search matches by something not in the row: a person, a backup job's note or stamp,
  -- and the backups a job took.
  v_also      uuid[] := '{}'::uuid[];
  -- Every entity the purged rule can find, so a row's test is one lookup.
  v_live      uuid[];
  v_limit     integer := greatest(1, least(coalesce(p_limit, 200), 1000));
  -- NULL or an empty list is no constraint.
  v_types     text[] := CASE WHEN cardinality(p_entity_type) > 0 THEN p_entity_type END;
  v_actions   text[] := CASE WHEN cardinality(p_action) > 0 THEN p_action END;
  v_people    uuid[] := CASE WHEN cardinality(p_changed_by) > 0 THEN p_changed_by END;
  v_classes   text[] := CASE WHEN cardinality(p_class) > 0 THEN p_class END;
  v_counts    boolean := coalesce(p_counts, false);
  v_oldest    boolean := coalesce(p_oldest_first, false);
  v_since     timestamptz := coalesce(p_since, '-infinity');
  v_until     timestamptz := coalesce(p_until, 'infinity');
  -- Both halves of the cursor, or neither. Newest first it is passed to audit_trail_matching(), which
  -- keeps the rows before it; oldest first the page keeps the rows after it.
  v_cursor_at timestamptz := CASE WHEN p_cursor_id IS NOT NULL THEN p_cursor_recorded_at END;
  v_cursor_id bigint := CASE WHEN p_cursor_recorded_at IS NOT NULL THEN p_cursor_id END;
  v_before_at timestamptz := CASE WHEN NOT v_oldest THEN v_cursor_at END;
  v_before_id bigint := CASE WHEN NOT v_oldest THEN v_cursor_id END;
  -- The classes the page is drawn from, and the classes counted: all of them for the counts, which
  -- leave each filter's own choice out of its own figures.
  v_page      text[];
  v_scan      text[];
  v_scan_types   text[];
  v_scan_actions text[];
BEGIN
  IF v_raw IS NOT NULL THEN
    -- The search as a LIKE pattern. THE METACHARACTERS ARE ESCAPED: an unescaped '%' would return
    -- the whole trail to somebody who typed a percentage. Backslashes first, as LIKE's escape.
    v_pattern := '%' || replace(replace(replace(v_raw, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    -- The same term as a row id, when it is nothing but digits; 18 at most, so the cast cannot
    -- overflow.
    IF v_raw ~ '^[0-9]{1,18}$' THEN
      v_id_term := v_raw::bigint;
    END IF;
    v_also := public.audit_trail_user_ids_matching(v_pattern)
           || public.audit_trail_backup_job_ids_matching(v_pattern);
    -- A backup request's id also finds the backup it took: the Backup taken row records the job,
    -- and every later row of that backup is keyed by the backup's own id. Read from the trail,
    -- since a pruned backup's row is gone from `backups`.
    IF v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_also := v_also || ARRAY(
        SELECT DISTINCT b.entity_id FROM public.audit_trail b
         WHERE b.entity_type = 'backups' AND b.action = 'BACKUP_TAKEN'
           AND b.new_data ->> 'job_id' = lower(v_raw));
    END IF;
  END IF;

  v_live := ARRAY(SELECT a.id FROM public.areas a UNION ALL SELECT c.id FROM public.cells c
                  UNION ALL SELECT g.id FROM public.gateways g UNION ALL SELECT d.id FROM public.devices d
                  UNION ALL SELECT s.id FROM public.schemas s);
  v_page := coalesce(v_classes, v_all);
  v_scan := CASE WHEN v_counts THEN v_all ELSE v_page END;
  v_scan_types := CASE WHEN v_counts THEN NULL ELSE v_types END;
  v_scan_actions := CASE WHEN v_counts THEN NULL ELSE v_actions END;

  RETURN (
    WITH counted AS (
      SELECT * FROM public.audit_trail_matching('created', v_scan_types, v_scan_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) WHERE 'created' = ANY (v_scan)
      UNION ALL
      SELECT * FROM public.audit_trail_matching('operational', v_scan_types, v_scan_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) WHERE 'operational' = ANY (v_scan)
      UNION ALL
      SELECT * FROM public.audit_trail_matching('configuration', v_scan_types, v_scan_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) WHERE 'configuration' = ANY (v_scan)
      UNION ALL
      SELECT * FROM public.audit_trail_matching('lifecycle', v_scan_types, v_scan_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) WHERE 'lifecycle' = ANY (v_scan)
      UNION ALL
      SELECT * FROM public.audit_trail_matching('read', v_scan_types, v_scan_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) WHERE 'read' = ANY (v_scan)
    ),
    -- One row per class, kind, action and entity, so the totals, the entities, the purged count and
    -- the counts are sums over a few thousand rows rather than over the trail.
    tally AS MATERIALIZED (
      SELECT r.class, r.entity_type, r.action, r.is_purged, r.entity_id,
             CASE WHEN r.is_purged THEN r.entity_id END AS gone,
             count(*) AS n
        FROM counted r
       GROUP BY 1, 2, 3, 4, 5
    ),
    judged AS MATERIALIZED (
      SELECT g.*,
             (v_types   IS NULL OR g.entity_type = ANY (v_types))   AS by_type,
             (v_actions IS NULL OR g.action      = ANY (v_actions)) AS by_action,
             (v_classes IS NULL OR g.class       = ANY (v_classes)) AS by_class,
             (p_include_purged OR NOT g.is_purged) AS shown
        FROM tally g
    ),
    -- The newest of each class before the cursor, merged. A class with nothing to show is not read,
    -- and nor is this whole branch oldest first.
    newest AS MATERIALIZED (
      SELECT c.id, c.recorded_at, c.class FROM (
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('created', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, v_before_at, v_before_id) m
          WHERE NOT v_oldest AND 'created' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'created' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at DESC, m.id DESC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('operational', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, v_before_at, v_before_id) m
          WHERE NOT v_oldest AND 'operational' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'operational' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at DESC, m.id DESC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('configuration', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, v_before_at, v_before_id) m
          WHERE NOT v_oldest AND 'configuration' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'configuration' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at DESC, m.id DESC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('lifecycle', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, v_before_at, v_before_id) m
          WHERE NOT v_oldest AND 'lifecycle' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'lifecycle' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at DESC, m.id DESC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('read', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, v_before_at, v_before_id) m
          WHERE NOT v_oldest AND 'read' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'read' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at DESC, m.id DESC LIMIT v_limit)
      ) c
      ORDER BY c.recorded_at DESC, c.id DESC
      LIMIT v_limit
    ),
    -- The oldest of each class after the cursor, merged: each class index read from its other end.
    -- Not read newest first.
    oldest AS MATERIALIZED (
      SELECT c.id, c.recorded_at, c.class FROM (
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('created', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) m
          WHERE v_oldest AND 'created' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND (v_cursor_id IS NULL OR (m.recorded_at, m.id) > (v_cursor_at, v_cursor_id))
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'created' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at ASC, m.id ASC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('operational', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) m
          WHERE v_oldest AND 'operational' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND (v_cursor_id IS NULL OR (m.recorded_at, m.id) > (v_cursor_at, v_cursor_id))
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'operational' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at ASC, m.id ASC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('configuration', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) m
          WHERE v_oldest AND 'configuration' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND (v_cursor_id IS NULL OR (m.recorded_at, m.id) > (v_cursor_at, v_cursor_id))
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'configuration' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at ASC, m.id ASC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('lifecycle', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) m
          WHERE v_oldest AND 'lifecycle' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND (v_cursor_id IS NULL OR (m.recorded_at, m.id) > (v_cursor_at, v_cursor_id))
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'lifecycle' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at ASC, m.id ASC LIMIT v_limit)
        UNION ALL
        (SELECT m.id, m.recorded_at, m.class FROM public.audit_trail_matching('read', v_types, v_actions, p_entity_ids, v_since, v_until, v_people, v_live, v_pattern, v_id_term, v_also, NULL, NULL) m
          WHERE v_oldest AND 'read' = ANY (v_page) AND (p_include_purged OR NOT m.is_purged)
            AND (v_cursor_id IS NULL OR (m.recorded_at, m.id) > (v_cursor_at, v_cursor_id))
            AND EXISTS (SELECT 1 FROM judged j WHERE j.class = 'read' AND j.shown AND j.by_type AND j.by_action)
          ORDER BY m.recorded_at ASC, m.id ASC LIMIT v_limit)
      ) c
      ORDER BY c.recorded_at ASC, c.id ASC
      LIMIT v_limit
    ),
    page AS MATERIALIZED (
      SELECT * FROM newest WHERE NOT v_oldest
      UNION ALL
      SELECT * FROM oldest WHERE v_oldest
    )
    SELECT jsonb_build_object(
      'events', coalesce(
          (SELECT jsonb_agg(
                    to_jsonb(t)
                    || jsonb_build_object(
                         'class', p.class,
                         -- HOW MANY ROWS THE TRANSACTION WROTE (0139), over the whole table and not
                         -- the page, under the caller's own policies. Null where there is no
                         -- causation: NULL is not a group.
                         'transaction_rows',
                         CASE WHEN t.causation_id IS NULL THEN NULL
                              ELSE (SELECT count(*) FROM public.audit_trail d WHERE d.causation_id = t.causation_id)
                         END)
                    -- In the page's order. Oldest first the first two keys order the page and the
                    -- last two tie; newest first the first two are NULL throughout.
                    ORDER BY CASE WHEN v_oldest THEN t.recorded_at END ASC,
                             CASE WHEN v_oldest THEN t.id END ASC,
                             t.recorded_at DESC, t.id DESC)
             FROM page p
             JOIN public.audit_trail t ON t.id = p.id AND t.recorded_at = p.recorded_at),
          '[]'::jsonb),
      'purged_assets', (SELECT count(DISTINCT gone) FROM judged
                         WHERE is_purged AND by_type AND by_action AND by_class),
      -- HOW LONG THE TRAIL IS UNDER THESE FILTERS, without the cursor, so it does not move as the
      -- reader pages, in either order.
      'total_matching', (SELECT coalesce(sum(n), 0) FROM judged
                          WHERE shown AND by_type AND by_action AND by_class),
      -- HOW MANY ENTITIES THOSE ROWS ARE ABOUT, under the same rule: a device and its nameplate are one.
      'matching_entities', (SELECT count(DISTINCT entity_id) FROM judged
                             WHERE shown AND by_type AND by_action AND by_class),
      -- THERE IS A NEXT PAGE. Null next_cursor is the only end-of-data signal.
      'truncated', (SELECT count(*) FROM page) >= v_limit,
      -- The last event on the page in its order: the oldest newest first, the newest oldest first.
      'next_cursor', CASE
          WHEN (SELECT count(*) FROM page) >= v_limit AND NOT v_oldest
          THEN (SELECT jsonb_build_object('recorded_at', p.recorded_at, 'id', p.id)
                  FROM page p ORDER BY p.recorded_at ASC, p.id ASC LIMIT 1)
          WHEN (SELECT count(*) FROM page) >= v_limit
          THEN (SELECT jsonb_build_object('recorded_at', p.recorded_at, 'id', p.id)
                  FROM page p ORDER BY p.recorded_at DESC, p.id DESC LIMIT 1)
      END,
      -- Each class's, kind's and action's events under every filter but its own, when asked for.
      'counts', CASE WHEN v_counts THEN jsonb_build_object(
          'class', (SELECT coalesce(jsonb_object_agg(x.class, x.n), '{}') FROM
                      (SELECT class, sum(n) AS n FROM judged WHERE shown AND by_type AND by_action
                        GROUP BY class) x),
          'entity_type', (SELECT coalesce(jsonb_object_agg(x.entity_type, x.n), '{}') FROM
                      (SELECT entity_type, sum(n) AS n FROM judged WHERE shown AND by_action AND by_class
                        GROUP BY entity_type) x),
          'action', (SELECT coalesce(jsonb_object_agg(x.action, x.n), '{}') FROM
                      (SELECT action, sum(n) AS n FROM judged WHERE shown AND by_type AND by_class
                        GROUP BY action) x))
      END
    )
  );
END
$_$;

ALTER FUNCTION public.audit_trail_page_ordered(p_limit integer, p_include_purged boolean, p_entity_type text[], p_action text[], p_entity_ids uuid[], p_since timestamp with time zone, p_until timestamp with time zone, p_cursor_recorded_at timestamp with time zone, p_cursor_id bigint, p_search text, p_changed_by uuid[], p_class text[], p_counts boolean, p_oldest_first boolean) OWNER TO postgres;

COMMENT ON FUNCTION public.audit_trail_page_ordered(p_limit integer, p_include_purged boolean, p_entity_type text[], p_action text[], p_entity_ids uuid[], p_since timestamp with time zone, p_until timestamp with time zone, p_cursor_recorded_at timestamp with time zone, p_cursor_id bigint, p_search text, p_changed_by uuid[], p_class text[], p_counts boolean, p_oldest_first boolean) IS 'One page of the Audit Trail, newest first or, with p_oldest_first, oldest first (0348): the page the Audit Trail and its List view read. Keyset paged on (recorded_at, id) in the order asked for: pass the previous response''s `next_cursor` back as p_cursor_recorded_at/p_cursor_id, both halves or neither, and the page goes on past it, to older events newest first and to newer ones oldest first. `next_cursor` is the last event on the page in its order, and a null next_cursor is the only end-of-data signal. The totals, the purged count and the counts are counted over the whole match, without the cursor, so they are the same in either order. Every other argument and figure is audit_trail_page()''s, which is this function newest first: `total_matching`, `matching_entities`, `purged_assets`, `truncated`, `counts`, each event''s `class` and `transaction_rows`, the search, the four list filters and the purged rule (0339). SECURITY INVOKER, so audit_trail''s policies decide the rows.';

-- Every role that reads the Audit Trail runs it; audit_trail's policies decide the rows. By name.
REVOKE ALL ON FUNCTION public.audit_trail_page_ordered(integer, boolean, text[], text[], uuid[], timestamp with time zone,
                                                       timestamp with time zone, timestamp with time zone, bigint, text,
                                                       uuid[], text[], boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_trail_page_ordered(integer, boolean, text[], text[], uuid[], timestamp with time zone,
                                                          timestamp with time zone, timestamp with time zone, bigint, text,
                                                          uuid[], text[], boolean, boolean) TO authenticated, service_role;

-- -------------------------------------------------------------------------------------------------
-- 2. audit_trail_page(): the same page, newest first
-- -------------------------------------------------------------------------------------------------
-- Its signature, its pins and its grants are 0339's. 0001, 0168 and 0339 declare its own body on each
-- boot before this file, so between them and here it answers as before.
CREATE OR REPLACE FUNCTION public.audit_trail_page(p_limit integer DEFAULT 200, p_include_purged boolean DEFAULT false, p_entity_type text[] DEFAULT NULL::text[], p_action text[] DEFAULT NULL::text[], p_entity_ids uuid[] DEFAULT NULL::uuid[], p_since timestamp with time zone DEFAULT NULL::timestamp with time zone, p_until timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_recorded_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id bigint DEFAULT NULL::bigint, p_search text DEFAULT NULL::text, p_changed_by uuid[] DEFAULT NULL::uuid[], p_class text[] DEFAULT NULL::text[], p_counts boolean DEFAULT false) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    SET plan_cache_mode TO 'force_custom_plan'
    AS $_$
  SELECT public.audit_trail_page_ordered(p_limit, p_include_purged, p_entity_type, p_action, p_entity_ids, p_since,
                                         p_until, p_before_recorded_at, p_before_id, p_search, p_changed_by, p_class,
                                         p_counts, false)
$_$;

COMMENT ON FUNCTION public.audit_trail_page(p_limit integer, p_include_purged boolean, p_entity_type text[], p_action text[], p_entity_ids uuid[], p_since timestamp with time zone, p_until timestamp with time zone, p_before_recorded_at timestamp with time zone, p_before_id bigint, p_search text, p_changed_by uuid[], p_class text[], p_counts boolean) IS 'One page of the Audit Trail, newest first: audit_trail_page_ordered() without p_oldest_first, whose comment says what each figure is (0348). Keyset paged on (recorded_at DESC, id DESC): pass the previous response''s `next_cursor` back as p_before_recorded_at/p_before_id. A null next_cursor is the only end-of-data signal. `p_entity_type`, `p_action`, `p_changed_by` and `p_class` are lists, each matched as any of its values, and the four are combined with AND: NULL or an empty list is no constraint (0227). Its signature is the one 0001 and 0168 declare, so a new argument goes on audit_trail_page_ordered().';

-- -------------------------------------------------------------------------------------------------
-- What this file did, and nothing wider. Structure only: what the two functions say, how they are
-- planned, and who runs them.
-- -------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_ordered regprocedure := to_regprocedure(
    'public.audit_trail_page_ordered(integer, boolean, text[], text[], uuid[], timestamp with time zone, '
    'timestamp with time zone, timestamp with time zone, bigint, text, uuid[], text[], boolean, boolean)');
  v_page    regprocedure := to_regprocedure(
    'public.audit_trail_page(integer, boolean, text[], text[], uuid[], timestamp with time zone, '
    'timestamp with time zone, timestamp with time zone, bigint, text, uuid[], text[], boolean)');
  v_src     text;
  v_fn      regprocedure;
  v_role    text;
BEGIN
  IF v_ordered IS NULL THEN
    RAISE EXCEPTION '0348: audit_trail_page_ordered() is missing';
  END IF;
  IF v_page IS NULL THEN
    RAISE EXCEPTION '0348: audit_trail_page() is missing';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'audit_trail_page_ordered') <> 1 THEN
    RAISE EXCEPTION '0348: audit_trail_page_ordered has more than one form; PostgREST calls it by argument names';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_ordered;
  -- 0339's figures, and the two orders the page is read in.
  IF position('''matching_entities''' IN v_src) = 0 OR position('''total_matching''' IN v_src) = 0
     OR position('''purged_assets''' IN v_src) = 0 OR position('''next_cursor''' IN v_src) = 0
     OR position('''counts''' IN v_src) = 0 THEN
    RAISE EXCEPTION '0348: audit_trail_page_ordered lost one of matching_entities, total_matching, purged_assets, next_cursor or counts';
  END IF;
  IF position('ORDER BY m.recorded_at ASC, m.id ASC LIMIT v_limit' IN v_src) = 0
     OR position('ORDER BY m.recorded_at DESC, m.id DESC LIMIT v_limit' IN v_src) = 0
     OR position('(m.recorded_at, m.id) > (v_cursor_at, v_cursor_id)' IN v_src) = 0 THEN
    RAISE EXCEPTION '0348: audit_trail_page_ordered does not read each class from either end of its index';
  END IF;
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_page;
  IF position('public.audit_trail_page_ordered(' IN v_src) = 0 THEN
    RAISE EXCEPTION '0348: audit_trail_page does not read its page through audit_trail_page_ordered';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY[v_ordered, v_page] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn AND NOT prosecdef
                      AND 'search_path=public' = ANY (proconfig)
                      AND 'plan_cache_mode=force_custom_plan' = ANY (proconfig)) THEN
      RAISE EXCEPTION '0348: % is SECURITY DEFINER, or lacks its pinned search_path or force_custom_plan', v_fn;
    END IF;
    FOREACH v_role IN ARRAY ARRAY['authenticated', 'service_role'] LOOP
      IF NOT has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION '0348: % cannot execute %; the Audit Trail reads through it', v_role, v_fn;
      END IF;
    END LOOP;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION '0348: anon may execute %', v_fn;
    END IF;
  END LOOP;
END
$check$;

NOTIFY pgrst, 'reload schema';
